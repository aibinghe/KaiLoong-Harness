import type { WorkbenchCommandDefinition, WorkbenchCommandResult } from '@fluxagent/workbench'
import { brandIcon } from '@fluxagent/renderer/brandIcons'
import { presentDesktopError } from './conversationRendering'
import { t, type MessageKey } from '@fluxagent/i18n'

interface CommandPaletteOptions {
  getConversationId(): string | undefined
  onResult(result: WorkbenchCommandResult): void | Promise<void>
  showToast(message: string): void
}

const commandGroupLabels: Record<WorkbenchCommandDefinition['group'], MessageKey> = {
  Run: 'command.category.run',
  Workspace: 'command.category.workspace',
  Capabilities: 'command.category.capabilities',
  Tools: 'command.category.tools',
  Conversation: 'command.category.conversation',
}
const commandMessages: Record<string, [MessageKey, MessageKey]> = {
  'mode.vibe': ['command.mode.vibe.title', 'command.mode.vibe.detail'],
  'mode.plan': ['command.mode.plan.title', 'command.mode.plan.detail'],
  'run.pause': ['command.run.pause.title', 'command.run.pause.detail'],
  'run.resume': ['command.run.resume.title', 'command.run.resume.detail'],
  'run.stop': ['command.run.stop.title', 'command.run.stop.detail'],
  'context.open': ['command.context.open.title', 'command.context.open.detail'],
  'context.compact': ['command.context.compact.title', 'command.context.compact.detail'],
  'git.open': ['command.git.open.title', 'command.git.open.detail'],
  'git.refresh': ['command.git.refresh.title', 'command.git.refresh.detail'],
  'activity.open': ['command.activity.open.title', 'command.activity.open.detail'],
  'mcp.open': ['command.mcp.open.title', 'command.mcp.open.detail'],
  'skills.open': ['command.skills.open.title', 'command.skills.open.detail'],
  'conversation.new': ['command.conversation.new.title', 'command.conversation.new.detail'],
  'flow.retry': ['command.flow.retry.title', 'command.flow.retry.detail'],
  'flow.export': ['command.flow.export.title', 'command.flow.export.detail'],
}

export interface CommandPaletteController {
  open(): Promise<void>
  close(): void
  isOpen(): boolean
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;')
}

function commandPaletteIcon(name: 'command' | 'upDown' | 'enter'): string {
  return brandIcon(name === 'command' ? 'terminal' : name)
}

export function createCommandPalette(
  app: HTMLDivElement,
  bridge: FluxAgentDesktopBridge,
  options: CommandPaletteOptions,
): CommandPaletteController {
  const overlay = document.createElement('div')
  overlay.className = 'command-palette-overlay'
  overlay.setAttribute('aria-hidden', 'true')
  overlay.innerHTML = `
    <button class="command-palette-backdrop" aria-label="${t('command.close')}"></button>
    <section class="command-palette-window" role="dialog" aria-modal="true" aria-label="${t('command.close')}">
      <div class="command-search-row"><span class="command-search-icon">${commandPaletteIcon('command')}</span><input id="command-search" placeholder="${t('command.search')}" autocomplete="off" spellcheck="false"><kbd>Esc</kbd></div>
      <div class="command-results" id="command-results"></div>
      <footer><span>${commandPaletteIcon('upDown')}${t('command.select')}</span><span>${commandPaletteIcon('enter')}${t('command.execute')}</span></footer>
    </section>`
  app.append(overlay)

  const input = overlay.querySelector<HTMLInputElement>('#command-search')!
  const results = overlay.querySelector<HTMLDivElement>('#command-results')!
  let commands: WorkbenchCommandDefinition[] = []
  let visible: WorkbenchCommandDefinition[] = []
  let activeIndex = 0
  let loading: Promise<void> | null = null

  async function ensureCommands(): Promise<void> {
    if (commands.length > 0) return
    if (!loading) loading = bridge.listCommands().then(items => { commands = items }).finally(() => { loading = null })
    return loading
  }

  function render(): void {
    const query = input.value.trim().toLowerCase()
    visible = commands.filter(command => {
      const haystack = `${command.title} ${command.detail} ${command.group} ${command.keywords.join(' ')}`.toLowerCase()
      return !query || haystack.includes(query)
    }).slice(0, 18)
    activeIndex = Math.max(0, Math.min(activeIndex, visible.length - 1))
    if (visible.length === 0) {
      results.innerHTML = `<div class="command-empty">${t('command.empty')}</div>`
      return
    }
    let previousGroup = ''
    results.innerHTML = visible.map((command, index) => {
      const [titleKey, detailKey] = commandMessages[command.id] || []
      const title = titleKey ? t(titleKey) : command.title
      const detail = detailKey ? t(detailKey) : command.detail
      const group = command.group !== previousGroup ? `<div class="command-group-label">${escapeHtml(t(commandGroupLabels[command.group]))}</div>` : ''
      previousGroup = command.group
      return `${group}<button class="command-result ${index === activeIndex ? 'active' : ''}" data-command-id="${command.id}" data-command-index="${index}">${command.slash ? `<code>${escapeHtml(command.slash)}</code>` : ''}<span><strong>${escapeHtml(title)}</strong><small>${escapeHtml(detail)}</small></span>${command.shortcut ? `<kbd>${escapeHtml(command.shortcut)}</kbd>` : `<i>${commandPaletteIcon('enter')}</i>`}</button>`
    }).join('')
    results.querySelectorAll<HTMLButtonElement>('[data-command-id]').forEach(button => {
      button.addEventListener('pointerenter', () => {
        activeIndex = Number(button.dataset.commandIndex || 0)
        render()
      })
      button.addEventListener('click', () => void execute(button.dataset.commandId || ''))
    })
    results.querySelector<HTMLElement>('.command-result.active')?.scrollIntoView({ block: 'nearest' })
  }

  async function execute(commandId: string): Promise<void> {
    const command = visible.find(item => item.id === commandId)
    if (!command) return
    close()
    try {
      const conversationId = command.id === 'run.stop' ? options.getConversationId() : undefined
      if (command.id === 'run.stop' && !conversationId) {
        options.showToast(t('command.run.stop.idle'))
        return
      }
      const result = await bridge.executeCommand(command.id, conversationId)
      if (result.message) options.showToast(result.message)
      await options.onResult(result)
    } catch (error) {
      options.showToast(presentDesktopError(error))
    }
  }

  async function open(): Promise<void> {
    overlay.classList.add('visible')
    overlay.setAttribute('aria-hidden', 'false')
    input.value = ''
    activeIndex = 0
    results.innerHTML = `<div class="command-empty">${t('command.loading')}</div>`
    try {
      await ensureCommands()
      render()
      input.focus()
    } catch (error) {
      results.innerHTML = `<div class="command-empty">${escapeHtml(presentDesktopError(error))}</div>`
    }
  }

  function close(): void {
    overlay.classList.remove('visible')
    overlay.setAttribute('aria-hidden', 'true')
  }

  input.addEventListener('input', () => {
    activeIndex = 0
    render()
  })
  input.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      activeIndex = Math.min(visible.length - 1, activeIndex + 1)
      render()
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      activeIndex = Math.max(0, activeIndex - 1)
      render()
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const command = visible[activeIndex]
      if (command) void execute(command.id)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      close()
    }
  })
  overlay.querySelector('.command-palette-backdrop')?.addEventListener('click', close)

  return { open, close, isOpen: () => overlay.classList.contains('visible') }
}
