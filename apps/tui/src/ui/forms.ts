import { basename } from 'node:path'
import { isRedConversationId } from '@fluxos/geek'
import type { RuntimeTask } from '@fluxos/contracts/runtimeTaskTypes'
import type { FluxAgentProvider, ModelPreset } from '@fluxos/models/config'
import {
  summarizeTurnRangeDiff,
  type ConversationSummary,
  type ModelChoices,
  type ModelConnectionChoice,
  type RewindMode,
  type TerminalHost,
  type TurnDiffStats,
} from '../host/terminalHost'
import { splitShellContext } from '../host/shellContext'
import { getLocale, t } from '../i18n'
import { displayWidth, stripAnsi, truncateAnsi, wrapAnsi } from '../terminal/index.js'
import { FLUX_MARK_COMPACT } from './brandMark.js'
import { editInput } from './editorInput.js'
import { emptyEditor, type EditorState } from './editorModel.js'
import { EFFORT_CHOICES } from './diagnostics.js'
import type { WorkspaceDiffSnapshot } from './diffViewer.js'
import {
  cleanModelName,
  cleanPreviewSnippet,
  formatByteSize,
  formatContextCell,
  formatFullDateTime,
  formatRelativeAge,
  formatShortDuration,
} from './format.js'
import type { InputKey } from './input.js'
import { dashedRule, pairedLine } from './layout.js'
import { formatTokenCount } from './motion.js'
import { renderDiffLine } from './screenPresentation.js'
import { inferLanguageFromPath } from './syntax.js'
import { glyphs, theme } from './theme.js'

export interface NativeForm {
  readonly kind: 'setup' | 'resume' | 'model' | 'bashes' | 'rewind' | 'effort' | 'diff'
  rows(width: number, height: number): string[]
  editor: EditorState | null
  editorLabel: string
  masked: boolean
  readonly footerHint: string
  handle(key: InputKey): void
  dispose(): void
}

interface FormCallbacks {
  onChange: () => void
  onClose: () => void
  onNotice?: (text: string) => void
  onSetup?: () => void
  onDetail?: (title: string, text: string) => void
  onRewind?: (turnId: string, mode?: RewindMode) => void
}

const PROVIDERS: ReadonlyArray<{ id: FluxAgentProvider; label: string; baseUrl: string }> = [
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1' },
  { id: 'anthropic', label: 'Anthropic', baseUrl: 'https://api.anthropic.com/v1' },
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1' },
  { id: 'kimi', label: 'Kimi (Moonshot)', baseUrl: 'https://api.moonshot.cn/v1' },
  { id: 'glm', label: 'GLM (Zhipu)', baseUrl: 'https://open.bigmodel.cn/api/paas/v4' },
  { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' },
  { id: 'custom', label: 'OpenAI-compatible / custom', baseUrl: '' },
]

function plain(value: string): string {
  return stripAnsi(truncateAnsi(value.replace(/[\r\n\t]+/g, ' '), 100_000))
}

function clip(rows: string[], width: number): string[] {
  return rows.map(row => truncateAnsi(row, Math.max(0, width), '…'))
}

/** Left-aligned fixed-width cell with CJK-accurate display-width padding. */
function padRightCell(content: string, targetWidth: number, style?: (value: string) => string): string {
  const fitted = truncateAnsi(content, Math.max(0, targetWidth), '…')
  const pad = Math.max(0, targetWidth - displayWidth(fitted))
  return (style ? style(fitted) : fitted) + ' '.repeat(pad)
}

/** Right-aligned fixed-width cell with CJK-accurate display-width padding. */
function padLeftCell(content: string, targetWidth: number, style?: (value: string) => string): string {
  const fitted = truncateAnsi(content, Math.max(0, targetWidth), '…')
  const pad = Math.max(0, targetWidth - displayWidth(fitted))
  return ' '.repeat(pad) + (style ? style(fitted) : fitted)
}

interface WindowedSlice {
  start: number
  end: number
  headCount: number
  tailCount: number
}

/** Computes visible `[start, end)` window while keeping headers, footers, and the active row intact. */
function computeChoiceWindow(
  headLen: number,
  choiceLen: number,
  selected: number,
  tailLen: number,
  height: number,
): WindowedSlice {
  const limit = Math.max(0, Math.floor(height))
  if (!limit || !choiceLen) {
    const headCount = Math.min(headLen, limit)
    const tailCount = Math.min(tailLen, Math.max(0, limit - headCount))
    return { start: 0, end: 0, headCount, tailCount }
  }
  const headCount = limit >= 3 ? Math.min(headLen, Math.max(1, limit - Math.min(choiceLen, 4) - tailLen)) : 0
  const tailCount = Math.min(tailLen, Math.max(0, limit - headCount - 2))
  const budget = Math.max(1, limit - headCount - tailCount)
  const index = Math.max(0, Math.min(selected, choiceLen - 1))
  const start = Math.max(0, Math.min(index - Math.floor(budget / 2), choiceLen - budget))
  const end = Math.min(choiceLen, start + budget)
  return { start, end, headCount, tailCount }
}

/** Keeps the active option visible even in a 1-row viewport while preserving headers & errors. */
function choiceRows(head: string[], choices: string[], selected: number, tail: string[], height: number): string[] {
  const limit = Math.max(0, Math.floor(height))
  if (!limit) return []
  if (!choices.length) return [...head, ...tail].slice(0, limit)
  const win = computeChoiceWindow(head.length, choices.length, selected, tail.length, limit)
  return [
    ...head.slice(0, win.headCount),
    ...choices.slice(win.start, win.end),
    ...tail.slice(0, win.tailCount),
  ].slice(0, limit)
}

function rowIndicator(isSelected: boolean, showUp: boolean, showDown: boolean): string {
  if (isSelected) return theme.focus(glyphs.prompt)
  if (showUp) return theme.muted('↑')
  if (showDown) return theme.muted('↓')
  return ' '
}

function formatOptionRow(selected: boolean, numberPrefix: string, label: string, meta = '', width = 80): string {
  const indicator = selected ? theme.focus(glyphs.prompt) : ' '
  const num = numberPrefix ? (selected ? theme.focus(`${numberPrefix} `) : theme.muted(`${numberPrefix} `)) : ''
  const metaWidth = meta ? displayWidth(meta) + 3 : 0
  const labelBudget = Math.max(4, width - 2 - displayWidth(num) - metaWidth)
  const fittedLabel = truncateAnsi(label, labelBudget, '…')
  const styledLabel = selected ? theme.focusBold(fittedLabel) : fittedLabel
  const left = `${indicator} ${num}${styledLabel}`
  return meta ? pairedLine(left, meta, width) : left
}

function formatModelSpecBadge(
  spec: {
    provider?: string
    baseUrl?: string
    contextWindow?: number
    maxTokens?: number
    maxOutputTokens?: number
    capabilities?: ModelPreset['capabilities']
    reasoning?: ModelPreset['reasoning']
  },
  isCurrent: boolean,
  width: number,
  includeEndpoint = false,
): string {
  const zh = getLocale() === 'zh-CN'
  const parts: string[] = []
  if (includeEndpoint && spec.provider && spec.provider !== 'custom') parts.push(plain(spec.provider))
  if (includeEndpoint && spec.baseUrl) {
    try { parts.push(new URL(spec.baseUrl).host) } catch {}
  }
  if (spec.contextWindow && spec.contextWindow > 0) parts.push(`ctx ${formatTokenCount(spec.contextWindow)}`)
  const maxOut = spec.maxOutputTokens ?? spec.maxTokens
  if (maxOut && maxOut > 0 && width >= 68) parts.push(`out ${formatTokenCount(maxOut)}`)
  if (width >= 60) {
    const hasReasoning = Boolean(
      spec.capabilities?.reasoning
      || (spec.reasoning && spec.reasoning.enabled !== false && spec.reasoning.effort !== 'none'),
    )
    if (hasReasoning) parts.push(zh ? '◐ 推理' : '◐ reasoning')
    if (spec.capabilities?.vision) parts.push(zh ? '视觉' : 'vision')
  }
  const specText = parts.length ? theme.muted(parts.join(' · ')) : ''
  const currentBadge = isCurrent ? theme.ok(`${glyphs.tick} ${t('model.current')}`) : ''
  if (specText && currentBadge) return `${specText}  ${currentBadge}`
  return currentBadge || specText
}

export function validBaseUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password && !url.search && !url.hash
  } catch {
    return false
  }
}

type SetupStep = 'provider' | 'baseUrl' | 'apiKey' | 'discovering' | 'model' | 'manual' | 'saving'

export class SetupForm implements NativeForm {
  readonly kind = 'setup' as const
  editor: EditorState | null = null
  private step: SetupStep = 'provider'
  private providerIndex = 0
  private baseUrl = ''
  private apiKey = ''
  private models: ModelPreset[] = []
  private modelIndex = 0
  private message: string | null = null
  private width = 80
  private generation = 0
  private disposed = false

  constructor(private readonly host: TerminalHost, private readonly callbacks: FormCallbacks) {}

  get editorLabel(): string {
    return this.step === 'baseUrl' ? t('setup.baseUrl') : this.step === 'apiKey' ? t('setup.apiKey') : this.step === 'manual' ? t('setup.modelInput') : ''
  }

  get masked(): boolean { return this.step === 'apiKey' }
  get footerHint(): string { return t('setup.hint') }

  rows(width: number, height: number): string[] {
    const measure = width
    this.width = Math.max(1, measure - 2)
    const stepBadge = this.step === 'provider' ? '1/4' : this.step === 'baseUrl' ? '2/4' : this.step === 'apiKey' ? '3/4' : '4/4'
    const title = pairedLine(theme.focusBold(t('setup.title')), theme.muted(stepBadge), measure)
    const hint = theme.mutedItalic(t('setup.hint'))
    const tail = this.message ? ['', `${theme.error(glyphs.cross)} ${theme.error(this.message)}`] : []

    if (this.step === 'provider') {
      const introLines = wrapAnsi(theme.muted(t('setup.intro')), Math.min(measure, 74))
      const brandBlock = measure >= 60 && height >= 15
        ? [
            `${theme.brand(FLUX_MARK_COMPACT.rows[0]!)}  ${theme.heading('FluxAgent')}`,
            `${theme.brand(FLUX_MARK_COMPACT.rows[1]!)}  ${introLines[0] ?? ''}`,
            `${theme.brandDeep(FLUX_MARK_COMPACT.rows[2]!)}  ${introLines[1] ?? ''}`,
            ...introLines.slice(2).map(line => `${' '.repeat(FLUX_MARK_COMPACT.width + 2)}${line}`),
          ]
        : [title, '', ...introLines]

      const head = measure >= 60 && height >= 15 ? [...brandBlock, '', title, ''] : [...brandBlock, '']
      const choices = PROVIDERS.map((provider, index) =>
        formatOptionRow(
          index === this.providerIndex,
          `${index + 1}.`,
          provider.label,
          provider.baseUrl ? theme.muted(provider.baseUrl.replace(/^https?:\/\//, '')) : '',
          measure,
        ),
      )
      return clip(choiceRows(head, choices, this.providerIndex, tail, height), width)
    }

    const provider = PROVIDERS[this.providerIndex]!
    const summaryLine = `${theme.muted(`${t('setup.provider')}:`)} ${theme.heading(provider.label)}`
    const head = [title, summaryLine]

    if (this.step === 'model') {
      const urlLine = theme.muted(plain(this.baseUrl))
      const choices = [
        ...this.models.map((preset, index) =>
          formatOptionRow(index === this.modelIndex, '', plain(preset.model), formatModelSpecBadge(preset, false, measure), measure),
        ),
        formatOptionRow(this.models.length === this.modelIndex, '', t('setup.modelManual'), '', measure),
      ]
      return clip(choiceRows([...head, urlLine, ''], choices, this.modelIndex, tail, height), width)
    }

    const details: string[] = []
    if (this.step !== 'baseUrl' && this.baseUrl) details.push(`${theme.muted('Endpoint:')} ${theme.muted(plain(this.baseUrl))}`)
    if (this.editorLabel) details.push('', theme.heading(this.editorLabel))
    if (this.step === 'discovering') details.push('', `${theme.brand('✢')} ${theme.brand(t('setup.discovering'))}`)
    if (this.step === 'saving') details.push('', `${theme.brand('✢')} ${theme.brand(t('setup.saving'))}`)

    const body = [...head, ...details, ...tail]
    if (this.message && height < body.length) {
      return clip([`${theme.error(glyphs.cross)} ${theme.error(this.message)}`, ...head, ...details, hint].slice(0, Math.max(0, height)), width)
    }
    return clip(body.slice(0, Math.max(0, height)), width)
  }

  handle(key: InputKey): void {
    if (this.disposed) return
    if (key.name === 'escape' && !key.paste) {
      this.generation++
      this.message = null
      if (this.step === 'provider') return
      if (this.step === 'baseUrl') this.enter('provider')
      else if (this.step === 'apiKey') this.enter('baseUrl', this.baseUrl)
      else if (this.step === 'manual') this.enter(this.models.length ? 'model' : 'apiKey')
      else if (this.step === 'model' || this.step === 'discovering') this.enter('apiKey')
      this.changed()
      return
    }
    if (this.step === 'provider' || this.step === 'model') {
      if (key.paste) return
      const providerStep = this.step === 'provider'
      const count = providerStep ? PROVIDERS.length : this.models.length + 1
      let selected = providerStep ? this.providerIndex : this.modelIndex
      if (key.name === 'up' || key.name === 'wheelup') selected = (selected + count - 1) % count
      if (key.name === 'down' || key.name === 'wheeldown') selected = (selected + 1) % count
      const numeric = providerStep && key.name === 'text' && !key.ctrl && !key.alt && /^[1-7]$/.test(key.text ?? '')
      if (numeric) selected = Number(key.text) - 1
      if (providerStep) this.providerIndex = selected
      else this.modelIndex = selected
      if (key.name === 'enter' || numeric) {
        if (providerStep) {
          this.baseUrl = PROVIDERS[selected]!.baseUrl
          this.enter('baseUrl', this.baseUrl)
        } else {
          const model = this.models[selected]
          if (model) this.finish(model.model, model)
          else this.enter('manual')
        }
      }
      this.changed()
      return
    }
    if (!this.editor) return
    if (key.name === 'enter' && !key.paste) {
      const value = this.editor.value.trim()
      if (!value) { this.message = t('setup.required'); this.changed(); return }
      if (this.step === 'baseUrl') {
        const baseUrl = value.replace(/\/+$/, '')
        if (!validBaseUrl(baseUrl)) { this.message = t('setup.invalidUrl'); this.changed(); return }
        this.baseUrl = baseUrl
        this.message = null
        this.enter('apiKey')
      } else if (this.step === 'apiKey') {
        this.apiKey = value
        this.discover()
      } else if (this.step === 'manual') {
        this.finish(value)
      }
    } else {
      this.editor = editInput(this.editor, key, this.width, false)
    }
    this.changed()
  }

  dispose(): void {
    this.disposed = true
    this.generation++
    this.apiKey = ''
    this.editor = null
  }

  private enter(step: SetupStep, initial = ''): void {
    this.step = step
    this.editor = ['baseUrl', 'apiKey', 'manual'].includes(step) ? emptyEditor(initial) : null
  }

  private changed(): void { if (!this.disposed) this.callbacks.onChange() }

  private error(caught: unknown): string {
    let message = caught instanceof Error ? caught.message : String(caught)
    if (this.apiKey) message = message.split(this.apiKey).join('••••')
    return plain(message)
  }

  private discover(): void {
    const generation = ++this.generation
    const input = { provider: PROVIDERS[this.providerIndex]!.id, baseUrl: this.baseUrl, apiKey: this.apiKey }
    this.message = null
    this.models = []
    this.modelIndex = 0
    this.enter('discovering')
    void Promise.resolve().then(() => this.host.discoverModels(input)).then(result => {
      if (this.disposed || generation !== this.generation) return
      this.models = result.models.filter(model => model.model?.trim())
      if (result.error) this.message = t('setup.discoverFailed', { message: this.error(result.error) })
      this.enter(this.models.length ? 'model' : 'manual')
      this.changed()
    }, caught => {
      if (this.disposed || generation !== this.generation) return
      this.message = t('setup.discoverFailed', { message: this.error(caught) })
      this.enter('manual')
      this.changed()
    })
  }

  private finish(model: string, preset?: ModelPreset): void {
    this.enter('saving')
    this.message = null
    try {
      this.host.saveModelConnection({ provider: PROVIDERS[this.providerIndex]!.id, baseUrl: this.baseUrl, apiKey: this.apiKey, model }, preset)
      this.apiKey = ''
      this.callbacks.onClose()
    } catch (caught) {
      this.message = this.error(caught)
      this.enter('manual', model)
    }
    this.changed()
  }
}

type ResumeMode =
  | { kind: 'browse' }
  | { kind: 'search' }
  | { kind: 'rename'; item: ConversationSummary }
  | { kind: 'delete'; item: ConversationSummary }

export class ResumeForm implements NativeForm {
  readonly kind = 'resume' as const
  editor: EditorState | null = null
  readonly masked = false
  private items: ConversationSummary[] | null = null
  private query = ''
  private selected = 0
  private mode: ResumeMode = { kind: 'browse' }
  private message: string | null = null
  private pending = false
  private width = 80
  private generation = 0
  private disposed = false

  constructor(private readonly host: TerminalHost, private readonly callbacks: FormCallbacks) { this.load() }

  get footerHint(): string {
    return t(this.mode.kind === 'delete' ? 'resume.deleteKeys' : this.mode.kind === 'browse' ? 'resume.hint' : 'input.answerKeys')
  }
  get editorLabel(): string {
    return this.mode.kind === 'rename' ? t('resume.rename') : this.mode.kind === 'search' ? t('resume.search') : ''
  }

  rows(width: number, height: number): string[] {
    const limit = Math.max(0, Math.floor(height))
    if (!limit) return []
    const tableW = width
    this.width = Math.max(1, tableW - 2)
    const locale = getLocale()
    const zh = locale === 'zh-CN'
    const now = Date.now()
    const items = this.filtered()

    // Header: Title + (selected/total) + optional active search query on left, total storage flush right
    const totalBytes = (this.items ?? []).reduce((sum, item) => sum + (item.sizeBytes ?? 0), 0)
    const posBadge = items.length > 0 ? theme.muted(` (${this.selected + 1}/${items.length})`) : ''
    const queryTag = this.query && this.mode.kind !== 'search' ? theme.brand(` · ⌕ "${plain(this.query)}"`) : ''
    const rightSummary = this.items
      ? theme.muted(
          [
            zh ? `共 ${items.length} 个会话` : `${items.length} ${items.length === 1 ? 'session' : 'sessions'}`,
            ...(totalBytes > 0 ? [formatByteSize(totalBytes)] : []),
          ].join(' · '),
        )
      : ''
    const titleLine = pairedLine(`${theme.focusBold(t('resume.title'))}${posBadge}${queryTag}`, rightSummary, tableW)

    if (!items.length) {
      const errTail = this.message ? [`${theme.error(glyphs.cross)} ${theme.error(this.message)}`] : []
      const status = this.items === null ? `${theme.brand('✢')} …` : theme.muted(t('resume.empty'))
      return clip([titleLine, '', ...(this.message ? errTail : [status, ...errTail])].slice(0, limit), width)
    }

    // Full-width responsive tabular columns: scales proportionally from 80 cols up to 213+ ultrawide
    const showFullCols = tableW >= 82
    const showMidCols = !showFullCols && tableW >= 60
    const gapW = tableW >= 170 ? 4 : tableW >= 130 ? 3 : 2
    const gap = ' '.repeat(gapW)
    const modelW = showFullCols
      ? (tableW >= 170 ? 30 : tableW >= 135 ? 25 : tableW >= 108 ? 21 : 16)
      : showMidCols ? 15 : 0
    const ctxW = showFullCols
      ? (tableW >= 170 ? 14 : tableW >= 135 ? 12 : tableW >= 104 ? 11 : 10)
      : 0
    const sizeW = showFullCols || showMidCols ? (tableW >= 170 ? 12 : tableW >= 135 ? 10 : 8) : 0
    const turnsW = showFullCols ? (tableW >= 170 ? 10 : tableW >= 135 ? 8 : zh ? 6 : 7) : 0
    const timeW = showFullCols || showMidCols ? (tableW >= 170 ? 14 : tableW >= 135 ? 12 : zh ? 10 : 9) : 0
    const activeColCount = [modelW, ctxW, sizeW, turnsW, timeW].filter(w => w > 0).length
    const colGaps = activeColCount * gapW
    const titleW = Math.max(12, tableW - 2 - colGaps - modelW - ctxW - sizeW - turnsW - timeW)

    const head: string[] = [titleLine]
    if (limit >= 8 && (showFullCols || showMidCols)) {
      head.push('')
      const hdrCells = [
        `  ${padRightCell(zh ? '会话' : 'Session', titleW, theme.muted)}`,
        ...(modelW ? [padRightCell(zh ? '模型' : 'Model', modelW, theme.muted)] : []),
        ...(ctxW ? [padLeftCell(zh ? '上下文' : 'Context', ctxW, theme.muted)] : []),
        ...(sizeW ? [padLeftCell(zh ? '大小' : 'Size', sizeW, theme.muted)] : []),
        ...(turnsW ? [padLeftCell(zh ? '消息' : 'Msgs', turnsW, theme.muted)] : []),
        ...(timeW ? [padLeftCell(zh ? '时间' : 'Updated', timeW, theme.muted)] : []),
      ]
      head.push(hdrCells.join(gap))
      head.push(`  ${theme.muted(glyphs.rule.repeat(Math.max(1, tableW - 2)))}`)
    } else if (limit >= 4) {
      head.push('')
    }

    // Quiet 1-line focused preview at bottom (ONLY non-redundant context, separated by 1 breathing row)
    const tail: string[] = []
    const focused = items[this.selected]
    if (focused && !this.message && limit >= 12 && tableW >= 54 && this.mode.kind === 'browse') {
      const rawTitle = plain(focused.title || t('resume.untitled'))
      const extras = [
        ...(focused.gitBranch ? [`⎇ ${plain(focused.gitBranch)}`] : []),
        ...(focused.mode === 'plan' ? [zh ? '规划模式' : 'plan'] : []),
        ...(focused.toolCount && focused.toolCount > 0 ? [zh ? `${focused.toolCount} 次工具` : `${focused.toolCount} tools`] : []),
        ...(focused.createdAt > 0 && tableW >= 88 ? [`${zh ? '创建于' : 'Created'} ${formatFullDateTime(focused.createdAt)}`] : []),
      ]
      const snippet = focused.lastPreview && plain(focused.lastPreview) !== rawTitle ? plain(focused.lastPreview) : ''
      if (extras.length || snippet) {
        const metaPart = extras.length ? theme.muted(extras.join(' · ')) : ''
        const sep = extras.length && snippet ? theme.muted('  ·  ') : ''
        const snippetPart = snippet ? theme.mutedItalic(snippet) : ''
        tail.push('')
        tail.push(truncateAnsi(`  ${theme.muted('↳')} ${metaPart}${sep}${snippetPart}`, tableW, '…'))
      }
    }
    if (this.message) tail.push('', `${theme.error(glyphs.cross)} ${theme.error(this.message)}`)

    const effectiveHeight = this.mode.kind === 'delete' ? Math.max(0, limit - 1) : limit
    const win = computeChoiceWindow(
      this.mode.kind === 'delete' ? 0 : head.length,
      items.length,
      this.selected,
      tail.length,
      effectiveHeight,
    )

    const renderedChoices = items.slice(win.start, win.end).map((item, offset) => {
      const index = win.start + offset
      const isSelected = index === this.selected
      const showUp = win.start > 0 && offset === 0
      const showDown = win.end < items.length && offset === win.end - win.start - 1
      const indicator = rowIndicator(isSelected, showUp, showDown)

      const rawTitle = plain(item.title || t('resume.untitled'))
      const isRed = isRedConversationId(item.id)
      const isActive = item.id === this.host.conversationId
      const redTag = isRed ? `${theme.error('◈ RED')} ` : ''
      const activeTag = isActive ? ` ${theme.ok(glyphs.tick)}` : ''
      const ageStr = formatRelativeAge(item.updatedAt, locale, now)
      const sizeStr = item.sizeBytes && item.sizeBytes > 0 ? formatByteSize(item.sizeBytes) : '—'

      if (!showFullCols && !showMidCols) {
        const compactMeta = theme.muted([item.sizeBytes ? sizeStr : '', ageStr].filter(Boolean).join(' · ')) + activeTag
        const leftBudget = Math.max(6, tableW - 2 - displayWidth(compactMeta) - 3)
        const baseTitle = truncateAnsi(`${redTag}${rawTitle}`, leftBudget, '…')
        return pairedLine(`${indicator} ${isSelected ? theme.focusBold(stripAnsi(baseTitle)) : baseTitle}`, compactMeta, tableW)
      }

      // Build padded Session Title cell (with disambiguating topicHint if title was just "hi"/"你好")
      const badgeWidth = (isRed ? 6 : 0) + displayWidth(activeTag)
      const innerTitleBudget = Math.max(6, titleW - badgeWidth)
      const fittedMain = truncateAnsi(rawTitle, innerTitleBudget, '…')
      let styledTitleContent = isSelected ? theme.focusBold(fittedMain) : fittedMain
      if (item.topicHint && displayWidth(fittedMain) + 3 < innerTitleBudget) {
        const hintBudget = innerTitleBudget - displayWidth(fittedMain) - 3
        const fittedHint = truncateAnsi(plain(item.topicHint), hintBudget, '…')
        styledTitleContent += isSelected ? theme.focus(` · ${fittedHint}`) : theme.muted(` · ${fittedHint}`)
      }
      const composedTitle = `${redTag}${styledTitleContent}${activeTag}`
      const titlePad = ' '.repeat(Math.max(0, titleW - displayWidth(composedTitle)))
      const titleCell = `${composedTitle}${titlePad}`

      const modelText = cleanModelName(plain(item.model || '—')) || '—'
      const ctxText = formatContextCell(item.contextTokens, item.contextWindow, item.contextEstimated)
      const turnsText = t('resume.turns', { count: item.turnCount })

      const cells = [
        `${indicator} ${titleCell}`,
        ...(modelW ? [padRightCell(modelText, modelW, isSelected ? theme.brand : theme.muted)] : []),
        ...(ctxW ? [padLeftCell(ctxText, ctxW, isSelected && ctxText !== '—' ? theme.focus : theme.muted)] : []),
        ...(sizeW ? [padLeftCell(sizeStr, sizeW, isSelected ? theme.focus : theme.muted)] : []),
        ...(turnsW ? [padLeftCell(turnsText, turnsW, isSelected ? theme.focus : theme.muted)] : []),
        ...(timeW ? [padLeftCell(ageStr, timeW, isSelected ? theme.focus : theme.muted)] : []),
      ]
      return cells.join(gap)
    })

    if (this.mode.kind === 'delete') {
      const confirmation = theme.warning(`${glyphs.warn} ${t('resume.deleteConfirm', { title: plain(this.mode.item.title || t('resume.untitled')) })}`)
      return clip([confirmation, ...renderedChoices, ...tail.slice(0, win.tailCount)].slice(0, limit), width)
    }

    return clip(
      [
        ...head.slice(0, win.headCount),
        ...renderedChoices,
        ...tail.slice(0, win.tailCount),
      ].slice(0, limit),
      width,
    )
  }

  handle(key: InputKey): void {
    if (this.disposed) return
    if (key.name === 'escape' && !key.paste) {
      if (this.mode.kind === 'browse' || this.pending) this.callbacks.onClose()
      else {
        if (this.mode.kind === 'search') { this.query = ''; this.selected = 0 }
        this.mode = { kind: 'browse' }
        this.editor = null
        this.message = null
        this.changed()
      }
      return
    }
    if (this.pending) return
    if (this.mode.kind === 'delete') {
      const item = this.mode.item
      if (key.name === 'text' && !key.paste && !key.ctrl && !key.alt && /^y$/i.test(key.text ?? '')) {
        this.mode = { kind: 'browse' }
        this.act(() => this.host.deleteConversation(item.id), item.id)
      } else {
        this.mode = { kind: 'browse' }
        this.changed()
      }
      return
    }
    if (this.editor) {
      if (key.name === 'enter' && !key.paste) {
        if (this.mode.kind === 'search') { this.mode = { kind: 'browse' }; this.editor = null }
        else if (this.mode.kind === 'rename') {
          const title = this.editor.value.trim()
          if (!title) { this.message = t('setup.required'); this.changed(); return }
          const item = this.mode.item
          this.mode = { kind: 'browse' }
          this.editor = null
          this.act(() => this.host.renameConversation(item.id, title), item.id)
        }
      } else {
        this.editor = editInput(this.editor, key, this.width, false)
        if (this.mode.kind === 'search') { this.query = this.editor.value; this.selected = 0 }
      }
      this.changed()
      return
    }
    if (key.paste) return
    const items = this.filtered()
    const current = items[this.selected]
    if (key.name === 'up' || key.name === 'wheelup') this.selected = Math.max(0, this.selected - 1)
    if (key.name === 'down' || key.name === 'wheeldown') this.selected = Math.min(Math.max(0, items.length - 1), this.selected + 1)
    if (key.name === 'pageup') this.selected = Math.max(0, this.selected - 8)
    if (key.name === 'pagedown') this.selected = Math.min(Math.max(0, items.length - 1), this.selected + 8)
    if (key.name === 'home') this.selected = 0
    if (key.name === 'end') this.selected = Math.max(0, items.length - 1)
    if (key.name === 'enter' && current) {
      if (this.host.status().busy) this.message = t('conversation.busy')
      else this.open(current.id)
    }
    if (key.name === 'text' && !key.ctrl && !key.alt) {
      if (key.text === '/') { this.mode = { kind: 'search' }; this.editor = emptyEditor(this.query) }
      if (key.text === 'r' && current) { this.mode = { kind: 'rename', item: current }; this.editor = emptyEditor(current.title); this.message = null }
      if (key.text === 'd' && current) {
        this.message = current.id === this.host.conversationId ? t('conversation.current') : null
        if (!this.message) this.mode = { kind: 'delete', item: current }
      }
    }
    this.changed()
  }

  dispose(): void { this.disposed = true; this.generation++; this.editor = null }

  private changed(): void { if (!this.disposed) this.callbacks.onChange() }

  private filtered(): ConversationSummary[] {
    const needle = this.query.trim().toLocaleLowerCase()
    const items = (this.items ?? []).filter(item => {
      if (!needle) return true
      const haystack = [
        plain(item.title || ''),
        plain(item.topicHint || ''),
        plain(item.model || ''),
        plain(item.provider || ''),
        plain(item.mode || ''),
        plain(item.gitBranch || ''),
        plain(item.lastPreview || ''),
      ].join(' ').toLocaleLowerCase()
      return haystack.includes(needle)
    })
    this.selected = Math.min(this.selected, Math.max(0, items.length - 1))
    return items
  }

  private load(preferredId?: string): void {
    const generation = ++this.generation
    this.pending = true
    void Promise.resolve().then(() => this.host.listConversations()).then(items => {
      if (this.disposed || generation !== this.generation) return
      this.items = items
      this.pending = false
      const preferred = preferredId ? this.filtered().findIndex(item => item.id === preferredId) : -1
      if (preferred >= 0) this.selected = preferred
      this.filtered()
      this.changed()
    }, caught => {
      if (this.disposed || generation !== this.generation) return
      this.pending = false
      this.message = plain(caught instanceof Error ? caught.message : String(caught))
      this.changed()
    })
  }

  private act(operation: () => Promise<boolean>, preferredId: string): void {
    const generation = ++this.generation
    this.pending = true
    this.message = null
    void Promise.resolve().then(operation).then(changed => {
      if (this.disposed || generation !== this.generation) return
      this.pending = false
      if (!changed) this.message = t('conversation.notFound')
      this.load(preferredId)
    }, caught => {
      if (this.disposed || generation !== this.generation) return
      this.pending = false
      this.message = plain(caught instanceof Error ? caught.message : String(caught))
      this.changed()
    })
    this.changed()
  }

  private open(id: string): void {
    const generation = ++this.generation
    this.pending = true
    this.message = null
    void Promise.resolve().then(() => this.host.switchConversation(id)).then(() => {
      if (this.disposed || generation !== this.generation) return
      this.pending = false
      this.callbacks.onClose()
    }, caught => {
      if (this.disposed || generation !== this.generation) return
      this.pending = false
      this.message = plain(caught instanceof Error ? caught.message : String(caught))
      this.changed()
    })
  }
}

type ModelEntry =
  | { kind: 'model'; preset: ModelPreset }
  | { kind: 'connection'; connection: ModelConnectionChoice }
  | { kind: 'setup' }

export class ModelForm implements NativeForm {
  readonly kind = 'model' as const
  editor: EditorState | null = emptyEditor()
  readonly masked = false
  private choices: ModelChoices | null = null
  private selected = 0
  private message: string | null = null
  private width = 80
  private disposed = false

  constructor(private readonly host: TerminalHost, private readonly callbacks: FormCallbacks) {
    void Promise.resolve().then(() => this.host.modelChoices()).then(choices => {
      if (this.disposed) return
      this.choices = choices
      if (choices.error && !choices.models.length) this.message = plain(choices.error)
      this.selected = Math.max(0, this.entries().findIndex(entry => entry.kind === 'model' && entry.preset.model === this.host.config.model))
      this.changed()
    }, caught => {
      if (this.disposed) return
      this.choices = { models: [], connections: [] }
      this.message = plain(caught instanceof Error ? caught.message : String(caught))
      this.changed()
    })
  }

  get editorLabel(): string { return t('model.filter') }
  get footerHint(): string { return t('model.hint') }

  rows(width: number, height: number): string[] {
    const measure = width
    this.width = Math.max(1, measure - 2)
    const cfg = this.host.config
    const current = cfg.model
    const headerRightParts = [
      cfg.provider && cfg.provider !== 'custom' ? plain(cfg.provider) : '',
      current ? cleanModelName(plain(current)) : '',
      cfg.contextWindow && cfg.contextWindow > 0 ? `ctx ${formatTokenCount(cfg.contextWindow)}` : '',
    ].filter(Boolean)
    const head = [pairedLine(theme.focusBold(t('model.title')), theme.muted(headerRightParts.join(' · ')), measure), '']
    const errTail = this.message ? ['', `${theme.error(glyphs.cross)} ${theme.error(this.message)}`] : []
    if (!this.choices) return clip([...head, `${theme.brand('✢')} ${theme.muted(t('model.loading'))}`].slice(0, Math.max(0, height)), width)
    const entries = this.entries()
    if (!entries.length) return clip([...head, theme.muted(t('model.empty')), ...errTail].slice(0, Math.max(0, height)), width)

    const rows = entries.map((entry, index) => {
      const label = entry.kind === 'model'
        ? plain(entry.preset.model)
        : entry.kind === 'connection'
          ? t('model.connection', { name: plain(entry.connection.name), model: cleanModelName(plain(entry.connection.model)) })
          : `+ ${t('model.newConnection')}`
      const isCurrent = entry.kind === 'model' && entry.preset.model === current
      const meta = entry.kind === 'model'
        ? formatModelSpecBadge(entry.preset, isCurrent, measure)
        : entry.kind === 'connection'
          ? formatModelSpecBadge(entry.connection, false, measure, true)
          : ''
      return formatOptionRow(index === this.selected, '', label, meta, measure)
    })

    const tail = [...errTail]
    const activeEntry = entries[this.selected]
    if (!this.message && activeEntry?.kind === 'model' && activeEntry.preset.description && height >= 10 && measure >= 54) {
      tail.unshift('', truncateAnsi(`  ${theme.muted('↳')} ${theme.muted(plain(activeEntry.preset.description))}`, measure, '…'))
    }
    return clip(choiceRows(head, rows, this.selected, tail, height), width)
  }

  handle(key: InputKey): void {
    if (this.disposed) return
    if (key.name === 'escape' && !key.paste) { this.callbacks.onClose(); return }
    const count = this.entries().length
    const move = { up: -1, wheelup: -1, down: 1, wheeldown: 1, pageup: -8, pagedown: 8 }[key.name as 'up']
    if (move !== undefined && !key.paste) {
      if (count) this.selected = Math.max(0, Math.min(count - 1, this.selected + move))
    } else if (key.name === 'enter' && !key.paste) {
      const entry = this.entries()[this.selected]
      if (entry) this.choose(entry)
    } else if (this.editor) {
      const query = this.editor.value
      this.editor = editInput(this.editor, key, this.width, false)
      if (this.editor.value !== query) this.selected = 0
    }
    this.changed()
  }

  dispose(): void { this.disposed = true; this.editor = null }

  private changed(): void { if (!this.disposed) this.callbacks.onChange() }

  private entries(): ModelEntry[] {
    const needle = (this.editor?.value ?? '').trim().toLocaleLowerCase()
    const matches = (text: string) => !needle || text.toLocaleLowerCase().includes(needle)
    const choices = this.choices ?? { models: [], connections: [] }
    return [
      ...choices.models
        .filter(preset => matches([
          preset.model,
          preset.description ?? '',
          preset.provider ?? '',
          preset.capabilities?.reasoning || preset.reasoning?.enabled ? 'reasoning 推理' : '',
          preset.capabilities?.vision ? 'vision 视觉' : '',
        ].join(' ')))
        .map(preset => ({ kind: 'model', preset }) as const),
      ...choices.connections
        .filter(item => !item.active && (matches(item.name) || matches(item.model) || matches(item.provider ?? '')))
        .map(connection => ({ kind: 'connection', connection }) as const),
      ...(needle ? [] : [{ kind: 'setup' } as const]),
    ]
  }

  private choose(entry: ModelEntry): void {
    if (entry.kind === 'setup') { this.callbacks.onSetup?.(); return }
    if (this.host.status().busy) { this.message = t('model.busy'); return }
    try {
      if (entry.kind === 'model') {
        this.host.selectModel(entry.preset.model, entry.preset)
        this.callbacks.onNotice?.(t('model.changed', { model: plain(entry.preset.model) }))
      } else {
        this.host.switchConnection(entry.connection.id)
        this.callbacks.onNotice?.(t('model.connectionChanged', { name: plain(entry.connection.name), model: plain(entry.connection.model) }))
      }
      this.callbacks.onClose()
    } catch (caught) {
      this.message = plain(caught instanceof Error ? caught.message : String(caught))
    }
  }
}

const ACTIVE_TASK = new Set<RuntimeTask['status']>(['starting', 'running', 'stopping'])

export class BashesForm implements NativeForm {
  readonly kind = 'bashes' as const
  editor: EditorState | null = null
  readonly masked = false
  readonly editorLabel = ''
  private tasks: RuntimeTask[]
  private selected = 0
  private message: string | null = null
  private disposed = false

  constructor(private readonly host: TerminalHost, private readonly callbacks: FormCallbacks) {
    this.tasks = host.backgroundTasks()
  }

  get footerHint(): string { return t('bashes.hint') }

  rows(width: number, height: number): string[] {
    const limit = Math.max(0, Math.floor(height))
    if (!limit) return []
    const tableW = width
    const zh = getLocale() === 'zh-CN'
    const runningCount = this.tasks.filter(task => ACTIVE_TASK.has(task.status)).length
    const countBadge = this.tasks.length
      ? theme.muted(zh ? `${runningCount} 运行中 · 共 ${this.tasks.length} 个` : `${runningCount} running · ${this.tasks.length} total`)
      : ''
    const head = [pairedLine(theme.focusBold(t('bashes.title')), countBadge, tableW), '']
    if (!this.tasks.length) return clip([...head, theme.muted(t('bashes.empty'))].slice(0, limit), width)

    const now = Date.now()
    const gapW = tableW >= 160 ? 4 : tableW >= 120 ? 3 : 2
    const gap = ' '.repeat(gapW)
    const pidW = tableW >= 72 ? (tableW >= 150 ? 14 : 10) : 0
    const sizeW = tableW >= 60 ? (tableW >= 150 ? 12 : 9) : 0
    const stateW = tableW >= 150 ? 22 : tableW >= 60 ? 16 : 14
    const gaps = ((pidW ? 1 : 0) + (sizeW ? 1 : 0) + 1) * gapW
    const cmdW = Math.max(10, tableW - 4 - gaps - pidW - sizeW - stateW)

    if (limit >= 8 && tableW >= 60) {
      const hdr = [
        `    ${padRightCell(zh ? '命令' : 'Command', cmdW, theme.muted)}`,
        ...(pidW ? [padLeftCell('PID', pidW, theme.muted)] : []),
        ...(sizeW ? [padLeftCell(zh ? '输出' : 'Output', sizeW, theme.muted)] : []),
        padLeftCell(zh ? '状态' : 'Status', stateW, theme.muted),
      ].join(gap)
      head.push(hdr, `  ${theme.muted(glyphs.rule.repeat(Math.max(1, tableW - 2)))}`)
    }

    const tail: string[] = []
    const focused = this.tasks[this.selected]
    if (focused && !this.message && limit >= 9 && tableW >= 50) {
      const sample = this.safeTaskSample(focused.id)
      const lastOutLine = sample.split(/\r?\n/).map(line => plain(line).trim()).filter(Boolean).at(-1)
      const previewParts = [
        ...(focused.cwd ? [plain(focused.cwd)] : []),
        ...(lastOutLine ? [lastOutLine] : []),
      ]
      if (previewParts.length) {
        tail.push('', truncateAnsi(`  ${theme.muted('↳')} ${theme.muted(previewParts.join('  ·  '))}`, tableW, '…'))
      }
    }
    if (this.message) tail.push('', `${theme.error(glyphs.cross)} ${theme.error(this.message)}`)

    const choices = this.tasks.map((task, index) => {
      const isSelected = index === this.selected
      const active = ACTIVE_TASK.has(task.status)
      const elapsedMs = Math.max(0, (task.endedAt ?? now) - task.startedAt)
      const dot = active ? theme.ok(glyphs.dot) : theme.muted(glyphs.hollowDot)
      const indicator = isSelected ? theme.focus(glyphs.prompt) : ' '
      const sample = this.safeTaskSample(task.id)
      const bytes = task.outputBytes ?? task.outputOffset ?? (sample ? Buffer.byteLength(sample, 'utf8') : 0)
      const stateStr = `${t(active ? 'bashes.running' : 'bashes.finished')}${task.exitCode !== undefined && task.exitCode !== null ? ` (${task.exitCode})` : ''} · ${formatShortDuration(elapsedMs)}`

      const cells = [
        `${indicator} ${dot} ${padRightCell(plain(task.command ?? task.id), cmdW, isSelected ? theme.focusBold : undefined)}`,
        ...(pidW ? [padLeftCell(task.pid ? `PID ${task.pid}` : '—', pidW, isSelected ? theme.focus : theme.muted)] : []),
        ...(sizeW ? [padLeftCell(bytes > 0 ? formatByteSize(bytes) : '—', sizeW, isSelected ? theme.focus : theme.muted)] : []),
        padLeftCell(stateStr, stateW, isSelected ? theme.focus : theme.muted),
      ]
      return cells.join(gap)
    })

    return clip(choiceRows(head, choices, this.selected, tail, limit), width)
  }

  private safeTaskSample(id: string): string {
    try { return this.host.taskOutput(id) } catch { return '' }
  }

  handle(key: InputKey): void {
    if (this.disposed || key.paste) return
    if (key.name === 'escape') { this.callbacks.onClose(); return }
    const task = this.tasks[this.selected]
    if (key.name === 'up' || key.name === 'wheelup') this.selected = Math.max(0, this.selected - 1)
    else if (key.name === 'down' || key.name === 'wheeldown') this.selected = Math.min(Math.max(0, this.tasks.length - 1), this.selected + 1)
    else if (key.name === 'enter' && task) {
      this.callbacks.onDetail?.(t('bashes.output', { command: plain(task.command ?? task.id) }), this.host.taskOutput(task.id) || t('shell.empty'))
      this.callbacks.onClose()
      return
    } else if (key.name === 'text' && key.text === 'k' && task && ACTIVE_TASK.has(task.status)) {
      this.message = null
      void this.host.stopTask(task.id).then(() => {
        if (this.disposed) return
        this.callbacks.onNotice?.(t('bashes.stopped', { command: plain(task.command ?? task.id) }))
        this.tasks = this.host.backgroundTasks()
        this.changed()
      }, caught => {
        if (this.disposed) return
        this.message = plain(caught instanceof Error ? caught.message : String(caught))
        this.changed()
      })
    }
    this.changed()
  }

  dispose(): void { this.disposed = true }

  private changed(): void { if (!this.disposed) this.callbacks.onChange() }
}

const MUTATING_TOOLS = new Set(['write_file', 'replace_file', 'edit_file', 'multi_edit', 'apply_patch', 'delete_file'])

interface RewindEntry {
  id: string
  promptNumber: number
  timestamp: number
  text: string
  fullText: string
  isBash: boolean
  droppedTurns: number
  turnEdits: number
  droppedEdits: number
  turnDiff: TurnDiffStats
  restoreDiff: TurnDiffStats
  replyPreview: string
}

interface RewindConfirmOption {
  key: RewindMode | 'cancel'
  label: string
  description: string
}

function shortRewindFile(filePath: string): string {
  return displayWidth(filePath) <= 28 ? filePath : basename(filePath)
}

function formatDiffCounts(insertions: number, deletions: number): string {
  const parts: string[] = []
  if (insertions > 0) parts.push(theme.add(`+${insertions}`))
  if (deletions > 0) parts.push(theme.remove(`-${deletions}`))
  return parts.join(' ')
}

function formatTurnDiffInline(stats: TurnDiffStats, fallbackEdits: number, zh: boolean, selected: boolean): string {
  const count = stats.filesChanged.length
  if (count === 0) {
    if (fallbackEdits > 0) {
      const label = zh ? `${fallbackEdits} 处文件改动` : `${fallbackEdits} file edit${fallbackEdits === 1 ? '' : 's'}`
      return selected ? theme.focus(label) : theme.muted(label)
    }
    return theme.muted(zh ? '无代码变更' : 'No code changes')
  }
  const filesLabel = count === 1
    ? shortRewindFile(stats.filesChanged[0]!)
    : count === 2
      ? `${shortRewindFile(stats.filesChanged[0]!)}, ${shortRewindFile(stats.filesChanged[1]!)}`
      : zh ? `${count} 个文件变更` : `${count} files changed`
  const styledFiles = selected ? theme.code(filesLabel) : theme.muted(filesLabel)
  const counts = formatDiffCounts(stats.insertions, stats.deletions)
  return counts ? `${styledFiles} ${counts}` : styledFiles
}

function formatRestoreImpactLine(stats: TurnDiffStats, zh: boolean): string {
  const count = stats.filesChanged.length
  const fileText = count === 1
    ? theme.code(shortRewindFile(stats.filesChanged[0]!))
    : count === 2
      ? theme.code(`${shortRewindFile(stats.filesChanged[0]!)}, ${shortRewindFile(stats.filesChanged[1]!)}`)
      : theme.code(zh ? `${count} 个文件` : `${count} files`)
  const counts = formatDiffCounts(stats.insertions, stats.deletions)
  const countsSuffix = counts ? ` (${counts})` : ''
  const skippedSuffix = stats.unrestorableFiles > 0
    ? theme.warning(zh ? ` · 另有 ${stats.unrestorableFiles} 个文件无快照保留不变` : ` · ${stats.unrestorableFiles} without snapshot kept`)
    : ''
  return zh
    ? `${theme.muted('代码影响：')}将还原 ${fileText}${countsSuffix}${skippedSuffix}`
    : `${theme.muted('Code: ')}Restores ${fileText}${countsSuffix}${skippedSuffix}`
}

export class RewindForm implements NativeForm {
  readonly kind = 'rewind' as const
  editor: EditorState | null = null
  readonly masked = false
  readonly editorLabel = ''
  private readonly messages: RewindEntry[]
  private selected = 0
  private confirming: RewindEntry | null = null
  private confirmIndex = 0
  private disposed = false

  constructor(host: TerminalHost, private readonly callbacks: FormCallbacks) {
    const allTurns = host.turns()
    const workspacePath = (host as { workspacePath?: string }).workspacePath ?? ''
    const userIndices: number[] = []
    for (let idx = 0; idx < allTurns.length; idx++) {
      const turn = allTurns[idx]!
      if (turn.role === 'user' && !turn.metadata?.internal) userIndices.push(idx)
    }

    const entries: RewindEntry[] = []
    for (let pos = 0; pos < userIndices.length; pos++) {
      const idx = userIndices[pos]!
      const nextUserIdx = userIndices[pos + 1] ?? allTurns.length
      const turn = allTurns[idx]!
      const rawText = splitShellContext(turn.content).text
      const cleanFull = stripAnsi(rawText.replace(/\r\n?/g, '\n')).trim()
      const isBash = rawText.trimStart().startsWith('!')
      let turnEdits = 0
      let droppedEdits = 0
      let replyPreview = ''

      for (let j = idx + 1; j < nextUserIdx; j++) {
        const stepTurn = allTurns[j]!
        if (stepTurn.role === 'assistant' && !replyPreview && stepTurn.content.trim()) {
          replyPreview = cleanPreviewSnippet(stepTurn.content, 110)
        }
        for (const call of stepTurn.toolCalls ?? []) {
          if (MUTATING_TOOLS.has(call.name)) turnEdits++
        }
      }
      for (let j = idx; j < allTurns.length; j++) {
        for (const call of allTurns[j]!.toolCalls ?? []) {
          if (MUTATING_TOOLS.has(call.name)) droppedEdits++
        }
      }

      const nextTurnId = userIndices[pos + 1] !== undefined ? allTurns[userIndices[pos + 1]!]!.id : undefined
      const turnDiff = typeof host.inspectRewindDiff === 'function'
        ? host.inspectRewindDiff(turn.id, nextTurnId)
        : summarizeTurnRangeDiff(allTurns, workspacePath, idx, nextUserIdx)
      const restoreDiff = typeof host.inspectRewindDiff === 'function'
        ? host.inspectRewindDiff(turn.id)
        : summarizeTurnRangeDiff(allTurns, workspacePath, idx, allTurns.length)

      entries.push({
        id: turn.id,
        promptNumber: pos + 1,
        timestamp: turn.timestamp,
        text: plain(rawText),
        fullText: cleanFull,
        isBash,
        droppedTurns: userIndices.length - pos,
        turnEdits,
        droppedEdits,
        turnDiff,
        restoreDiff,
        replyPreview,
      })
    }

    this.messages = entries
    // Focus the most recent user message right above `(current)`, matching Claude Code.
    this.selected = Math.max(0, entries.length - 1)
  }

  get footerHint(): string {
    return t(this.confirming ? 'rewind.confirmHint' : 'rewind.hint')
  }

  private buildConfirmOptions(entry: RewindEntry, zh: boolean): RewindConfirmOption[] {
    if (entry.restoreDiff.restorableFiles > 0) {
      return [
        {
          key: 'both',
          label: zh ? '恢复代码与对话' : 'Restore code and conversation',
          description: zh ? '回退对话历史，并将工作区文件还原至此消息之前' : 'Rewind conversation and restore workspace files',
        },
        {
          key: 'conversation',
          label: zh ? '仅恢复对话' : 'Restore conversation',
          description: zh ? '仅撤回后续对话历史，保留当前磁盘代码不变' : 'Rewind conversation only; keep current files',
        },
        {
          key: 'code',
          label: zh ? '仅恢复代码' : 'Restore code',
          description: zh ? '仅还原工作区文件改动，保留完整对话记录' : 'Restore workspace files only; keep conversation',
        },
        {
          key: 'cancel',
          label: zh ? '放弃并退出' : 'Never mind',
          description: zh ? '不做任何修改，直接返回会话' : 'Return to session without changes',
        },
      ]
    }
    return [
      {
        key: 'conversation',
        label: zh ? '恢复对话' : 'Restore conversation',
        description: zh ? '撤回此条及后续对话，并将原提问放回输入框' : 'Rewind to before this message and restore prompt to input',
      },
      {
        key: 'cancel',
        label: zh ? '放弃并退出' : 'Never mind',
        description: zh ? '不做任何修改，直接返回会话' : 'Return to session without changes',
      },
    ]
  }

  rows(width: number, height: number): string[] {
    const limit = Math.max(0, Math.floor(height))
    if (!limit) return []
    const tableW = Math.max(1, width)
    const locale = getLocale()
    const zh = locale === 'zh-CN'
    const now = Date.now()
    const topRule = theme.focus(glyphs.rule.repeat(tableW))

    if (!this.messages.length) {
      return clip([topRule, theme.focusBold(t('rewind.title')), '', theme.muted(t('rewind.empty'))].slice(0, limit), width)
    }

    if (this.confirming) {
      return this.renderConfirmRows(this.confirming, tableW, limit, locale, zh, now)
    }

    const totalItems = this.messages.length + 1
    const activeEntry = this.selected < this.messages.length ? this.messages[this.selected] : undefined
    const statusBadge = activeEntry
      ? theme.muted(zh ? `共 ${this.messages.length} 条提问 · #${activeEntry.promptNumber}` : `${this.messages.length} prompts · #${activeEntry.promptNumber}`)
      : theme.muted(zh ? `共 ${this.messages.length} 条提问 · 当前位置` : `${this.messages.length} prompts · current`)

    const head: string[] = []
    if (limit >= 6) head.push(topRule)
    if (limit >= 3) head.push(pairedLine(theme.focusBold(t('rewind.title')), statusBadge, tableW))
    if (limit >= 6) head.push(theme.muted(t('rewind.subtitle')))
    if (limit >= 9) head.push('')

    const bodyBudget = Math.max(1, limit - head.length)
    const ordPad = this.messages.length >= 10 ? 3 : 2
    const prefixCols = 4 + ordPad

    if (bodyBudget < 3) {
      const compactChoices = Array.from({ length: totalItems }, (_, idx) => {
        const isSelected = idx === this.selected
        if (idx === this.messages.length) {
          return formatOptionRow(isSelected, glyphs.hollowDot, t('rewind.current'), '', tableW)
        }
        const msg = this.messages[idx]!
        return formatOptionRow(isSelected, `#${msg.promptNumber}`, msg.text || '…', '', tableW)
      })
      return clip(choiceRows(head, compactChoices, this.selected, [], limit), width)
    }

    const useSpacer = bodyBudget >= 14
    const stride = useSpacer ? 3 : 2
    const fitsAll = useSpacer
      ? totalItems * 2 + Math.max(0, totalItems - 1) <= bodyBudget
      : totalItems * 2 <= bodyBudget

    let start = 0
    let end = totalItems
    if (!fitsAll) {
      const indicatorReserve = Math.min(2, Math.max(0, bodyBudget - 2))
      const availForCards = Math.max(2, bodyBudget - indicatorReserve)
      const maxCards = Math.max(1, Math.floor((availForCards + (useSpacer ? 1 : 0)) / stride))
      start = Math.max(0, Math.min(this.selected - Math.floor(maxCards / 2), totalItems - maxCards))
      end = Math.min(totalItems, start + maxCards)
    }

    const out: string[] = [...head]
    if (start > 0) {
      out.push(theme.muted(zh ? `  ${glyphs.up} 更早还有 ${start} 条消息` : `  ${glyphs.up} ${start} earlier message${start === 1 ? '' : 's'}`))
    }

    for (let idx = start; idx < end; idx++) {
      if (idx > start && useSpacer && out.length + 3 <= limit) {
        out.push('')
      }
      const isSelected = idx === this.selected
      const pointer = isSelected ? theme.focusBold(glyphs.prompt) : ' '

      if (idx === this.messages.length) {
        const dotRaw = glyphs.hollowDot.padEnd(ordPad, ' ')
        const dotStyled = isSelected ? theme.brandBold(dotRaw) : theme.muted(dotRaw)
        const curTitle = isSelected ? theme.focusBold(t('rewind.current')) : theme.mutedBold(t('rewind.current'))
        out.push(`${pointer} ${dotStyled}  ${curTitle}`)
        out.push(`${' '.repeat(prefixCols)}${theme.muted(truncateAnsi(t('rewind.currentDetail'), Math.max(8, tableW - prefixCols), '…'))}`)
        continue
      }

      const message = this.messages[idx]!
      const ordRaw = `#${message.promptNumber}`.padEnd(ordPad, ' ')
      const ordStyled = isSelected ? theme.brandBold(ordRaw) : theme.muted(ordRaw)
      const ageStr = message.timestamp > 0 ? formatRelativeAge(message.timestamp, locale, now) : ''
      const ageStyled = ageStr ? (isSelected ? theme.focus(ageStr) : theme.muted(ageStr)) : ''
      const ageReserve = ageStr ? displayWidth(ageStr) + 3 : 0
      const promptBudget = Math.max(10, tableW - prefixCols - ageReserve)
      const fittedPrompt = truncateAnsi(message.text || '…', promptBudget, '…')
      const promptStyled = message.isBash
        ? (isSelected ? theme.bold(theme.shell(fittedPrompt)) : theme.shell(fittedPrompt))
        : (isSelected ? theme.focusBold(fittedPrompt) : fittedPrompt)
      const left1 = `${pointer} ${ordStyled}  ${promptStyled}`
      out.push(ageStyled ? pairedLine(left1, ageStyled, tableW) : left1)

      const subBudget = Math.max(8, tableW - prefixCols)
      const diffInline = formatTurnDiffInline(message.turnDiff, message.turnEdits, zh, isSelected)
      let subContent = diffInline
      if (message.replyPreview) {
        const remCols = subBudget - displayWidth(diffInline) - 5
        if (remCols >= 12) {
          const snippet = truncateAnsi(plain(message.replyPreview), remCols, '…')
          subContent = `${diffInline}${theme.muted('  ·  ')}${isSelected ? snippet : theme.muted(snippet)}`
        }
      }
      out.push(`${' '.repeat(prefixCols)}${truncateAnsi(subContent, subBudget, '…')}`)
    }

    const hiddenAfter = totalItems - end
    if (hiddenAfter > 0 && out.length < limit) {
      out.push(theme.muted(zh ? `  ${glyphs.down} 后续还有 ${hiddenAfter} 个节点` : `  ${glyphs.down} ${hiddenAfter} newer item${hiddenAfter === 1 ? '' : 's'}`))
    }

    return clip(out.slice(0, limit), width)
  }

  private renderConfirmRows(
    entry: RewindEntry,
    tableW: number,
    limit: number,
    locale: ReturnType<typeof getLocale>,
    zh: boolean,
    now: number,
  ): string[] {
    const options = this.buildConfirmOptions(entry, zh)
    const selectedOpt = options[this.confirmIndex] ?? options[0]!
    const ageStr = entry.timestamp > 0 ? formatRelativeAge(entry.timestamp, locale, now) : ''
    const rightBadge = theme.muted([`#${entry.promptNumber}`, ...(ageStr ? [ageStr] : [])].join(' · '))

    const head: string[] = [
      theme.focus(glyphs.rule.repeat(tableW)),
      pairedLine(theme.focusBold(t('rewind.title')), rightBadge, tableW),
      theme.muted(zh ? '确认恢复到发送这条消息之前的状态：' : 'Confirm you want to restore to the point before you sent this message:'),
      '',
    ]

    const quoteWidth = Math.max(16, tableW - 6)
    const wrappedQuote = wrapAnsi(entry.fullText || entry.text || '…', quoteWidth)
    const quoteLines = wrappedQuote.slice(0, 3).map((line, i) => {
      const clipped = i === 2 && wrappedQuote.length > 3 ? truncateAnsi(`${line}…`, quoteWidth, '…') : line
      const styled = entry.isBash ? theme.shell(clipped) : theme.bold(clipped)
      return `  ${theme.focus(glyphs.quoteBar)} ${styled}`
    })
    head.push(...quoteLines, '')

    const convImpact = selectedOpt.key === 'both' || selectedOpt.key === 'conversation'
      ? (zh
          ? `${theme.muted('对话影响：')}撤回此条及后续共 ${theme.focusBold(String(entry.droppedTurns))} 轮消息，原提问放回输入框`
          : `${theme.muted('Conversation: ')}Rewinds ${theme.focusBold(String(entry.droppedTurns))} turn${entry.droppedTurns === 1 ? '' : 's'} and restores prompt to input`)
      : selectedOpt.key === 'code'
        ? theme.muted(zh ? '对话影响：对话历史将完整保留' : 'Conversation: The conversation will be unchanged.')
        : theme.muted(zh ? '对话影响：不作任何更改' : 'Conversation: Unchanged.')

    const codeImpact = selectedOpt.key === 'both' || selectedOpt.key === 'code'
      ? formatRestoreImpactLine(entry.restoreDiff, zh)
      : (entry.restoreDiff.filesChanged.length > 0 || entry.droppedEdits > 0)
        ? theme.muted(zh ? '代码影响：工作区文件将保持当前状态（不撤销磁盘改动）' : 'Code: The code will be unchanged.')
        : theme.muted(zh ? '代码影响：该节点之后无代码文件变更' : 'Code: No code changes after this point.')

    head.push(`  ${truncateAnsi(convImpact, Math.max(12, tableW - 2), '…')}`)
    head.push(`  ${truncateAnsi(codeImpact, Math.max(12, tableW - 2), '…')}`)
    head.push('')

    const labelColW = Math.max(...options.map((opt, i) => displayWidth(`${i + 1}. ${opt.label}`))) + 3
    const showDesc = tableW >= labelColW + 24
    const choices = options.map((opt, idx) => {
      const isSelected = idx === this.confirmIndex
      const pointer = isSelected ? theme.focusBold(glyphs.prompt) : ' '
      const numbered = `${idx + 1}. ${opt.label}`
      if (!showDesc) {
        return `${pointer} ${isSelected ? theme.focusBold(numbered) : numbered}`
      }
      const paddedLabel = padRightCell(numbered, labelColW, isSelected ? theme.focusBold : undefined)
      const descBudget = Math.max(8, tableW - 2 - labelColW)
      const descText = truncateAnsi(opt.description, descBudget, '…')
      return `${pointer} ${paddedLabel}${isSelected ? theme.focus(descText) : theme.muted(descText)}`
    })

    const tail: string[] = []
    if (selectedOpt.key === 'both' || selectedOpt.key === 'code') {
      const warnNote = zh
        ? `${glyphs.warn} 回退仅还原文件编辑工具记录的快照改动，不影响手动修改或终端命令产生的副作用。`
        : `${glyphs.warn} Rewind restores file-tool snapshots only; manual edits or shell command side effects are unaffected.`
      tail.push('', `  ${theme.muted(truncateAnsi(warnNote, Math.max(12, tableW - 2), '…'))}`)
    }

    return clip(choiceRows(head, choices, this.confirmIndex, tail, limit), tableW)
  }

  private executeConfirmChoice(entry: RewindEntry, option: RewindConfirmOption): void {
    if (option.key === 'cancel') {
      this.callbacks.onClose()
      return
    }
    this.callbacks.onClose()
    this.callbacks.onRewind?.(entry.id, option.key)
  }

  handle(key: InputKey): void {
    if (this.disposed || key.paste) return

    if (this.confirming) {
      const zh = getLocale() === 'zh-CN'
      const options = this.buildConfirmOptions(this.confirming, zh)
      if (key.name === 'escape' || key.name === 'backspace' || key.name === 'left') {
        this.confirming = null
        this.confirmIndex = 0
        this.callbacks.onChange()
        return
      }
      if (key.name === 'up' || key.name === 'wheelup' || (!key.ctrl && !key.alt && key.text === 'k')) {
        this.confirmIndex = Math.max(0, this.confirmIndex - 1)
        this.callbacks.onChange()
        return
      }
      if (key.name === 'down' || key.name === 'wheeldown' || (!key.ctrl && !key.alt && key.text === 'j')) {
        this.confirmIndex = Math.min(options.length - 1, this.confirmIndex + 1)
        this.callbacks.onChange()
        return
      }
      if (!key.ctrl && !key.alt && key.text && /^[1-4]$/.test(key.text)) {
        const idx = Number(key.text) - 1
        if (idx >= 0 && idx < options.length) {
          this.executeConfirmChoice(this.confirming, options[idx]!)
          return
        }
      }
      if (key.name === 'enter') {
        const chosen = options[this.confirmIndex]
        if (chosen) this.executeConfirmChoice(this.confirming, chosen)
        return
      }
      return
    }

    if (key.name === 'escape') {
      this.callbacks.onClose()
      return
    }
    if (!this.messages.length) return

    const maxIndex = this.messages.length // includes `(current)` anchor at `messages.length`
    if (key.name === 'up' || key.name === 'wheelup' || (!key.ctrl && !key.alt && key.text === 'k')) {
      this.selected = Math.max(0, this.selected - 1)
    } else if (key.name === 'down' || key.name === 'wheeldown' || (!key.ctrl && !key.alt && key.text === 'j')) {
      this.selected = Math.min(maxIndex, this.selected + 1)
    } else if (key.name === 'pageup') {
      this.selected = Math.max(0, this.selected - 5)
    } else if (key.name === 'pagedown') {
      this.selected = Math.min(maxIndex, this.selected + 5)
    } else if (key.name === 'home') {
      this.selected = 0
    } else if (key.name === 'end') {
      this.selected = maxIndex
    } else if (key.name === 'enter') {
      if (this.selected >= this.messages.length) {
        this.callbacks.onClose()
        return
      }
      const target = this.messages[this.selected]
      if (target) {
        this.confirming = target
        this.confirmIndex = 0
        this.callbacks.onChange()
      }
      return
    }
    this.callbacks.onChange()
  }

  dispose(): void { this.disposed = true }
}

export class EffortForm implements NativeForm {
  readonly kind = 'effort' as const
  editor: EditorState | null = null
  readonly masked = false
  readonly editorLabel = ''
  private selected: number
  private message: string | null = null
  private disposed = false

  constructor(private readonly host: TerminalHost, private readonly callbacks: FormCallbacks) {
    const current = host.status().reasoning
    const currentKey = !current || current.enabled === false || current.effort === 'none'
      ? 'off'
      : (current.effort === 'minimal' ? 'low' : current.effort === 'xhigh' ? 'max' : (current.effort ?? 'medium'))
    const idx = EFFORT_CHOICES.findIndex(item => item.value === currentKey)
    this.selected = idx >= 0 ? idx : 2
  }

  get footerHint(): string { return t('effort.hint') }

  rows(width: number, height: number): string[] {
    const measure = width
    const zh = getLocale() === 'zh-CN'
    const current = this.host.status().reasoning
    const activeVal = !current || current.enabled === false || current.effort === 'none' ? 'off' : (current.effort ?? 'medium')
    const head = [pairedLine(theme.focusBold(t('effort.title')), theme.muted(cleanModelName(plain(this.host.status().model))), measure), '']
    const tail = this.message ? ['', `${theme.error(glyphs.cross)} ${theme.error(this.message)}`] : []
    const choices = EFFORT_CHOICES.map((item, index) => {
      const label = `${item.glyph} ${zh ? item.labelZh : item.labelEn}`
      const isCurrent = item.value === activeVal
      const right = isCurrent
        ? theme.ok(`${glyphs.tick} ${t('model.current')}`)
        : theme.muted(zh ? item.descZh : item.descEn)
      return formatOptionRow(index === this.selected, `${index + 1}.`, label, right, measure)
    })
    return clip(choiceRows(head, choices, this.selected, tail, height), width)
  }

  handle(key: InputKey): void {
    if (this.disposed || key.paste) return
    if (key.name === 'escape') { this.callbacks.onClose(); return }
    if (key.name === 'up' || key.name === 'wheelup') {
      this.selected = (this.selected + EFFORT_CHOICES.length - 1) % EFFORT_CHOICES.length
    } else if (key.name === 'down' || key.name === 'wheeldown') {
      this.selected = (this.selected + 1) % EFFORT_CHOICES.length
    } else if (!key.ctrl && !key.alt && (key.name === 'enter' || (key.name === 'text' && /^[1-5]$/.test(key.text ?? '')))) {
      const index = key.name === 'enter' ? this.selected : Number(key.text) - 1
      const choice = EFFORT_CHOICES[index]
      if (!choice) return
      try {
        this.host.setReasoningEffort(choice.value)
        const zh = getLocale() === 'zh-CN'
        this.callbacks.onNotice?.(t('effort.saved', { effort: zh ? choice.labelZh : choice.labelEn }))
        this.callbacks.onClose()
        return
      } catch (caught) {
        this.message = plain(caught instanceof Error ? caught.message : String(caught))
      }
    }
    this.callbacks.onChange()
  }

  dispose(): void { this.disposed = true }
}

export class DiffForm implements NativeForm {
  readonly kind = 'diff' as const
  editor: EditorState | null = null
  readonly masked = false
  readonly editorLabel = ''
  private snapshot: WorkspaceDiffSnapshot | null = null
  private selectedFile = 0
  private lineScroll = 0
  private disposed = false

  constructor(private readonly host: TerminalHost, private readonly callbacks: FormCallbacks) {
    void this.host.workspaceDiff().then(result => {
      if (this.disposed) return
      this.snapshot = result
      this.callbacks.onChange()
    })
  }

  get footerHint(): string { return t('diff.hint') }

  rows(width: number, height: number): string[] {
    const limit = Math.max(0, Math.floor(height))
    if (!limit) return []
    if (!this.snapshot) {
      return clip([theme.focusBold(t('diff.title')), '', `${theme.brand('✢')} ${theme.muted(t('diff.loading'))}`].slice(0, limit), width)
    }
    if (!this.snapshot.gitAvailable) {
      return clip([theme.focusBold(t('diff.title')), '', theme.muted(t('diff.notGit'))].slice(0, limit), width)
    }
    if (!this.snapshot.files.length) {
      const branch = this.snapshot.branch ? theme.muted(this.snapshot.branch) : ''
      return clip([pairedLine(theme.focusBold(t('diff.title')), branch, width), '', `${theme.ok(glyphs.tick)} ${theme.muted(t('diff.clean'))}`].slice(0, limit), width)
    }

    const files = this.snapshot.files
    const activeIdx = Math.max(0, Math.min(this.selectedFile, files.length - 1))
    const activeFile = files[activeIdx]!
    const summaryRight = [
      this.snapshot.branch ? theme.muted(this.snapshot.branch) : '',
      theme.add(`+${this.snapshot.totalAdded}`),
      theme.remove(`-${this.snapshot.totalRemoved}`),
    ].filter(Boolean).join(' ')
    const header = pairedLine(
      `${theme.focusBold(t('diff.title'))} ${theme.muted(`(${activeIdx + 1}/${files.length})`)}`,
      summaryRight,
      width,
    )

    const fileListBudget = Math.min(files.length, Math.max(1, Math.min(4, Math.floor((limit - 3) / 3))))
    const fileStart = Math.max(0, Math.min(activeIdx - Math.floor(fileListBudget / 2), files.length - fileListBudget))
    const fileRows = files.slice(fileStart, fileStart + fileListBudget).map((file, offset) => {
      const idx = fileStart + offset
      const selected = idx === activeIdx
      const badgePaint = file.status === 'A' || file.status === '?' ? theme.ok : file.status === 'D' ? theme.error : theme.warning
      const stats = `${file.added ? theme.add(`+${file.added}`) : ''}${file.added && file.removed ? ' ' : ''}${file.removed ? theme.remove(`-${file.removed}`) : ''}`
      return formatOptionRow(selected, badgePaint(file.status), plain(file.path), stats, width)
    })

    const chromeRows = [header, ...fileRows, dashedRule(width, theme.muted)]
    const diffBudget = Math.max(0, limit - chromeRows.length)
    if (diffBudget <= 0) return clip(chromeRows.slice(0, limit), width)

    const lang = inferLanguageFromPath(activeFile.path)
    const maxScroll = Math.max(0, activeFile.lines.length - diffBudget)
    this.lineScroll = Math.max(0, Math.min(this.lineScroll, maxScroll))
    const slice = activeFile.lines.slice(this.lineScroll, this.lineScroll + diffBudget)
    const diffRendered = slice.length
      ? slice.map(line => renderDiffLine(line, width, lang))
      : [theme.muted(`  ${t('diff.binaryOrEmpty')}`)]

    return [...clip(chromeRows, width), ...diffRendered].slice(0, limit)
  }

  handle(key: InputKey): void {
    if (this.disposed || key.paste) return
    if (key.name === 'escape') { this.callbacks.onClose(); return }
    const files = this.snapshot?.files ?? []
    if (!files.length) return
    if (key.name === 'up' || (key.name === 'tab' && key.shift) || key.text === '[') {
      this.selectedFile = (this.selectedFile + files.length - 1) % files.length
      this.lineScroll = 0
    } else if (key.name === 'down' || (key.name === 'tab' && !key.shift) || key.text === ']') {
      this.selectedFile = (this.selectedFile + 1) % files.length
      this.lineScroll = 0
    } else if (key.name === 'pageup' || key.name === 'wheelup' || key.text === 'k') {
      this.lineScroll = Math.max(0, this.lineScroll - (key.text === 'k' ? 2 : 6))
    } else if (key.name === 'pagedown' || key.name === 'wheeldown' || key.text === 'j') {
      this.lineScroll += key.text === 'j' ? 2 : 6
    }
    this.callbacks.onChange()
  }

  dispose(): void { this.disposed = true }
}
