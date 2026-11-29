import './customApiConnections.css'
import type { WorkbenchApiConfigInput, WorkbenchModelOption, WorkbenchSettingsSnapshot, WorkbenchSettingsUpdate } from '@fluxagent/workbench'
import { t } from '@fluxagent/i18n'
import { createSettingsUpdate } from './desktopSettingsUpdate'
import { escapeSettings as escape, settingsIcon as glyph } from './settingsUi'
import { MANAGED_API_CONFIG_ID as MANAGED_ID } from './modelConnectionSelection'
import { presentDesktopError } from './conversationRendering'
import { createWorkbenchDialog } from './workbenchDialog'

const DEFAULT_LIMITS = { contextWindow: 200_000, maxTokens: 16_384 }
type ApiFormat = 'chat/completions' | 'responses' | 'messages'
interface ConnectionDraft {
  input: WorkbenchApiConfigInput
  hasApiKey: boolean
  format: ApiFormat
  models: WorkbenchModelOption[]
  discovery?: string
  discoveryError?: boolean
  error?: { message: string; field?: string }
  keyVisible: boolean
  advanced: boolean
  dirty: boolean
  source?: string
  metadataModel?: string
}
interface ConnectionOptions {
  bridge: FluxAgentDesktopBridge
  snapshot(): WorkbenchSettingsSnapshot
  save(update: WorkbenchSettingsUpdate): Promise<void>
  perform(operation: () => Promise<void>, message?: string): Promise<void>
  render(connectionChanged?: boolean): void
  focus(selector: string): void
}

export function createCustomApiConnections(options: ConnectionOptions) {
  const hasManagedConnection = options.bridge.edition === 'official'
  const drafts = new Map<string, ConnectionDraft>()
  let selectedId: string | undefined
  let newId: string | undefined
  const deletionDialog = createWorkbenchDialog(document.body)

  function selected(snapshot: WorkbenchSettingsSnapshot): string | undefined {
    if (selectedId && (drafts.has(selectedId) || snapshot.apiProfiles.some(profile => profile.id === selectedId))) return selectedId
    return selectedId = snapshot.activeApiConfigId ?? (hasManagedConnection ? MANAGED_ID : snapshot.apiProfiles[0]?.id)
  }
  function draftFor(snapshot: WorkbenchSettingsSnapshot, id: string | undefined): ConnectionDraft | undefined {
    if (!id || id === MANAGED_ID) return undefined
    const cached = drafts.get(id)
    const saved = snapshot.apiProfiles.find(profile => profile.id === id)
    if (cached && (cached.dirty || !saved || cached.source === JSON.stringify(saved))) return cached
    const profile = createSettingsUpdate(snapshot).apiProfiles.find(profile => profile.id === id)
    if (!profile) return undefined
    const endpoints = profile.modelCapabilities?.supportedEndpoints
    const format = profile.provider === 'anthropic' ? 'messages' : endpoints?.some(endpoint => endpoint.endsWith('responses')) ? 'responses' : 'chat/completions'
    const draft: ConnectionDraft = { input: structuredClone(profile), hasApiKey: Boolean(snapshot.apiProfiles.find(profile => profile.id === id)?.hasApiKey), format,
      models: snapshot.activeApiConfigId === id ? snapshot.models : [], keyVisible: false, advanced: cached?.advanced ?? false, dirty: false,
      source: JSON.stringify(saved), metadataModel: profile.modelMetadataSources?.length ? profile.model : undefined }
    drafts.set(id, draft)
    return draft
  }
  function currentDraft(): ConnectionDraft | undefined { return draftFor(options.snapshot(), selected(options.snapshot())) }
  function inputFor(draft: ConnectionDraft): WorkbenchApiConfigInput {
    return { ...draft.input, modelCapabilities: { ...draft.input.modelCapabilities, supportedEndpoints: [draft.format] } }
  }
  function makeUpdate(snapshot: WorkbenchSettingsSnapshot, draft: ConnectionDraft, activate: boolean): WorkbenchSettingsUpdate {
    const update = createSettingsUpdate(snapshot)
    const input = inputFor(draft)
    const index = update.apiProfiles.findIndex(profile => profile.id === input.id)
    if (index < 0) update.apiProfiles.push(input)
    else update.apiProfiles[index] = input
    if (activate) update.activeApiConfigId = input.id
    return update
  }
  function render(snapshot: WorkbenchSettingsSnapshot): string {
    const id = selected(snapshot)
    const draft = draftFor(snapshot, id)
    const profiles = snapshot.apiProfiles.filter(profile => profile.id !== MANAGED_ID)
    const connection = (profileId: string, name: string, subtitle: string) => `<button class="api-connection-item" type="button" data-api-select="${escape(profileId)}" aria-pressed="${id === profileId}"><span class="api-connection-mark">${glyph('model')}</span><span class="api-connection-copy"><strong>${escape(name)}</strong><small>${escape(subtitle)}</small></span>${snapshot.activeApiConfigId === profileId ? `<span class="api-connection-current" aria-label="${t('settings.current')}"></span>` : ''}</button>`
    const managedEntry = hasManagedConnection ? connection(MANAGED_ID, 'FluxAgent', t('apiConnections.managed')) + `<p class="api-connections-label">${t('apiConnections.custom')}</p>` : ''
    const customEntries = profiles.map(profile => connection(profile.id, profile.name, profile.model || t('apiConnections.noModel'))).join('')
    const unsavedEntry = newId && drafts.has(newId) ? connection(newId, drafts.get(newId)!.input.name || t('apiConnections.new'), t('apiConnections.unsaved')) : ''
    const isEmpty = !profiles.length && !unsavedEntry
    const emptyState = `<p class="api-connections-empty">${t('apiConnections.empty')}</p>`
    const addButtonClass = !draft && (isEmpty || snapshot.activeApiConfigId === MANAGED_ID) ? 'preferences-primary' : ''
    const heading = `<div class="setting-section-heading"><h3>${t('apiConnections.title')}</h3><button class="ui-button ${addButtonClass}" type="button" data-api-action="add">+ ${t('apiConnections.add')}</button></div>`
    const managedDetail = `<div class="api-connection-heading"><h3>FluxAgent</h3>${snapshot.activeApiConfigId === MANAGED_ID ? `<span class="setting-badge is-active">${t('settings.current')}</span>` : ''}</div><p class="api-connection-description">${t('apiConnections.managedDescription')}</p>${snapshot.activeApiConfigId !== MANAGED_ID ? `<button class="ui-button preferences-primary" type="button" data-api-use="${MANAGED_ID}">${t('apiConnections.use')}</button>` : ''}`
    const detail = draft ? renderEditor(draft, snapshot) : hasManagedConnection ? managedDetail : ''
    const content = !hasManagedConnection && isEmpty ? emptyState
      : `<div class="api-connections-layout"><nav class="api-connections-list" aria-label="${t('apiConnections.title')}">${managedEntry}${customEntries}${unsavedEntry}${isEmpty ? emptyState : ''}</nav><div class="api-connection-detail">${detail}</div></div>`
    return `<section class="api-connections" data-setting-row="apiConnections">${heading}${content}</section>`
  }
  function renderEditor(draft: ConnectionDraft, snapshot: WorkbenchSettingsSnapshot): string {
    const input = draft.input
    const existing = snapshot.apiProfiles.some(profile => profile.id === input.id)
    const validation = (name: string) => {
      const invalid = draft.error?.field === name
      const descriptions = [name === 'baseUrl' ? 'api-url-hint' : name === 'apiKey' ? 'api-key-hint' : '', invalid ? 'api-connection-error' : ''].filter(Boolean).join(' ')
      return `${invalid ? 'aria-invalid="true"' : ''} ${descriptions ? `aria-describedby="${descriptions}"` : ''}`
    }
    const field = (name: string, label: string, value: string, attributes = '') => `<label class="api-field" for="api-${name}"><span>${label}</span><input class="ui-input" id="api-${name}" data-api-field="${name}" value="${escape(value)}" ${attributes} ${validation(name)}></label>`
    return `<form data-form="api-connection" class="api-connection-editor" novalidate><div class="api-connection-heading"><h3>${existing ? escape(input.name) : t('apiConnections.new')}</h3><span class="api-draft-state" role="status" ${draft.dirty || !existing ? '' : 'hidden'}>${t('apiConnections.unsaved')}</span>${snapshot.activeApiConfigId === input.id ? `<span class="setting-badge is-active">${t('settings.current')}</span>` : ''}</div><p class="api-connection-error" id="api-connection-error" role="alert" tabindex="-1" ${draft.error ? '' : 'hidden'}>${escape(draft.error?.message || '')}</p>${field('name', t('apiConnections.name'), input.name, 'required maxlength="100" autocomplete="off"')}
      <fieldset class="api-format-options"><legend>${t('apiConnections.format')}</legend>${([['chat/completions', 'OpenAI Chat Completions'], ['responses', 'OpenAI Responses'], ['messages', 'Anthropic Messages']] as const).map(([format, label]) => `<label class="api-format-choice"><input type="radio" name="api-format" data-api-field="format" value="${format}" ${draft.format === format ? 'checked' : ''}><span>${label}</span></label>`).join('')}</fieldset>
      ${field('baseUrl', t('apiConnections.baseUrl'), input.baseUrl, 'type="url" required placeholder="https://api.example.com/v1" autocomplete="off" spellcheck="false"')}<p class="api-field-hint" id="api-url-hint">${t('apiConnections.urlHint')}</p>
      <label class="api-field" for="api-apiKey"><span>API Key</span><span class="api-key-field"><input class="ui-input" id="api-apiKey" data-api-field="apiKey" type="${draft.keyVisible ? 'text' : 'password'}" value="${escape(input.apiKey || '')}" placeholder="${t(draft.hasApiKey ? 'apiConnections.keySaved' : 'apiConnections.keyPlaceholder')}" ${draft.hasApiKey ? '' : 'required'} autocomplete="off" spellcheck="false" ${validation('apiKey')}><button class="ui-button" type="button" data-api-action="toggle-key" aria-label="${t(draft.keyVisible ? 'apiConnections.hideKey' : 'apiConnections.showKey')}" aria-pressed="${draft.keyVisible}">${t(draft.keyVisible ? 'apiConnections.hideKey' : 'apiConnections.showKey')}</button></span></label>
      <div class="api-model-label"><label for="api-model">Model ID</label><button class="ui-button" type="button" data-api-action="discover">${glyph('refresh')}${t('apiConnections.getModels')}</button></div><input class="ui-input" id="api-model" data-api-field="model" value="${escape(input.model)}" required maxlength="200" placeholder="${t('apiConnections.modelPlaceholder')}" autocomplete="off" spellcheck="false" ${validation('model')}>${draft.models.length ? `<select class="ui-select api-discovered-models" data-api-field="discoveredModel" aria-label="${t('apiConnections.discoveredModels', { count: draft.models.length })}"><option value="">${t('apiConnections.discoveredModels', { count: draft.models.length })}</option>${draft.models.map(model => `<option value="${escape(model.model || model.id)}">${escape(model.name)} · ${escape(model.model || model.id)}</option>`).join('')}</select>` : ''}${draft.discovery ? `<p class="api-discovery-status ${draft.discoveryError ? 'is-error' : ''}" role="status">${escape(draft.discovery)}</p>` : ''}
      <details class="api-advanced" data-api-advanced ${draft.advanced ? 'open' : ''}><summary>${t('apiConnections.advanced')}</summary><p class="api-field-hint">${t('apiConnections.capabilitiesHint')}</p><div class="api-capabilities">${(['tools', 'vision', 'reasoning'] as const).map(capability => `<label><input type="checkbox" data-api-capability="${capability}" ${input.modelCapabilities?.[capability] ? 'checked' : ''}>${t(`apiConnections.${capability}`)}</label>`).join('')}</div><div class="api-token-fields">${field('contextWindow', t('apiConnections.contextWindow'), String(input.contextWindow), 'type="number" required min="1024" max="10000000" step="1"')}${field('maxTokens', t('apiConnections.maxTokens'), String(input.maxTokens), 'type="number" required min="1" max="10000000" step="1"')}</div></details>
      <p class="api-field-hint api-key-hint" id="api-key-hint">${t('apiConnections.keyHint')}</p><div class="api-editor-actions">${existing ? `<button class="ui-button api-delete" type="button" data-api-action="delete">${t('common.delete')}</button>` : ''}<span></span><button class="ui-button" type="button" data-api-action="cancel">${t('common.cancel')}</button><button class="ui-button preferences-primary" type="submit">${t(existing && snapshot.activeApiConfigId === input.id ? 'common.save' : 'apiConnections.saveAndUse')}</button></div></form>`
  }
  function onInput(target: HTMLInputElement): boolean {
    const field = target.dataset.apiField
    if (!field || field === 'format' || field === 'discoveredModel') return false
    const draft = currentDraft()
    if (!draft) return false
    const input = draft.input
    if (field === 'contextWindow' || field === 'maxTokens') {
      input[field] = Number(target.value)
      if (field === 'maxTokens') input.maxOutputTokens = input.maxTokens
    } else if (field === 'name' || field === 'baseUrl' || field === 'apiKey' || field === 'model') input[field] = target.value
    if (field === 'baseUrl' || field === 'apiKey') {
      draft.models = []; draft.discovery = undefined
      const form = target.closest('form')
      form?.querySelector('.api-discovered-models')?.remove()
      form?.querySelector('.api-discovery-status')?.remove()
    }
    if (field === 'model') {
      if (draft.metadataModel && input.model !== draft.metadataModel) resetDiscoveredMetadata(draft)
      input.modelMetadataSources = undefined; input.reasoning = undefined
      const form = target.closest('form')
      for (const capability of ['tools', 'vision', 'reasoning'] as const) {
        const checkbox = form?.querySelector<HTMLInputElement>(`[data-api-capability="${capability}"]`)
        if (checkbox) checkbox.checked = Boolean(input.modelCapabilities?.[capability])
      }
      for (const field of ['contextWindow', 'maxTokens'] as const) {
        const control = form?.querySelector<HTMLInputElement>(`[data-api-field="${field}"]`)
        if (control) control.value = String(input[field])
      }
    }
    draft.dirty = true
    clearError(draft, target)
    const badge = target.closest('form')?.querySelector<HTMLElement>('.api-draft-state')
    if (badge) badge.hidden = false
    return true
  }
  function clearError(draft: ConnectionDraft, target: HTMLInputElement): void {
    if (!draft.error || (draft.error.field && draft.error.field !== target.dataset.apiField)) return
    draft.error = undefined
    const form = target.closest('form')
    const error = form?.querySelector<HTMLElement>('.api-connection-error')
    if (error) { error.hidden = true; error.textContent = '' }
    form?.querySelectorAll('[aria-invalid]').forEach(control => { control.removeAttribute('aria-invalid') })
  }
  function resetDiscoveredMetadata(draft: ConnectionDraft): void {
    Object.assign(draft.input, { modelCapabilities: { tools: true, vision: false, reasoning: false, supportedEndpoints: [draft.format] },
      modelMetadataSources: undefined, reasoning: undefined, ...DEFAULT_LIMITS, maxOutputTokens: DEFAULT_LIMITS.maxTokens })
    draft.metadataModel = undefined
  }
  function onChange(target: HTMLInputElement | HTMLSelectElement): boolean {
    if (!target.dataset.apiField && !target.dataset.apiCapability) return false
    const draft = currentDraft()
    if (!draft) return false
    const capability = target.dataset.apiCapability
    if (capability) {
      draft.input.modelCapabilities = { ...draft.input.modelCapabilities, [capability]: (target as HTMLInputElement).checked }
      draft.input.modelMetadataSources = undefined; draft.dirty = true
      const badge = target.closest('form')?.querySelector<HTMLElement>('.api-draft-state')
      if (badge) badge.hidden = false
      return true
    }
    if (target.dataset.apiField === 'format') {
      draft.format = target.value as ApiFormat
      draft.input.provider = draft.format === 'messages' ? 'anthropic' : 'custom'
      resetDiscoveredMetadata(draft)
      draft.models = []; draft.discovery = undefined; draft.dirty = true
      draft.error = undefined
      options.render(); options.focus(`[data-api-field="format"][value="${draft.format}"]`); return true
    }
    if (target.dataset.apiField === 'discoveredModel') {
      const model = draft.models.find(model => (model.model || model.id) === target.value)
      if (model) {
        Object.assign(draft.input, { model: model.model || model.id, contextWindow: model.contextWindow, maxTokens: model.maxTokens, maxOutputTokens: model.maxOutputTokens,
          modelCapabilities: { ...model.capabilities, supportedEndpoints: [draft.format] }, modelMetadataSources: model.metadataSources, reasoning: model.reasoning })
        draft.dirty = true
        draft.metadataModel = draft.input.model
        options.render()
      }
      return true
    }
    return Boolean(target.dataset.apiField)
  }
  function validate(draft: ConnectionDraft, requireModel: boolean): void {
    const input = draft.input
    const invalid = (field: string, message: string): never => {
      draft.error = { field, message }
      if (field === 'contextWindow' || field === 'maxTokens') draft.advanced = true
      throw new Error(message)
    }
    if (!input.name.trim()) invalid('name', t('apiConnections.nameRequired'))
    const url = (() => { try { return new URL(input.baseUrl.trim()) } catch { return invalid('baseUrl', t('apiConnections.urlInvalid')) } })()
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) invalid('baseUrl', t('apiConnections.urlInvalid'))
    if (!draft.hasApiKey && !input.apiKey?.trim()) invalid('apiKey', t('apiConnections.keyRequired'))
    if (requireModel && !input.model.trim()) invalid('model', t('apiConnections.modelRequired'))
    if (!Number.isSafeInteger(input.contextWindow) || input.contextWindow < 1024 || input.contextWindow > 10_000_000) invalid('contextWindow', t('apiConnections.tokensInvalid'))
    if (!Number.isSafeInteger(input.maxTokens) || input.maxTokens < 1 || input.maxTokens > input.contextWindow) invalid('maxTokens', t('apiConnections.tokensInvalid'))
  }
  async function performDraft(draft: ConnectionDraft, operation: () => Promise<void>, message: string): Promise<void> {
    await options.perform(async () => {
      draft.error = undefined
      try { await operation() }
      catch (error) { draft.error ??= { message: presentDesktopError(error) }; throw error }
    }, message)
    if (draft.error) options.focus(draft.error.field ? `#api-${draft.error.field}` : '#api-connection-error')
  }
  function onClick(button: HTMLButtonElement): boolean {
    if (button.dataset.apiSelect) {
      if (button.dataset.apiSelect !== selected(options.snapshot())) {
        selectedId = button.dataset.apiSelect
        options.render(true)
        options.focus(`[data-api-select="${CSS.escape(selectedId)}"]`)
      }
      return true
    }
    if (button.dataset.apiUse) {
      const id = button.dataset.apiUse
      void options.perform(async () => { const update = createSettingsUpdate(await options.bridge.getSettings(false)); update.activeApiConfigId = id; await options.save(update) })
      return true
    }
    const action = button.dataset.apiAction
    if (!action) return false
    const draft = currentDraft()
    if (action === 'add') {
      if (!newId) {
        newId = `custom-${crypto.randomUUID()}`
        drafts.set(newId, { input: { id: newId, name: '', provider: 'custom', baseUrl: '', apiKey: '', model: '', ...DEFAULT_LIMITS,
          modelCapabilities: { tools: true, vision: false, reasoning: false, supportedEndpoints: ['chat/completions'] } }, hasApiKey: false, format: 'chat/completions', models: [], keyVisible: false, advanced: false, dirty: false })
      }
      const changed = selected(options.snapshot()) !== newId
      selectedId = newId; options.render(changed); options.focus('#api-name'); return true
    }
    if (!draft) return true
    if (action === 'cancel') { drafts.delete(draft.input.id); if (newId === draft.input.id) newId = undefined; selectedId = undefined; options.render(selected(options.snapshot()) !== draft.input.id) }
    if (action === 'toggle-key') { draft.keyVisible = !draft.keyVisible; options.render(); options.focus('#api-apiKey') }
    if (action === 'delete') void (async () => {
      const name = options.snapshot().apiProfiles.find(profile => profile.id === draft.input.id)?.name || draft.input.name
      const confirmed = await deletionDialog.open({
        title: t('apiConnections.deleteConfirm', { name }),
        message: `${name}\n\n${t('apiConnections.deleteDescription')}`,
        confirmLabel: t('apiConnections.deleteAction'),
        danger: true,
      })
      if (confirmed !== true) return
      await performDraft(draft, async () => {
        const update = createSettingsUpdate(await options.bridge.getSettings(false))
        update.apiProfiles = update.apiProfiles.filter(profile => profile.id !== draft.input.id)
        if (update.activeApiConfigId === draft.input.id) {
          update.activeApiConfigId = hasManagedConnection ? MANAGED_ID : update.apiProfiles[0]?.id
        }
        await options.save(update)
        drafts.delete(draft.input.id); selectedId = undefined
      }, t('apiConnections.deleted'))
    })()
    if (action === 'discover') void performDraft(draft, async () => {
      validate(draft, false)
      const fresh = await options.bridge.getSettings(false)
      const preview = await options.bridge.previewSettingsModels(makeUpdate(fresh, draft, true))
      draft.models = preview.models
      draft.discoveryError = Boolean(preview.modelDiscovery.error)
      draft.discovery = preview.modelDiscovery.error || (preview.models.length ? t('apiConnections.modelsFound', { count: preview.models.length }) : t('apiConnections.noModelsFound'))
    }, t('apiConnections.discoveryFinished'))
    return true
  }
  function onSubmit(form: HTMLFormElement): boolean {
    if (form.dataset.form !== 'api-connection') return false
    const draft = currentDraft()
    if (!draft) return true
    draft.advanced = Boolean(form.querySelector<HTMLDetailsElement>('details')?.open)
    void performDraft(draft, async () => {
      validate(draft, true)
      const fresh = await options.bridge.getSettings(false)
      await options.save(makeUpdate(fresh, draft, true))
      selectedId = draft.input.id; drafts.delete(draft.input.id)
      if (newId === selectedId) newId = undefined
    }, t('apiConnections.saved'))
    return true
  }
  return { render, onInput, onChange, onClick, onSubmit,
    hideSecrets() {
      deletionDialog.dispose()
      drafts.forEach(draft => { draft.keyVisible = false })
      // Settings can close before a model snapshot has been loaded.
      if (selectedId && selectedId !== newId && !drafts.get(selectedId)?.dirty) selectedId = undefined
    },
    onToggle(target: HTMLDetailsElement) { if (target.hasAttribute('data-api-advanced')) { const draft = currentDraft(); if (draft) draft.advanced = target.open } },
    reset() { deletionDialog.dispose(); drafts.clear(); selectedId = undefined; newId = undefined },
  }
}
