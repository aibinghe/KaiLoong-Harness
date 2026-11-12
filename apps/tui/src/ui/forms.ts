import type { ConversationMeta } from '@fluxos/conversations/conversations/types'
import type { RuntimeTask } from '@fluxos/contracts/runtimeTaskTypes'
import type { FluxAgentProvider, ModelPreset } from '@fluxos/models/config'
import type { ModelChoices, TerminalHost } from '../host/terminalHost'
import { splitShellContext } from '../host/shellContext'
import { getLocale, t } from '../i18n'
import { truncateAnsi, wrapAnsi } from '../terminal/index'
import { editInput } from './editorInput'
import { emptyEditor, type EditorState } from './editorModel'
import type { InputKey } from './input'
import { theme } from './markdown'
import { pairedLine } from './chrome'

export interface NativeForm {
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
  /** A completed action reported in the transcript after the form closes. */
  onNotice?: (text: string) => void
  onSetup?: () => void
  onDetail?: (title: string, text: string) => void
  onRewind?: (turnId: string) => void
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

/** Discard terminal protocols before styling any server response or saved title. */
function plain(value: string): string {
  return truncateAnsi(value.replace(/[\r\n\t]+/g, ' '), 100_000).replace(/\x1b\[[0-9;:]*m/g, '')
}

function clip(rows: string[], width: number): string[] {
  return rows.map(row => truncateAnsi(row, Math.max(0, width), '…'))
}

/** The selected entry has priority over headings and hints, including a one-row viewport. */
function choiceRows(head: string[], choices: string[], selected: number, tail: string[], height: number): string[] {
  const limit = Math.max(0, Math.floor(height))
  if (!limit) return []
  if (!choices.length) return [...head, ...tail].slice(0, limit)
  const headCount = limit >= 3 ? Math.min(head.length, Math.max(1, limit - Math.min(choices.length, 4) - tail.length)) : 0
  const tailCount = Math.min(tail.length, Math.max(0, limit - headCount - 2))
  const budget = Math.max(1, limit - headCount - tailCount)
  const index = Math.max(0, Math.min(selected, choices.length - 1))
  const start = Math.max(0, Math.min(index - Math.floor(budget / 2), choices.length - budget))
  return [...head.slice(0, headCount), ...choices.slice(start, start + budget), ...tail.slice(0, tailCount)].slice(0, limit)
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
    this.width = Math.max(1, width - 2)
    const title = theme.heading(t('setup.title'))
    const hint = theme.muted(t('setup.hint'))
    const tail = this.message ? [theme.error(this.message)] : []
    if (this.step === 'provider') {
      const choices = PROVIDERS.map((provider, index) => {
        const row = `${index === this.providerIndex ? '❯' : ' '} ${index + 1}. ${provider.label}`
        return index === this.providerIndex ? theme.accent(row) : row
      })
      return clip(choiceRows([title, '', ...wrapAnsi(theme.muted(t('setup.intro')), Math.min(width, 72)), ''], choices, this.providerIndex, tail, height), width)
    }
    const provider = PROVIDERS[this.providerIndex]!
    const head = [title, `${t('setup.provider')}: ${provider.label}`]
    if (this.step === 'model') {
      const choices = [...this.models.map(model => plain(model.model)), t('setup.modelManual')].map((model, index) => {
        const row = `${index === this.modelIndex ? '❯' : ' '} ${model}`
        return index === this.modelIndex ? theme.accent(row) : row
      })
      return clip(choiceRows(head, choices, this.modelIndex, tail, height), width)
    }
    const details = this.step === 'baseUrl' ? [] : [theme.muted(plain(this.baseUrl))]
    if (this.step === 'discovering') details.push(theme.muted(t('setup.discovering')))
    if (this.step === 'saving') details.push(theme.muted(t('setup.saving')))
    const body = [...head, ...details, ...tail]
    // Validation failures remain visible even when the viewport cannot fit the intro.
    if (this.message && height < body.length) return clip([theme.error(this.message), ...head, ...details, hint].slice(0, Math.max(0, height)), width)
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
      } else if (this.step === 'manual') this.finish(value)
    } else this.editor = editInput(this.editor, key, this.width, false)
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

function relativeTime(at: number, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - at) / 60_000))
  const zh = getLocale() === 'zh-CN'
  if (minutes < 1) return zh ? '刚刚' : 'just now'
  if (minutes < 60) return zh ? `${minutes} 分钟前` : `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return zh ? `${hours} 小时前` : `${hours}h ago`
  const days = Math.round(hours / 24)
  if (days === 1) return zh ? '昨天' : 'yesterday'
  if (days < 7) return zh ? `${days} 天前` : `${days}d ago`
  const date = new Date(at)
  return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

type ResumeMode = { kind: 'browse' } | { kind: 'search' } | { kind: 'rename'; item: ConversationMeta } | { kind: 'delete'; item: ConversationMeta }

export class ResumeForm implements NativeForm {
  editor: EditorState | null = null
  readonly masked = false
  private items: ConversationMeta[] | null = null
  private query = ''
  private selected = 0
  private mode: ResumeMode = { kind: 'browse' }
  private message: string | null = null
  private pending = false
  private width = 80
  private generation = 0
  private disposed = false

  constructor(private readonly host: TerminalHost, private readonly callbacks: FormCallbacks) { this.load() }

  get footerHint(): string { return t(this.mode.kind === 'delete' ? 'resume.deleteKeys' : this.mode.kind === 'browse' ? 'resume.hint' : 'input.answerKeys') }
  get editorLabel(): string { return this.mode.kind === 'rename' ? t('resume.rename') : this.mode.kind === 'search' ? t('resume.search') : '' }

  rows(width: number, height: number): string[] {
    this.width = Math.max(1, width - 2)
    const items = this.filtered()
    const choices = items.map((item, index) => {
      const title = plain(item.title || t('resume.untitled'))
      const titleWidth = Math.max(1, width - 22)
      const label = `${index === this.selected ? '❯' : ' '} ${truncateAnsi(title, titleWidth, '…')}`
      const meta = `${relativeTime(item.updatedAt)} · ${t('resume.turns', { count: item.turnCount })}${item.id === this.host.conversationId ? ' · ●' : ''}`
      return pairedLine(index === this.selected ? theme.accent(label) : label, theme.muted(meta), width)
    })
    const head = [theme.heading(t('resume.title')), '']
    if (this.query && this.mode.kind !== 'search') head.push(theme.muted(`${t('resume.search')}${plain(this.query)}`))
    const tail = this.message ? [theme.error(this.message)] : []
    if (this.mode.kind === 'delete') {
      // Confirmation outranks the list and remains visible at any positive height.
      const confirmation = theme.warning(t('resume.deleteConfirm', { title: plain(this.mode.item.title || t('resume.untitled')) }))
      return clip([confirmation, ...choiceRows([], choices, this.selected, tail, Math.max(0, height - 1))].slice(0, Math.max(0, height)), width)
    }
    if (!choices.length) {
      const status = this.items === null ? '…' : t('resume.empty')
      return clip([...head, ...(this.message ? tail : [theme.muted(status), ...tail])].slice(0, Math.max(0, height)), width)
    }
    return clip(choiceRows(head, choices, this.selected, tail, height), width)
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
      } else { this.mode = { kind: 'browse' }; this.changed() }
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

  private filtered(): ConversationMeta[] {
    const needle = this.query.trim().toLocaleLowerCase()
    const items = (this.items ?? []).filter(item => !needle || plain(item.title || '').toLocaleLowerCase().includes(needle))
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
  | { kind: 'connection'; id: string; name: string; model: string }
  | { kind: 'setup' }

export class ModelForm implements NativeForm {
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
    this.width = Math.max(1, width - 2)
    const head = [theme.heading(t('model.title')), '']
    const tail = this.message ? [theme.error(this.message)] : []
    if (!this.choices) return clip([...head, theme.muted(t('model.loading'))].slice(0, Math.max(0, height)), width)
    const entries = this.entries()
    if (!entries.length) return clip([...head, theme.muted(t('model.empty')), ...tail].slice(0, Math.max(0, height)), width)
    const current = this.host.config.model
    const rows = entries.map((entry, index) => {
      const marker = index === this.selected ? '❯' : ' '
      const label = entry.kind === 'model' ? plain(entry.preset.model)
        : entry.kind === 'connection' ? t('model.connection', { name: plain(entry.name), model: plain(entry.model) })
          : t('model.newConnection')
      const meta = entry.kind === 'model' && entry.preset.model === current ? theme.muted(t('model.current')) : ''
      const text = `${marker} ${truncateAnsi(label, Math.max(1, width - 12), '…')}`
      return pairedLine(index === this.selected ? theme.accent(text) : text, meta, width)
    })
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
      ...choices.models.filter(preset => matches(preset.model)).map(preset => ({ kind: 'model', preset }) as const),
      ...choices.connections.filter(item => !item.active && (matches(item.name) || matches(item.model)))
        .map(item => ({ kind: 'connection', id: item.id, name: item.name, model: item.model }) as const),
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
        this.host.switchConnection(entry.id)
        this.callbacks.onNotice?.(t('model.connectionChanged', { name: plain(entry.name), model: plain(entry.model) }))
      }
      this.callbacks.onClose()
    } catch (caught) {
      this.message = plain(caught instanceof Error ? caught.message : String(caught))
    }
  }
}

const ACTIVE_TASK = new Set<RuntimeTask['status']>(['starting', 'running', 'stopping'])

export class BashesForm implements NativeForm {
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
    const head = [theme.heading(t('bashes.title')), '']
    const tail = this.message ? [theme.error(this.message)] : []
    if (!this.tasks.length) return clip([...head, theme.muted(t('bashes.empty'))].slice(0, Math.max(0, height)), width)
    const now = Date.now()
    const choices = this.tasks.map((task, index) => {
      const active = ACTIVE_TASK.has(task.status)
      const elapsed = Math.max(0, Math.round(((task.endedAt ?? now) - task.startedAt) / 1000))
      const label = `${index === this.selected ? '❯' : ' '} ${active ? '●' : '○'} ${truncateAnsi(plain(task.command ?? task.id), Math.max(1, width - 24), '…')}`
      const meta = `${t(active ? 'bashes.running' : 'bashes.finished')}${task.exitCode !== undefined && task.exitCode !== null ? ` ${task.exitCode}` : ''} · ${elapsed}s`
      return pairedLine(index === this.selected ? theme.accent(label) : label, theme.muted(meta), width)
    })
    return clip(choiceRows(head, choices, this.selected, tail, height), width)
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


/** User messages, newest first; choosing one rewinds the conversation to just before it. */
export class RewindForm implements NativeForm {
  editor: EditorState | null = null
  readonly masked = false
  readonly editorLabel = ''
  private readonly messages: Array<{ id: string; text: string }>
  private selected = 0
  private disposed = false

  constructor(host: TerminalHost, private readonly callbacks: FormCallbacks) {
    this.messages = host.turns()
      .filter(turn => turn.role === 'user' && !turn.metadata?.internal)
      .map(turn => ({ id: turn.id, text: plain(splitShellContext(turn.content).text) }))
      .reverse()
  }

  get footerHint(): string { return t('rewind.hint') }

  rows(width: number, height: number): string[] {
    const head = [theme.heading(t('rewind.title')), theme.warning(t('rewind.note')), '']
    if (!this.messages.length) return clip([head[0]!, '', theme.muted(t('rewind.empty'))].slice(0, Math.max(0, height)), width)
    const choices = this.messages.map((message, index) => {
      const label = `${index === this.selected ? '\u276f' : ' '} ${truncateAnsi(message.text || '\u2026', Math.max(1, width - 14), '\u2026')}`
      const meta = index === 0 ? t('rewind.latest') : t('rewind.ago', { count: index })
      return pairedLine(index === this.selected ? theme.accent(label) : label, theme.muted(meta), width)
    })
    return clip(choiceRows(head, choices, this.selected, [], height), width)
  }

  handle(key: InputKey): void {
    if (this.disposed || key.paste) return
    if (key.name === 'escape') { this.callbacks.onClose(); return }
    if (key.name === 'up' || key.name === 'wheelup') this.selected = Math.max(0, this.selected - 1)
    else if (key.name === 'down' || key.name === 'wheeldown') this.selected = Math.min(Math.max(0, this.messages.length - 1), this.selected + 1)
    else if (key.name === 'enter') {
      const message = this.messages[this.selected]
      this.callbacks.onClose()
      if (message) this.callbacks.onRewind?.(message.id)
      return
    }
    this.callbacks.onChange()
  }

  dispose(): void { this.disposed = true }
}
