import './customApiConnections.css'
import type { WorkbenchApiConfigInput, WorkbenchModelOption, WorkbenchSettingsSnapshot, WorkbenchSettingsUpdate } from '@fluxagent/workbench'
import { t } from '@fluxagent/i18n'
import { createSettingsUpdate } from './desktopSettingsUpdate'
import { escapeSettings as escape, settingsIcon as glyph } from './settingsUi'
import { MANAGED_API_CONFIG_ID as MANAGED_ID } from './modelConnectionSelection'
import { modelProviderMark } from './modelPresentation'
import { presentDesktopError } from './conversationRendering'
import { createWorkbenchDialog } from './workbenchDialog'

const DEFAULT_LIMITS = { contextWindow: 200_000, maxTokens: 65_536 }
type ApiFormat = 'chat/completions' | 'responses' | 'messages'
export const CUSTOM_SUBAGENT_MODEL_OPTION = '__custom__'
export const SUBAGENT_ROUTING_SLOTS = [
  ['fast', 'apiConnections.subagentSlot.fast'],
  ['balanced', 'apiConnections.subagentSlot.balanced'],
  ['deep', 'apiConnections.subagentSlot.deep'],
  ['worker', 'apiConnections.subagentSlot.worker'],
] as const

export function renderSubAgentSlotOptions(
  models: readonly WorkbenchModelOption[],
  savedValue: string | undefined,
  options?: { includeCustomOption?: boolean; customSelected?: boolean },
): string {
  const raw = (savedValue || '').trim()
  const current = raw && raw.toLowerCase() !== 'inherit' ? raw : ''
  const customSelected = Boolean(options?.includeCustomOption && options.customSelected)
  const inDiscovered = Boolean(current) && models.some(item => (item.model || item.id) === current)
  const inheritOption = `<option value=""${!current && !customSelected ? ' selected' : ''}>${escape(t('apiConnections.subagentInherit'))}</option>`
  const preservedOption = current && !inDiscovered
    ? `<option value="${escape(current)}"${!customSelected ? ' selected' : ''}>${escape(current)} (${escape(t('apiConnections.subagentSavedCustom'))})</option>`
    : ''
  const discoveredOptions = models.map(item => {
    const id = item.model || item.id
    const label = item.name && item.name !== id
      ? `${item.name} · ${id} (${compactTokens(item.contextWindow)})`
      : `${id} (${compactTokens(item.contextWindow)})`
    return `<option value="${escape(id)}"${!customSelected && current === id ? ' selected' : ''}>${escape(label)}</option>`
  }).join('')
  const customOption = options?.includeCustomOption
    ? `<option value="${CUSTOM_SUBAGENT_MODEL_OPTION}"${customSelected ? ' selected' : ''}>${escape(t('apiConnections.subagentCustomOption'))}</option>`
    : ''
  return `${inheritOption}${preservedOption}${discoveredOptions}${customOption}`
}

function renderSubAgentSlotRows(options: {
  models: readonly WorkbenchModelOption[]
  subAgentModels: Record<string, string> | undefined
  idPrefix: string
  slotAttr: string
  customAttr: string
  customSlots?: ReadonlySet<string>
}): string {
  const { models, subAgentModels, idPrefix, slotAttr, customAttr, customSlots } = options
  return SUBAGENT_ROUTING_SLOTS.map(([slot, labelKey]) => {
    const raw = (subAgentModels?.[slot] || '').trim()
    const current = raw && raw.toLowerCase() !== 'inherit' ? raw : ''
    const inDiscovered = Boolean(current) && models.some(item => (item.model || item.id) === current)
    const customOpen = Boolean(customSlots?.has(slot))
    const showCustomInput = models.length === 0 || customOpen || (Boolean(current) && !inDiscovered)
    const selectHtml = `<select class="ui-select api-subagent-select" id="${idPrefix}-${slot}" ${slotAttr}="${slot}">${renderSubAgentSlotOptions(models, current, { includeCustomOption: models.length > 0, customSelected: customOpen && !current })}</select>`
    const customInputHtml = showCustomInput
      ? `<input class="ui-input api-mono-input api-subagent-custom-input" ${customAttr}="${slot}" value="${escape(current)}" placeholder="${escape(t('apiConnections.subagentCustomPlaceholder'))}" aria-label="${escape(`${t(labelKey)} · ${t('apiConnections.subagentCustomLabel')}`)}" maxlength="200" autocomplete="off" spellcheck="false" style="height:32px;padding:5px 10px;font-size:11.5px;background:var(--settings-panel)">`
      : ''
    return `<label class="api-subagent-slot" for="${idPrefix}-${slot}"><span class="api-subagent-slot-copy"><span title="${escape(t(labelKey))}">${t(labelKey)}</span><code>${slot}</code></span><span class="api-subagent-slot-controls" style="display:grid;gap:6px;min-width:0">${selectHtml}${customInputHtml}</span></label>`
  }).join('')
}

function renderSubAgentRoutingBlock(options: {
  models: readonly WorkbenchModelOption[]
  subAgentModels: Record<string, string> | undefined
  idPrefix: string
  slotAttr: string
  customAttr: string
  blockAttr: string
  customSlots?: ReadonlySet<string>
  extraStyle?: string
}): string {
  return `<div class="api-subagent-routing" ${options.blockAttr}${options.extraStyle ? ` style="${options.extraStyle}"` : ''}><div class="api-subagent-routing-head"><strong>${t('apiConnections.subagentRoutingTitle')}</strong><code>fast · balanced · deep · worker</code></div><p class="api-field-hint">${t('apiConnections.subagentRoutingHint')}</p><div class="api-subagent-slots" data-api-subagent-slots>${renderSubAgentSlotRows(options)}</div></div>`
}

export function applySubAgentSlotSelection(
  current: Record<string, string> | undefined,
  slot: string,
  selectedValue: string,
): Record<string, string> {
  const next: Record<string, string> = { ...(current ?? {}) }
  const trimmed = selectedValue.trim()
  if (!trimmed || trimmed.toLowerCase() === 'inherit') {
    delete next[slot]
  } else {
    next[slot] = trimmed
  }
  return next
}

function compactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '—'
  return tokens >= 1_000_000 ? `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M`
    : tokens >= 1_000 ? `${Math.round(tokens / 1_000)}K` : String(tokens)
}

function resolvedEndpointUrl(baseUrl: string, format: ApiFormat): string {
  const clean = (baseUrl.trim() || 'https://api.example.com/v1').replace(/\/+$/, '')
  return `${clean}/${format}`
}

function providerForConnection(format: ApiFormat, baseUrl: string): WorkbenchApiConfigInput['provider'] {
  if (format === 'messages') return 'anthropic'
  let host = ''
  try {
    host = new URL(baseUrl.trim()).hostname.toLowerCase()
  } catch {
    return 'custom'
  }
  if (host === 'api.deepseek.com' || host.endsWith('.deepseek.com')) return 'deepseek'
  if (host === 'api.openai.com' || host.endsWith('.openai.com')) return 'openai'
  if (host === 'openrouter.ai' || host.endsWith('.openrouter.ai')) return 'openrouter'
  if (host === 'api.moonshot.cn' || host === 'api.moonshot.ai' || host === 'api.kimi.com' || host.endsWith('.moonshot.cn') || host.endsWith('.moonshot.ai') || host.endsWith('.kimi.com')) return 'kimi'
  if (host === 'open.bigmodel.cn' || host === 'api.z.ai' || host.endsWith('.bigmodel.cn') || host.endsWith('.z.ai')) return 'glm'
  return 'custom'
}
interface ConnectionDraft {
  input: WorkbenchApiConfigInput
  hasApiKey: boolean
  format: ApiFormat
  models: WorkbenchModelOption[]
  customSubagentSlots?: Set<string>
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
  const managedCustomSlots = new Set<string>()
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
    return {
      ...draft.input,
      provider: providerForConnection(draft.format, draft.input.baseUrl),
      modelCapabilities: { ...draft.input.modelCapabilities, supportedEndpoints: [draft.format] },
    }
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
  function renderManagedDetail(snapshot: WorkbenchSettingsSnapshot): string {
    const managedProfile = snapshot.apiProfiles.find(item => item.id === MANAGED_ID)
    const activeModel = managedProfile?.model || ''
    const sourceLabel = snapshot.modelDiscovery.source === 'network'
      ? t('apiConnections.sourceNetwork')
      : snapshot.modelDiscovery.source === 'cache'
        ? t('apiConnections.sourceCache')
        : t('apiConnections.sourceFallback')
    const catalog = snapshot.models.length
      ? `<div class="api-managed-catalog"><div class="api-managed-catalog-head"><span>${t('apiConnections.catalogTitle')}</span><code>${t('apiConnections.catalogCount', { count: snapshot.models.length })}</code></div><div class="api-managed-models">${snapshot.models.map(item => {
        const id = item.model || item.id
        const isCurrent = snapshot.activeApiConfigId === MANAGED_ID && id === activeModel
        const caps = [
          item.capabilities?.tools ? 'TOOLS' : '',
          item.capabilities?.vision ? 'VISION' : '',
          item.capabilities?.reasoning || item.reasoningCapabilities ? 'REASONING' : '',
        ].filter(Boolean).map(tag => `<span class="api-cap-pill">${tag}</span>`).join('')
        return `<div class="api-managed-model-row${isCurrent ? ' is-current' : ''}"><span class="api-model-brand">${modelProviderMark(item.provider, id)}</span><div class="api-managed-model-copy"><div class="api-managed-model-title"><strong>${escape(item.name)}</strong><code>${escape(id)}</code>${isCurrent ? `<span class="api-cap-pill is-primary">${t('settings.current')}</span>` : ''}</div>${item.description ? `<p>${escape(item.description)}</p>` : ''}</div><div class="api-managed-model-specs"><code>${t('apiConnections.contextShort', { size: compactTokens(item.contextWindow) })}</code><code>${t('apiConnections.outputShort', { size: compactTokens(item.maxTokens) })}</code>${caps}</div></div>`
      }).join('')}</div></div>`
      : ''
    const managedRouting = managedProfile
      ? renderSubAgentRoutingBlock({
        models: snapshot.models,
        subAgentModels: managedProfile.subAgentModels,
        idPrefix: 'api-managed-subagent',
        slotAttr: 'data-api-managed-subagent-slot',
        customAttr: 'data-api-managed-subagent-custom',
        blockAttr: 'data-api-managed-subagent-routing',
        customSlots: managedCustomSlots,
        extraStyle: 'margin-top:14px',
      })
      : ''
    return `<div class="api-connection-heading"><h3>KaiLoong Harness</h3>${snapshot.activeApiConfigId === MANAGED_ID ? `<span class="setting-badge is-active">${t('settings.current')}</span>` : ''}<span class="api-discovery-pill${snapshot.modelDiscovery.stale ? ' is-stale' : ''}"><i></i>${escape(sourceLabel)}</span></div><p class="api-connection-description">${t('apiConnections.managedDescription')}</p>${snapshot.activeApiConfigId !== MANAGED_ID ? `<div class="api-managed-activate"><button class="ui-button preferences-primary" type="button" data-api-use="${MANAGED_ID}">${t('apiConnections.use')}</button></div>` : ''}${catalog}${managedRouting}`
  }
  function render(snapshot: WorkbenchSettingsSnapshot): string {
    const id = selected(snapshot)
    const draft = draftFor(snapshot, id)
    const profiles = snapshot.apiProfiles.filter(profile => profile.id !== MANAGED_ID)
    const connection = (profileId: string, name: string, subtitle: string, markHtml: string, unsaved = false) => `<button class="api-connection-item" type="button" data-api-select="${escape(profileId)}" aria-pressed="${id === profileId}"><span class="api-connection-mark">${markHtml}</span><span class="api-connection-copy"><strong>${escape(name)}</strong><small>${escape(subtitle)}</small></span>${snapshot.activeApiConfigId === profileId ? `<span class="api-connection-current" aria-label="${t('settings.current')}"></span>` : unsaved ? '<span class="api-connection-dirty-dot" aria-hidden="true"></span>' : ''}</button>`
    const managedEntry = hasManagedConnection ? connection(MANAGED_ID, 'KaiLoong Harness', t('apiConnections.managed'), glyph('model')) + `<p class="api-connections-label">${t('apiConnections.custom')}</p>` : ''
    const customEntries = profiles.map(profile => {
      const pendingDraft = drafts.get(profile.id)
      return connection(profile.id, profile.name, profile.model || t('apiConnections.noModel'), modelProviderMark(profile.provider, profile.model), Boolean(pendingDraft?.dirty))
    }).join('')
    const unsavedDraft = newId ? drafts.get(newId) : undefined
    const unsavedEntry = newId && unsavedDraft ? connection(newId, unsavedDraft.input.name || t('apiConnections.new'), t('apiConnections.unsaved'), modelProviderMark(unsavedDraft.input.provider, unsavedDraft.input.model), true) : ''
    const isEmpty = !profiles.length && !unsavedEntry
    const emptyState = `<p class="api-connections-empty">${t('apiConnections.empty')}</p>`
    const addButtonClass = !draft && (isEmpty || snapshot.activeApiConfigId === MANAGED_ID) ? 'preferences-primary' : ''
    const heading = `<div class="setting-section-heading"><h3>${t('apiConnections.title')}</h3><button class="ui-button ${addButtonClass}" type="button" data-api-action="add">+ ${t('apiConnections.add')}</button></div>`
    const detail = draft ? renderEditor(draft, snapshot) : hasManagedConnection ? renderManagedDetail(snapshot) : ''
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
    const field = (name: string, label: string, value: string, attributes = '', extraClass = '') => `<label class="api-field" for="api-${name}"><span>${label}</span><input class="ui-input ${extraClass}" id="api-${name}" data-api-field="${name}" value="${escape(value)}" ${attributes} ${validation(name)}></label>`
    const formats: ReadonlyArray<[ApiFormat, string, string]> = [
      ['chat/completions', 'OpenAI Chat Completions', '/chat/completions'],
      ['responses', 'OpenAI Responses', '/responses'],
      ['messages', 'Anthropic Messages', '/messages'],
    ]
    const keyPill = existing ? `<span class="api-key-state-pill${draft.hasApiKey ? ' is-ready' : ''}">${t(draft.hasApiKey ? 'apiConnections.keyConfigured' : 'apiConnections.keyMissing')}</span>` : ''
    return `<form data-form="api-connection" class="api-connection-editor" novalidate><div class="api-connection-heading"><h3>${existing ? escape(input.name) : t('apiConnections.new')}</h3>${keyPill}<span class="api-draft-state" role="status" ${draft.dirty || !existing ? '' : 'hidden'}>${t('apiConnections.unsaved')}</span>${snapshot.activeApiConfigId === input.id ? `<span class="setting-badge is-active">${t('settings.current')}</span>` : ''}</div><p class="api-connection-error" id="api-connection-error" role="alert" tabindex="-1" ${draft.error ? '' : 'hidden'}>${escape(draft.error?.message || '')}</p>${field('name', t('apiConnections.name'), input.name, 'required maxlength="100" autocomplete="off"')}
      <fieldset class="api-format-options"><legend>${t('apiConnections.format')}</legend>${formats.map(([format, label, route]) => `<label class="api-format-choice"><input type="radio" name="api-format" data-api-field="format" value="${format}" ${draft.format === format ? 'checked' : ''}><span class="api-format-copy"><strong>${label}</strong><code>POST ${route}</code></span></label>`).join('')}</fieldset>
      ${field('baseUrl', t('apiConnections.baseUrl'), input.baseUrl, 'type="url" required placeholder="https://api.example.com/v1" autocomplete="off" spellcheck="false"', 'api-mono-input')}<div class="api-endpoint-preview"><span>${t('apiConnections.endpointResolved')}</span><code data-api-resolved-url>POST ${escape(resolvedEndpointUrl(input.baseUrl, draft.format))}</code></div><p class="api-field-hint" id="api-url-hint">${t('apiConnections.urlHint')}</p>
      <label class="api-field" for="api-apiKey"><span>API Key</span><span class="api-key-field"><input class="ui-input api-mono-input" id="api-apiKey" data-api-field="apiKey" type="${draft.keyVisible ? 'text' : 'password'}" value="${escape(input.apiKey || '')}" placeholder="${t(draft.hasApiKey ? 'apiConnections.keySaved' : 'apiConnections.keyPlaceholder')}" ${draft.hasApiKey ? '' : 'required'} autocomplete="off" spellcheck="false" ${validation('apiKey')}><button class="ui-button" type="button" data-api-action="toggle-key" aria-label="${t(draft.keyVisible ? 'apiConnections.hideKey' : 'apiConnections.showKey')}" aria-pressed="${draft.keyVisible}">${t(draft.keyVisible ? 'apiConnections.hideKey' : 'apiConnections.showKey')}</button></span></label>
      <div class="api-model-label"><label for="api-model">Model ID</label><button class="ui-button" type="button" data-api-action="discover">${glyph('refresh')}${t('apiConnections.getModels')}</button></div><input class="ui-input api-mono-input" id="api-model" data-api-field="model" value="${escape(input.model)}" required maxlength="200" placeholder="${t('apiConnections.modelPlaceholder')}" autocomplete="off" spellcheck="false" ${validation('model')}>${draft.models.length ? `<select class="ui-select api-discovered-models" data-api-field="discoveredModel" aria-label="${t('apiConnections.discoveredModels', { count: draft.models.length })}"><option value="">${t('apiConnections.discoveredModels', { count: draft.models.length })}</option>${draft.models.map(model => `<option value="${escape(model.model || model.id)}">${escape(model.name)} · ${escape(model.model || model.id)} (${compactTokens(model.contextWindow)})</option>`).join('')}</select>` : ''}${draft.discovery ? `<p class="api-discovery-status ${draft.discoveryError ? 'is-error' : ''}" role="status">${escape(draft.discovery)}</p>` : ''}
      <details class="api-advanced" data-api-advanced ${draft.advanced ? 'open' : ''}><summary>${t('apiConnections.advanced')}</summary><p class="api-field-hint">${t('apiConnections.capabilitiesHint')}</p><div class="api-capabilities">${(['tools', 'vision', 'reasoning'] as const).map(capability => `<label class="api-capability-chip"><input type="checkbox" data-api-capability="${capability}" ${input.modelCapabilities?.[capability] ? 'checked' : ''}><span>${t(`apiConnections.${capability}`)}</span></label>`).join('')}</div><div class="api-token-fields">${field('contextWindow', t('apiConnections.contextWindow'), String(input.contextWindow), 'type="number" required min="1024" max="10000000" step="1"', 'api-mono-input')}${field('maxTokens', t('apiConnections.maxTokens'), String(input.maxTokens), 'type="number" required min="1" max="10000000" step="1"', 'api-mono-input')}</div>${renderSubAgentRoutingBlock({ models: draft.models, subAgentModels: input.subAgentModels, idPrefix: 'api-subagent', slotAttr: 'data-api-subagent-slot', customAttr: 'data-api-subagent-custom', blockAttr: 'data-api-subagent-routing', customSlots: draft.customSubagentSlots })}</details>
      <p class="api-field-hint api-key-hint" id="api-key-hint">${t('apiConnections.keyHint')}</p><div class="api-editor-actions">${existing ? `<button class="ui-button api-delete" type="button" data-api-action="delete">${t('common.delete')}</button>` : ''}<span></span><button class="ui-button" type="button" data-api-action="cancel">${t('common.cancel')}</button><button class="ui-button preferences-primary" type="submit">${t(existing && snapshot.activeApiConfigId === input.id ? 'common.save' : 'apiConnections.saveAndUse')}</button></div></form>`
  }
  function onInput(target: HTMLInputElement): boolean {
    if (target.dataset.apiManagedSubagentCustom) return true
    const customSlot = target.dataset.apiSubagentCustom
    if (customSlot) {
      const draft = currentDraft()
      if (!draft) return false
      draft.customSubagentSlots ??= new Set()
      draft.customSubagentSlots.add(customSlot)
      draft.input.subAgentModels = applySubAgentSlotSelection(draft.input.subAgentModels, customSlot, target.value)
      draft.dirty = true
      const form = target.closest('form')
      const select = form?.querySelector<HTMLSelectElement>(`select[data-api-subagent-slot="${customSlot}"]`)
      if (select) {
        select.innerHTML = renderSubAgentSlotOptions(draft.models, draft.input.subAgentModels?.[customSlot], {
          includeCustomOption: draft.models.length > 0,
          customSelected: !draft.input.subAgentModels?.[customSlot],
        })
      }
      const badge = form?.querySelector<HTMLElement>('.api-draft-state')
      if (badge) badge.hidden = false
      return true
    }
    const field = target.dataset.apiField
    if (!field || field === 'format' || field === 'discoveredModel') return false
    const draft = currentDraft()
    if (!draft) return false
    const input = draft.input
    if (field === 'contextWindow' || field === 'maxTokens') {
      input[field] = Number(target.value)
      if (field === 'maxTokens') input.maxOutputTokens = input.maxTokens
    } else if (field === 'name' || field === 'baseUrl' || field === 'apiKey' || field === 'model') input[field] = target.value
    if (field === 'baseUrl') input.provider = providerForConnection(draft.format, input.baseUrl)
    if (field === 'baseUrl' || field === 'apiKey') {
      draft.models = []; draft.discovery = undefined
      const form = target.closest('form')
      form?.querySelector('.api-discovered-models')?.remove()
      form?.querySelector('.api-discovery-status')?.remove()
      const slotsHost = form?.querySelector<HTMLElement>('[data-api-subagent-slots]')
      if (slotsHost) {
        slotsHost.innerHTML = renderSubAgentSlotRows({
          models: draft.models,
          subAgentModels: input.subAgentModels,
          idPrefix: 'api-subagent',
          slotAttr: 'data-api-subagent-slot',
          customAttr: 'data-api-subagent-custom',
          customSlots: draft.customSubagentSlots,
        })
      }
      if (field === 'baseUrl') {
        const preview = form?.querySelector<HTMLElement>('[data-api-resolved-url]')
        if (preview) preview.textContent = `POST ${resolvedEndpointUrl(input.baseUrl, draft.format)}`
      }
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
    Object.assign(draft.input, { modelCapabilities: { tools: true, vision: true, reasoning: false, supportedEndpoints: [draft.format] },
      modelMetadataSources: undefined, reasoning: undefined, ...DEFAULT_LIMITS, maxOutputTokens: undefined })
    draft.metadataModel = undefined
  }
  function onChange(target: HTMLInputElement | HTMLSelectElement): boolean {
    const managedSlot = target.dataset.apiManagedSubagentSlot
    const managedCustomSlot = target.dataset.apiManagedSubagentCustom
    if (managedSlot || managedCustomSlot) {
      const slot = (managedSlot || managedCustomSlot)!
      if (managedSlot && target.value === CUSTOM_SUBAGENT_MODEL_OPTION) {
        managedCustomSlots.add(slot)
        options.render()
        options.focus(`[data-api-managed-subagent-custom="${slot}"]`)
        return true
      }
      if (managedSlot) managedCustomSlots.delete(slot)
      else if (!target.value.trim()) managedCustomSlots.delete(slot)
      const nextValue = target.value
      void options.perform(async () => {
        const fresh = await options.bridge.getSettings(false)
        const update = createSettingsUpdate(fresh)
        const profile = update.apiProfiles.find(item => item.id === MANAGED_ID)
        if (!profile) return
        profile.subAgentModels = applySubAgentSlotSelection(profile.subAgentModels, slot, nextValue)
        await options.save(update)
      }, t('settings.saved'))
      return true
    }
    if (target.dataset.apiSubagentCustom) return true
    if (!target.dataset.apiField && !target.dataset.apiCapability && !target.dataset.apiSubagentSlot) return false
    const draft = currentDraft()
    if (!draft) return false
    const subagentSlot = target.dataset.apiSubagentSlot
    if (subagentSlot) {
      draft.customSubagentSlots ??= new Set()
      if (target.value === CUSTOM_SUBAGENT_MODEL_OPTION) {
        draft.customSubagentSlots.add(subagentSlot)
        options.render()
        options.focus(`[data-api-subagent-custom="${subagentSlot}"]`)
        return true
      }
      draft.customSubagentSlots.delete(subagentSlot)
      draft.input.subAgentModels = applySubAgentSlotSelection(draft.input.subAgentModels, subagentSlot, target.value)
      draft.dirty = true
      const form = target.closest('form')
      const slotsHost = form?.querySelector<HTMLElement>('[data-api-subagent-slots]')
      if (slotsHost) {
        slotsHost.innerHTML = renderSubAgentSlotRows({
          models: draft.models,
          subAgentModels: draft.input.subAgentModels,
          idPrefix: 'api-subagent',
          slotAttr: 'data-api-subagent-slot',
          customAttr: 'data-api-subagent-custom',
          customSlots: draft.customSubagentSlots,
        })
      }
      const badge = form?.querySelector<HTMLElement>('.api-draft-state')
      if (badge) badge.hidden = false
      return true
    }
    const capability = target.dataset.apiCapability
    if (capability) {
      const checked = (target as HTMLInputElement).checked
      if (capability === 'reasoning' && !checked) {
        draft.input.modelCapabilities = { ...draft.input.modelCapabilities, reasoning: false, reasoningEfforts: undefined }
        draft.input.reasoning = undefined
      } else {
        draft.input.modelCapabilities = { ...draft.input.modelCapabilities, [capability]: checked }
        if (capability === 'reasoning' && checked && draft.input.reasoning?.enabled === false) {
          draft.input.reasoning = { ...draft.input.reasoning, enabled: true }
        }
      }
      draft.input.modelMetadataSources = undefined; draft.dirty = true
      const badge = target.closest('form')?.querySelector<HTMLElement>('.api-draft-state')
      if (badge) badge.hidden = false
      return true
    }
    if (target.dataset.apiField === 'format') {
      draft.format = target.value as ApiFormat
      draft.input.provider = providerForConnection(draft.format, draft.input.baseUrl)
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
          modelCapabilities: { tools: true, vision: true, reasoning: false, supportedEndpoints: ['chat/completions'] } }, hasApiKey: false, format: 'chat/completions', models: [], keyVisible: false, advanced: false, dirty: false })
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
    reset() { deletionDialog.dispose(); drafts.clear(); managedCustomSlots.clear(); selectedId = undefined; newId = undefined },
  }
}
