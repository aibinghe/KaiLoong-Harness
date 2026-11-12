import { homedir } from 'node:os'
import type { HostStatus } from '../host/terminalHost'
import { t } from '../i18n'
import { displayWidth, truncateAnsi } from '../terminal'
import { FLUX_MARK_COMPACT, FLUX_MARK_TIGHT } from './brandMark'
import { boxRows } from './chrome'
import { theme } from './markdown'
import { sanitizeTerminalText } from './toolPresentation'

const plain = (value: string) => sanitizeTerminalText(value).replace(/[\r\n\t]+/g, ' ')
const providers: Record<string, string> = {
  openai: 'OpenAI', anthropic: 'Anthropic', deepseek: 'DeepSeek', kimi: 'Kimi', glm: 'GLM', openrouter: 'OpenRouter',
}

/** Keep both the home/root and the active directory recognizable. */
export function workspaceLabel(path: string, width: number, home = homedir()): string {
  const normalized = plain(path).replaceAll('\\', '/')
  const root = home.replaceAll('\\', '/').replace(/\/$/, '')
  const value = normalized === root ? '~' : normalized.startsWith(`${root}/`) ? `~${normalized.slice(root.length)}` : normalized
  if (displayWidth(value) <= width) return value
  if (width < 8) return truncateAnsi(value, width, '…')
  const head = truncateAnsi(value, Math.floor((width - 1) / 3))
  const budget = width - displayWidth(head) - 1
  const graphemes = [...new Intl.Segmenter().segment(value)].map(item => item.segment)
  let tail = ''
  for (let index = graphemes.length - 1; index >= 0; index--) {
    if (displayWidth(graphemes[index]! + tail) > budget) break
    tail = graphemes[index]! + tail
  }
  return `${head}…${tail}`
}

export function permissionBadge(status: Pick<HostStatus, 'approvalPolicy' | 'capabilityProfile'>, compact = false): string {
  const policy = status.approvalPolicy
  const text = t(policy === 'full' ? 'identity.approval.full' : policy === 'agent' ? 'identity.approval.agent' : 'identity.approval.ask')
  const paint = policy === 'full' ? theme.error : policy === 'agent' ? theme.accent : theme.ok
  const label = paint(`${policy === 'full' ? '!' : policy === 'agent' ? '◇' : '✓'} ${text}`)
  if (compact) return label
  return `${label} ${theme.muted(`· ${accessLabel(status.capabilityProfile)}`)}`
}

function accessLabel(profile: HostStatus['capabilityProfile']): string {
  return t(profile === 'read-only' ? 'identity.access.readOnly' : profile === 'workspace-write' ? 'identity.access.workspace' : 'identity.access.full')
}

export function reasoningLabel(status: Pick<HostStatus, 'reasoning'>): string {
  const reasoning = status.reasoning
  if (!reasoning) return ''
  if (reasoning.enabled === false || reasoning.effort === 'none') return t('identity.reasoning.off')
  if (reasoning.effort) {
    const levels = { minimal: 'identity.effort.minimal', low: 'identity.effort.low', medium: 'identity.effort.medium', high: 'identity.effort.high', xhigh: 'identity.effort.xhigh', max: 'identity.effort.max' } as const
    return t('identity.reasoning.effort', { effort: t(levels[reasoning.effort]) })
  }
  return reasoning.enabled ? t('identity.reasoning.on') : ''
}

export interface StartupHeaderOptions {
  width: number
  maxRows: number
  version?: string
  workspacePath: string
  status: HostStatus
}

/** Actual session context forms the startup identity: a quiet card, no welcome copy. */
export function startupHeader({ width, maxRows, version, workspacePath, status }: StartupHeaderOptions): string[] {
  if (maxRows < 5 || width < 25) return []
  const boxed = maxRows >= 7 && width >= 34
  const inner = boxed ? width - 4 : width
  const mark = boxed && inner >= 64 ? FLUX_MARK_COMPACT : boxed && inner >= 48 ? FLUX_MARK_TIGHT : null
  const infoWidth = Math.max(1, inner - (mark ? mark.width + 3 : 0))
  const keys = { model: t('identity.key.model'), provider: t('identity.key.provider'), cwd: t('identity.key.cwd'), access: t('identity.key.access') }
  // Labels need the card's width; the bare narrow fallback spends every column on values.
  const keyWidth = boxed ? Math.max(...Object.values(keys).map(key => displayWidth(key))) + 2 : 0
  const valueWidth = Math.max(1, infoWidth - keyWidth)
  const row = (key: string, value: string) => truncateAnsi((keyWidth ? theme.muted(key + ' '.repeat(Math.max(0, keyWidth - displayWidth(key)))) : '') + value, infoWidth, '…')
  const title = theme.heading('FluxAgent') + (version ? theme.muted(` v${plain(version)}`) : '')
  const reasoning = reasoningLabel(status)
  const effort = reasoning ? `  ${theme.accent(reasoning)}` : ''
  const model = truncateAnsi(plain(status.model || t('status.noModel')), Math.max(1, valueWidth - displayWidth(effort)), '…') + effort
  const provider = providers[status.provider] ?? (status.provider === 'custom' ? t('identity.provider.custom') : plain(status.provider))
  const permissions = permissionBadge(status)
  // The two permission dimensions stay whole; a narrow card gives the access boundary its own row.
  const permissionRows = displayWidth(permissions) > valueWidth
    ? [row(keys.access, permissionBadge(status, true)), row('', theme.muted(accessLabel(status.capabilityProfile)))]
    : [row(keys.access, permissions)]
  const info = [
    truncateAnsi(title, infoWidth, '…'),
    row(keys.model, model),
    ...(permissionRows.length === 1 || maxRows >= 8 ? [row(keys.provider, `${provider || t('status.noModel')} · API`)] : []),
    row(keys.cwd, workspaceLabel(workspacePath, valueWidth)),
    ...permissionRows,
  ]
  const content = info.map((line, index) => mark ? theme.accent((mark.rows[index] ?? '').padEnd(mark.width)) + '   ' + line : line)
  // The card hugs its content; a wide terminal does not stretch it into an empty banner.
  const card = boxed ? boxRows(content, Math.min(width, Math.max(...content.map(line => displayWidth(line))) + 4), theme.muted) : content
  return maxRows > card.length ? ['', ...card] : card
}
