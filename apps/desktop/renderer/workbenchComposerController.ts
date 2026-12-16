import type { RenderLifetime } from '@fluxagent/renderer'
import type {
  AgentAttachment,
  AgentCapabilityReference,
  AgentCapabilitySelection,
  ApprovalPolicy,
  WorkbenchCommandResult,
  WorkbenchFileReference,
  WorkbenchPendingPaste,
  WorkbenchSnapshot,
} from '@fluxagent/workbench'
import { formatNumber, t } from '@fluxagent/i18n'
import type { DesktopWorkbenchSnapshot } from '../desktopTypes'
import { presentComposerRunButton, type ComposerRunButtonPresentation } from './composerRunButton'
import { createSettingsUpdate } from './desktopSettingsUpdate'
import type { SerializedAsyncQueue, SingleFlightGuard } from './interactionConcurrency'
import { reasoningBudgetLabel, reasoningEffortLabel } from './reasoningPresentation'
import type { TranscriptViewport } from './transcriptViewport'
import type { WorkbenchAttachmentsController } from './workbenchAttachments'
import { approvalPolicyIcon, icon } from './workbenchIcons'

const capabilityNameOverrides: Readonly<Record<string, string>> = {
  'office-workagent': t('workbench.capability.officeWorkagent'),
}

export function capabilityDisplayName(capability: AgentCapabilityReference): string {
  return capabilityNameOverrides[capability.id] || capability.name || capability.id
}

export interface WorkbenchComposerControllerOptions {
  app: HTMLDivElement
  bridge: FluxAgentDesktopBridge | undefined
  lifetime: RenderLifetime
  mainScroll: HTMLDivElement
  taskInput: HTMLTextAreaElement
  runButton: HTMLButtonElement
  draftTray: HTMLElement
  capabilityTray: HTMLElement
  composerCard: HTMLElement
  composerAddButton: HTMLButtonElement
  capabilityMenu: HTMLElement
  approvalPill: HTMLButtonElement
  approvalTooltip: HTMLElement
  approvalMenu: HTMLElement
  composerMenu: HTMLElement
  composerActionGuard: SingleFlightGuard
  draftRecordQueue: SerializedAsyncQueue
  conversationNavigationGuard: SingleFlightGuard
  transcriptViewport: TranscriptViewport
  attachments: WorkbenchAttachmentsController
  getCurrentSnapshot(): WorkbenchSnapshot | null
  isRenderedConversationMode(): boolean
  getResendingTurnId(): string
  clearHistoryRewriteOptimisticTurn(): void
  beginRequestStatusAttempt(): void
  mountOptimisticUserTurn(
    prompt: string,
    attachments: AgentAttachment[] | undefined,
    capabilities: AgentCapabilitySelection | undefined,
  ): HTMLElement | null
  onOptimisticSubmitResult(element: HTMLElement | null, status: string, inputId?: string): void
  clearPendingOptimisticUserTurn(cancelHold?: boolean): void
  scheduleCanonicalTaskFlowRender(force?: boolean): void
  markTaskStartedIfUnset(): void
  setComputerRuntimeActive(active: boolean): void
  closeExecutionPicker(): void
  repositionModelPicker(): void
  openCommandPalette(): Promise<void> | void
  handleCommandResult(result: WorkbenchCommandResult): Promise<void>
  openFilesInspector(): void
  applySnapshot(snapshot: WorkbenchSnapshot, renderConversation?: boolean): void
  finishConversationNavigation(release: () => void): void
  continuePendingConversationNavigation(): void
  showToast(message: string): void
  errorMessage(error: unknown): string
}

export function createWorkbenchComposerController(options: WorkbenchComposerControllerOptions) {
  const {
    app,
    bridge,
    lifetime,
    mainScroll,
    taskInput,
    runButton,
    draftTray,
    capabilityTray,
    composerCard,
    composerAddButton,
    capabilityMenu,
    approvalPill,
    approvalTooltip,
    approvalMenu,
    composerMenu,
    composerActionGuard,
    draftRecordQueue,
    conversationNavigationGuard,
    transcriptViewport,
    attachments,
    getCurrentSnapshot,
    isRenderedConversationMode,
    getResendingTurnId,
    clearHistoryRewriteOptimisticTurn,
    beginRequestStatusAttempt,
    mountOptimisticUserTurn,
    onOptimisticSubmitResult,
    clearPendingOptimisticUserTurn,
    scheduleCanonicalTaskFlowRender,
    markTaskStartedIfUnset,
    setComputerRuntimeActive,
    closeExecutionPicker,
    repositionModelPicker,
    openCommandPalette,
    handleCommandResult,
    openFilesInspector,
    applySnapshot,
    finishConversationNavigation,
    continuePendingConversationNavigation,
    showToast,
    errorMessage,
  } = options

  let draftTimer: number | null = null
  let draftAttachments: AgentAttachment[] = []
  let draftFiles: WorkbenchFileReference[] = []
  let pendingPastes: WorkbenchPendingPaste[] = []
  let draftCapabilities: AgentCapabilityReference[] = []
  let submissionPending = false
  let submissionPauseRequested = false
  let skillMenuRevision = 0
  let skillSelectionPending = false
  let approvalSelectionPending = false

  function currentDraft() {
    return {
      text: taskInput.value,
      attachments: draftAttachments.map(attachment => ({ ...attachment })),
      files: draftFiles.map(file => ({ ...file })),
      pendingPastes: pendingPastes.map(paste => ({ ...paste })),
      capabilities: { items: draftCapabilities.map(capability => ({ ...capability })) },
    }
  }

  function scheduleDraftRecord() {
    if (draftTimer !== null) lifetime.clearTimeout(draftTimer)
    draftTimer = lifetime.timeout(() => {
      draftTimer = null
      const draft = currentDraft()
      if (bridge) void draftRecordQueue.enqueue(() => bridge.recordDraft(draft)).catch(() => undefined)
    }, 350)
  }

  async function persistDraftNow(): Promise<void> {
    if (draftTimer !== null) {
      lifetime.clearTimeout(draftTimer)
      draftTimer = null
    }
    const draft = currentDraft()
    if (bridge) await draftRecordQueue.enqueue(() => bridge.recordDraft(draft))
  }

  function renderDraftTray() {
    draftTray.replaceChildren()
    const items: Array<{ id: string; kind: 'file' | 'paste'; label: string; detail: string }> = [
      ...draftFiles.map(item => ({ id: item.id, kind: 'file' as const, label: item.filename, detail: `${Math.max(1, Math.round(item.size / 1024))} KB`, path: item.path })),
      ...pendingPastes.map(item => ({ id: item.placeholder, kind: 'paste' as const, label: t('workbench.draft.largePaste'), detail: t('workbench.draft.characters', { count: formatNumber(item.text.length) }) })),
    ]
    draftTray.classList.toggle('visible', draftAttachments.length + items.length > 0)

    if (draftAttachments.length) {
      const imageStrip = document.createElement('div')
      imageStrip.className = 'draft-image-strip'
      const lightboxItems = attachments.attachmentLightboxItems(draftAttachments)
      draftAttachments.forEach((attachment, imageIndex) => {
        const card = document.createElement('article')
        card.className = 'draft-image-card'
        const preview = document.createElement('button')
        preview.type = 'button'
        preview.className = 'draft-image-preview'
        preview.setAttribute('aria-label', t('workbench.draft.viewImage', { index: formatNumber(imageIndex + 1) }))
        const placeholder = document.createElement('span')
        placeholder.className = 'attachment-image-placeholder'
        placeholder.dataset.failedLabel = t('workbench.attachment.previewFailed')
        const image = document.createElement('img')
        image.alt = attachment.filename
        image.decoding = 'async'
        preview.append(placeholder, image)
        preview.addEventListener('click', () => attachments.openLightbox(lightboxItems, imageIndex))
        attachments.hydrateAttachmentThumbnail(preview, image, attachment.path, true)
        const remove = document.createElement('button')
        remove.type = 'button'
        remove.className = 'draft-image-remove'
        remove.title = t('workbench.draft.removeImage')
        remove.setAttribute('aria-label', t('workbench.draft.removeImage'))
        remove.addEventListener('click', () => {
          draftAttachments = draftAttachments.filter(candidate => candidate.id !== attachment.id)
          renderDraftTray()
          scheduleDraftRecord()
          const currentSnapshot = getCurrentSnapshot()
          if (currentSnapshot) updateRunButton(currentSnapshot)
        })
        card.append(preview, remove)
        imageStrip.append(card)
      })
      draftTray.append(imageStrip)
    }

    for (const item of items) {
      const chip = document.createElement('article')
      chip.className = `draft-chip ${item.kind}`
      const preview = document.createElement('span')
      preview.className = 'draft-chip-preview'
      preview.innerHTML = icon(item.kind === 'paste' ? 'paste' : 'folder')
      const copy = document.createElement('span')
      const label = document.createElement('strong')
      label.textContent = item.label
      const detail = document.createElement('small')
      detail.textContent = item.detail
      copy.append(label, detail)
      const remove = document.createElement('button')
      remove.title = t('common.remove')
      remove.innerHTML = icon('close')
      remove.addEventListener('click', () => {
        draftAttachments = draftAttachments.filter(attachment => attachment.id !== item.id)
        draftFiles = draftFiles.filter(file => file.id !== item.id)
        const paste = pendingPastes.find(candidate => candidate.placeholder === item.id)
        if (paste) taskInput.value = taskInput.value.replace(paste.placeholder, '').replace(/\n{3,}/g, '\n\n').trimStart()
        pendingPastes = pendingPastes.filter(candidate => candidate.placeholder !== item.id)
        renderDraftTray()
        scheduleDraftRecord()
        const currentSnapshot = getCurrentSnapshot()
        if (currentSnapshot) updateRunButton(currentSnapshot)
      })
      chip.append(preview, copy, remove)
      draftTray.append(chip)
    }
  }

  function renderCapabilityTray() {
    capabilityTray.replaceChildren()
    capabilityTray.classList.toggle('visible', draftCapabilities.length > 0)
    for (const capability of draftCapabilities) {
      const chip = document.createElement('span')
      chip.className = `composer-capability ${capability.type}`
      chip.innerHTML = capability.type === 'skill'
        ? icon('spark')
        : capability.id === 'browser'
          ? icon('globe')
          : capability.id === 'computer'
            ? icon('computer')
            : icon('plug')
      const label = document.createElement('strong')
      label.textContent = capabilityDisplayName(capability)
      const remove = document.createElement('button')
      remove.title = t('workbench.capability.remove', { name: capabilityDisplayName(capability) })
      remove.innerHTML = icon('close')
      remove.addEventListener('click', async () => {
        draftCapabilities = draftCapabilities.filter(item => !(item.type === capability.type && item.id === capability.id))
        renderCapabilityTray()
        await persistDraftNow()
      })
      chip.append(label, remove)
      capabilityTray.append(chip)
    }
  }

  function clearDraftInputs() {
    taskInput.value = ''
    draftAttachments = []
    draftFiles = []
    pendingPastes = []
    renderDraftTray()
  }

  function loadDraft(snapshot: WorkbenchSnapshot) {
    taskInput.value = snapshot.draft.text || ''
    draftAttachments = snapshot.draft.attachments.map(attachment => ({ ...attachment }))
    draftFiles = snapshot.draft.files.map(file => ({ ...file }))
    pendingPastes = snapshot.draft.pendingPastes.map(paste => ({ ...paste }))
    draftCapabilities = snapshot.draft.capabilities.items.map(capability => ({ ...capability }))
    renderDraftTray()
    renderCapabilityTray()
  }

  function hasCurrentDraftInput(): boolean {
    return Boolean(taskInput.value.trim() || draftAttachments.length || draftFiles.length || pendingPastes.length)
  }

  function currentRunButtonPresentation(snapshot: WorkbenchSnapshot): ComposerRunButtonPresentation {
    const resendingTurnId = getResendingTurnId()
    return presentComposerRunButton({
      runtimeStatus: snapshot.runtime.status,
      submissionPending,
      hasDraftInput: hasCurrentDraftInput(),
      interactionLocked: Boolean(resendingTurnId) || submissionPauseRequested || composerActionGuard.active && !submissionPending,
    })
  }

  function updateRunButton(snapshot: WorkbenchSnapshot) {
    const active = submissionPending || snapshot.runtime.status === 'running' || snapshot.runtime.status === 'paused' || snapshot.runtime.status === 'awaiting-action'
    const presentation = currentRunButtonPresentation(snapshot)
    setComputerRuntimeActive(active)
    runButton.classList.toggle('runtime-active', presentation.action !== 'send')
    runButton.disabled = presentation.disabled || (snapshot as DesktopWorkbenchSnapshot).workspace.vps?.available === false
    runButton.title = presentation.title
    runButton.setAttribute('aria-label', presentation.title)
    if (runButton.dataset.action !== presentation.action) {
      runButton.dataset.action = presentation.action
      runButton.innerHTML = icon(presentation.icon)
    }
  }

  function reasoningSummary(snapshot: WorkbenchSnapshot): string {
    const reasoning = snapshot.runtime.reasoning
    if (!reasoning || reasoning.enabled === false || reasoning.effort === 'none') return t('workbench.reasoning.off')
    if (reasoning.budgetTokens) return reasoningBudgetLabel(reasoning.budgetTokens)
    return reasoning.effort ? reasoningEffortLabel(reasoning.effort) : t('workbench.reasoning.on')
  }

  function insertPromptText(value: string) {
    const start = taskInput.selectionStart
    const end = taskInput.selectionEnd
    taskInput.setRangeText(value, start, end, 'end')
    taskInput.dispatchEvent(new Event('input'))
  }

  function addDraftFiles(files: WorkbenchFileReference[]) {
    const known = new Set([...draftAttachments.map(item => item.id), ...draftFiles.map(item => item.id)])
    for (const file of files) {
      if (known.has(file.id)) continue
      known.add(file.id)
      if (file.type === 'image') {
        draftAttachments.push({
          id: file.id,
          type: 'image',
          path: file.path,
          mime: file.mime,
          filename: file.filename,
          size: file.size,
        })
      } else {
        draftFiles.push({ ...file })
      }
    }
    renderDraftTray()
    scheduleDraftRecord()
    const currentSnapshot = getCurrentSnapshot()
    if (currentSnapshot) updateRunButton(currentSnapshot)
  }

  function fileToBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onerror = () => reject(reader.error || new Error(t('workbench.clipboard.imageReadFailed')))
      reader.onload = () => resolve(String(reader.result || '').split(',').at(-1) || '')
      reader.readAsDataURL(file)
    })
  }

  async function importComposerFiles(files: File[]) {
    if (!bridge || files.length === 0) return
    const conversationId = getCurrentSnapshot()?.conversation.id
    const localFiles = files.map(file => ({ file, path: bridge.pathForFile(file) }))
    const paths = localFiles.map(item => item.path).filter(Boolean)
    const clipboardFiles = localFiles.filter(item => !item.path).map(item => item.file)
    const unreadable = clipboardFiles.find(file => !file.type.startsWith('image/'))
    if (unreadable) throw new Error(t('workbench.attachment.pathUnreadable', { name: unreadable.name }))
    const imported = paths.length > 0 ? await bridge.importFiles(paths) : []
    for (const [index, file] of clipboardFiles.entries()) {
      imported.push(await bridge.importClipboardImage(
        await fileToBase64(file),
        file.type,
        file.name || `clipboard-${index + 1}.png`,
      ))
    }
    if (lifetime.disposed || getCurrentSnapshot()?.conversation.id !== conversationId) return
    addDraftFiles(imported)
    showToast(t('workbench.attachment.added', { count: formatNumber(imported.length) }))
  }

  function closeComposerMenus() {
    closeExecutionPicker()
    composerMenu.classList.remove('visible')
    composerMenu.setAttribute('aria-hidden', 'true')
    composerAddButton.setAttribute('aria-expanded', 'false')
    capabilityMenu.classList.remove('visible')
    capabilityMenu.setAttribute('aria-hidden', 'true')
    if (approvalMenu.classList.contains('visible')) approvalTooltip.hidden = true
    approvalMenu.classList.remove('visible')
    approvalMenu.setAttribute('aria-hidden', 'true')
    approvalPill.setAttribute('aria-expanded', 'false')
  }

  function syncComposerMenuPlacement() {
    const availableHeight = composerCard.getBoundingClientRect().top - mainScroll.getBoundingClientRect().top - 16
    composerCard.parentElement?.style.setProperty('--composer-menu-max-height', `${Math.max(96, availableHeight)}px`)
  }

  function createComposerMenuRow(options: {
    glyph: string
    title: string
    detail?: string
    selected?: boolean
    disabled?: boolean
    onClick(): void
  }): HTMLButtonElement {
    const button = document.createElement('button')
    button.className = `composer-menu-row${options.selected ? ' selected' : ''}`
    button.disabled = options.disabled === true
    const glyph = document.createElement('span')
    glyph.className = 'composer-menu-glyph'
    glyph.innerHTML = options.glyph
    const copy = document.createElement('span')
    copy.className = 'composer-menu-copy'
    const title = document.createElement('strong')
    title.textContent = options.title
    copy.append(title)
    if (options.detail) {
      const detail = document.createElement('small')
      detail.textContent = options.detail
      copy.append(detail)
    }
    const mark = document.createElement('i')
    mark.innerHTML = options.selected ? icon('check') : ''
    button.setAttribute('role', options.selected === undefined ? 'menuitem' : 'menuitemcheckbox')
    if (options.selected !== undefined) button.setAttribute('aria-checked', String(options.selected))
    button.append(glyph, copy, mark)
    button.addEventListener('click', options.onClick)
    return button
  }

  async function chooseDraftFiles() {
    try {
      const files = await bridge?.chooseFiles() || []
      addDraftFiles(files)
      if (files.length > 0) showToast(t('workbench.attachment.addedFiles', { count: formatNumber(files.length) }))
    } catch (error) {
      showToast(errorMessage(error))
    }
  }

  async function chooseTaskWorkspace() {
    if (!bridge) return showToast(t('workbench.desktop.coreDisconnected'))
    if (composerActionGuard.active) return
    const release = conversationNavigationGuard.tryAcquire()
    if (!release) return
    try {
      await persistDraftNow()
      const snapshot = await bridge.chooseWorkspace()
      if (snapshot) applySnapshot(snapshot)
    } catch (error) {
      showToast(errorMessage(error))
    } finally {
      finishConversationNavigation(release)
    }
  }

  function renderComposerMenu() {
    composerMenu.replaceChildren()
    composerMenu.setAttribute('role', 'menu')
    composerMenu.append(
      createComposerMenuRow({
        glyph: icon('paperclip'),
        title: t('workbench.menu.addFile'),
        onClick: () => {
          closeComposerMenus()
          void chooseDraftFiles()
        },
      }),
    )
    if (!(getCurrentSnapshot() as DesktopWorkbenchSnapshot | null)?.workspace.vps) {
      composerMenu.append(createComposerMenuRow({
        glyph: icon('spark'),
        title: t('workbench.menu.chooseSkill'),
        onClick: openSkillMenu,
      }))
    }
  }

  function renderSkillMenu() {
    const revision = ++skillMenuRevision
    capabilityMenu.replaceChildren()
    capabilityMenu.setAttribute('role', 'dialog')
    capabilityMenu.setAttribute('aria-label', t('workbench.skill.menu'))
    const header = document.createElement('div')
    header.className = 'composer-skill-header'
    const back = document.createElement('button')
    back.type = 'button'
    back.className = 'composer-skill-back'
    back.setAttribute('aria-label', t('workbench.skill.backToAddMenu'))
    back.innerHTML = `${icon('chevron')}<span>${t('workbench.menu.chooseSkill')}</span>`
    back.onclick = toggleComposerMenu
    header.append(back)
    const search = document.createElement('input')
    search.type = 'search'
    search.className = 'composer-skill-search'
    search.placeholder = t('workbench.skill.search')
    search.setAttribute('aria-label', t('workbench.skill.search'))
    const list = document.createElement('div')
    list.className = 'composer-skill-list'
    list.setAttribute('role', 'group')
    list.setAttribute('aria-label', t('workbench.skill.available'))
    const loading = document.createElement('p')
    loading.className = 'composer-menu-empty'
    loading.textContent = t('workbench.skill.loading')
    list.append(loading)
    capabilityMenu.append(header, search, list)
    if (!bridge) { loading.textContent = t('workbench.skill.desktopOnly'); return }
    void bridge.getSnapshot().then(snapshot => {
      if (revision !== skillMenuRevision || !capabilityMenu.classList.contains('visible')) return
      const renderRows = () => {
        list.replaceChildren()
        const query = search.value.trim().toLocaleLowerCase()
        const skills = snapshot.skills.filter(skill => `${skill.name} ${skill.command} ${skill.description}`.toLocaleLowerCase().includes(query))
        for (const skill of skills) {
          const selected = draftCapabilities.some(item => item.type === 'skill' && item.id === skill.id)
          const row = createComposerMenuRow({
            glyph: icon('spark'), title: skill.name, selected,
            onClick: () => void (async () => {
              if (skillSelectionPending) return
              skillSelectionPending = true
              const previous = draftCapabilities
              draftCapabilities = selected
                ? draftCapabilities.filter(item => !(item.type === 'skill' && item.id === skill.id))
                : [{ type: 'skill', id: skill.id, name: skill.name }, ...draftCapabilities.filter(item => item.type !== 'skill')]
              renderCapabilityTray()
              list.querySelectorAll<HTMLButtonElement>('button').forEach(button => { button.disabled = true })
              try {
                await persistDraftNow()
                closeComposerMenus()
                taskInput.focus()
              } catch (error) {
                draftCapabilities = previous
                renderCapabilityTray()
                renderRows()
                showToast(errorMessage(error))
              } finally { skillSelectionPending = false }
            })(),
          })
          row.dataset.skillId = skill.id
          row.setAttribute('role', 'checkbox')
          row.title = skill.description || skill.name
          list.append(row)
        }
        if (!skills.length) {
          const empty = document.createElement('p')
          empty.className = 'composer-menu-empty'
          empty.textContent = query ? t('workbench.skill.noMatches') : t('workbench.skill.noneAvailable')
          list.append(empty)
        }
      }
      renderRows()
      search.addEventListener('input', renderRows)
    }).catch(error => { loading.textContent = errorMessage(error) })
    lifetime.frame(() => search.focus())
  }

  function toggleComposerMenu() {
    const opening = !composerMenu.classList.contains('visible')
    closeComposerMenus()
    if (!opening) return
    syncComposerMenuPlacement()
    renderComposerMenu()
    composerMenu.classList.add('visible')
    composerMenu.setAttribute('aria-hidden', 'false')
    composerAddButton.setAttribute('aria-expanded', 'true')
  }

  function openSkillMenu() {
    closeComposerMenus()
    syncComposerMenuPlacement()
    renderSkillMenu()
    capabilityMenu.classList.add('visible')
    capabilityMenu.setAttribute('aria-hidden', 'false')
    composerAddButton.setAttribute('aria-expanded', 'true')
  }

  function approvalPolicyName(policy: ApprovalPolicy): string {
    return ({ ask: t('settings.askEveryTime'), agent: t('settings.autoLowRisk'), full: t('settings.fullAccess') } as const)[policy]
  }

  function approvalDescription(policy: ApprovalPolicy): string {
    if (policy === 'ask') return t('workbench.approval.askDescription')
    if (policy === 'agent') return t('workbench.approval.agentDescription')
    return t('workbench.approval.fullDescription')
  }

  async function selectApprovalPolicy(policy: ApprovalPolicy, source: 'menu' | 'shortcut' = 'shortcut') {
    if (!bridge || approvalSelectionPending || getCurrentSnapshot()?.runtime.approvalPolicy === policy) return
    approvalSelectionPending = true
    approvalPill.setAttribute('aria-busy', 'true')
    try {
      const settings = await bridge.getSettings(false)
      const update = createSettingsUpdate(settings)
      update.approvalPolicy = policy
      if (policy === 'full') update.capabilityProfile = 'danger-full-access'
      const result = await bridge.saveSettings(update)
      applySnapshot(result.snapshot, false)
      if (source === 'shortcut') showToast(t('workbench.approval.changed', { name: approvalPolicyName(policy) }))
    } catch (error) {
      showToast(errorMessage(error))
    } finally {
      approvalSelectionPending = false
      approvalPill.removeAttribute('aria-busy')
    }
  }

  function dismissApprovalMenu() {
    approvalPill.focus({ preventScroll: true })
    closeComposerMenus()
  }

  function toggleApprovalMenu(event: MouseEvent) {
    if (approvalSelectionPending) return
    const opening = !approvalMenu.classList.contains('visible')
    closeComposerMenus()
    const currentSnapshot = getCurrentSnapshot()
    if (!opening || !currentSnapshot) return
    approvalMenu.replaceChildren()
    const label = document.createElement('div')
    label.className = 'composer-menu-label'
    label.textContent = t('workbench.approval.label')
    approvalMenu.append(label)
    for (const policy of ['ask', 'agent', 'full'] as ApprovalPolicy[]) {
      const row = createComposerMenuRow({
        glyph: approvalPolicyIcon(policy),
        title: approvalPolicyName(policy),
        detail: approvalDescription(policy),
        selected: currentSnapshot.runtime.approvalPolicy === policy,
        onClick: () => {
          dismissApprovalMenu()
          void selectApprovalPolicy(policy, 'menu')
        },
      })
      row.setAttribute('role', 'menuitemradio')
      row.dataset.policy = policy
      approvalMenu.append(row)
    }
    syncComposerMenuPlacement()
    approvalMenu.classList.add('visible')
    approvalMenu.setAttribute('aria-hidden', 'false')
    approvalPill.setAttribute('aria-expanded', 'true')
    if (event.detail === 0) approvalMenu.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus({ preventScroll: true })
  }

  async function submitCurrentPrompt() {
    const resendingTurnId = getResendingTurnId()
    if (composerActionGuard.active || resendingTurnId) return
    const release = composerActionGuard.tryAcquire()
    if (!release) return
    const initialSnapshot = getCurrentSnapshot()
    if (initialSnapshot) updateRunButton(initialSnapshot)
    else runButton.disabled = true
    try {
      await submitCurrentPromptOnce()
    } catch (error) {
      showToast(errorMessage(error))
    } finally {
      release()
      const currentSnapshot = getCurrentSnapshot()
      if (currentSnapshot) updateRunButton(currentSnapshot)
      else runButton.disabled = false
      continuePendingConversationNavigation()
    }
  }

  async function submitCurrentPromptOnce() {
    if (!bridge) return showToast(t('workbench.desktop.coreDisconnected'))
    clearHistoryRewriteOptimisticTurn()
    const value = taskInput.value.trim()
    const hasDraftInput = hasCurrentDraftInput()
    if (value.startsWith('/') && draftAttachments.length === 0 && draftFiles.length === 0 && pendingPastes.length === 0) {
      try {
        const normalized = value.toLowerCase().replace(/\s+/g, ' ')
        const command = (await bridge.listCommands()).find(item => item.slash?.toLowerCase() === normalized)
        if (!command) {
          showToast(t('workbench.command.noMatches'))
          await openCommandPalette()
          return
        }
        const result = await bridge.executeCommand(command.id, getCurrentSnapshot()?.conversation.id)
        taskInput.value = ''
        await persistDraftNow()
        if (result.message) showToast(result.message)
        await handleCommandResult(result)
      } catch (error) {
        showToast(errorMessage(error))
      }
      return
    }
    const currentSnapshot = getCurrentSnapshot()
    const active = currentSnapshot && ['running', 'paused', 'awaiting-action'].includes(currentSnapshot.runtime.status)
    if (!hasDraftInput) {
      taskInput.focus()
      return
    }
    const submittedDraft = currentDraft()
    try {
      let expandedPrompt = value || t('workbench.attachment.defaultPrompt')
      for (const paste of pendingPastes) expandedPrompt = expandedPrompt.replaceAll(paste.placeholder, paste.text)
      const submittedAttachments = [
        ...draftAttachments,
        ...draftFiles.map(file => ({ ...file, type: 'file' as const })),
      ]
      const submittedCapabilities = draftCapabilities.length > 0
        ? { items: draftCapabilities.map(capability => ({ ...capability })) }
        : undefined
      beginRequestStatusAttempt()
      if (draftTimer !== null) {
        lifetime.clearTimeout(draftTimer)
        draftTimer = null
      }
      submissionPending = !active
      submissionPauseRequested = false
      taskInput.value = ''
      draftAttachments = []
      draftFiles = []
      pendingPastes = []
      renderDraftTray()
      const optimisticElement = !active
        ? mountOptimisticUserTurn(
            expandedPrompt,
            submittedAttachments.length > 0 ? submittedAttachments : undefined,
            submittedCapabilities,
          )
        : null
      const preSubmitSnapshot = getCurrentSnapshot()
      if (preSubmitSnapshot) updateRunButton(preSubmitSnapshot)
      void draftRecordQueue.enqueue(() => bridge.recordDraft(currentDraft())).catch(() => undefined)
      const result = await bridge.submitPrompt(
        expandedPrompt,
        submittedAttachments.length > 0 ? submittedAttachments : undefined,
        submittedCapabilities,
      )
      onOptimisticSubmitResult(optimisticElement, result.status, result.status === 'started' ? result.inputId : undefined)
      if (result.status === 'started') {
        markTaskStartedIfUnset()
      }
      if (result.status !== 'started') {
        submissionPending = false
      }
      if (submissionPauseRequested && result.status === 'started') {
        await bridge.pause()
        applySnapshot(await bridge.getSnapshot(), false)
      }
      submissionPauseRequested = false
      const postSubmitSnapshot = getCurrentSnapshot()
      if (postSubmitSnapshot) updateRunButton(postSubmitSnapshot)
      if (result.status === 'queued') showToast(t('workbench.run.queued'))
      if (result.status === 'steering') showToast(t('workbench.run.steering'))
    } catch (error) {
      submissionPending = false
      submissionPauseRequested = false
      clearPendingOptimisticUserTurn()
      taskInput.value = [submittedDraft.text, taskInput.value].filter(Boolean).join('\n')
      const attachmentIds = new Set(draftAttachments.map(item => item.id))
      draftAttachments = [
        ...submittedDraft.attachments.filter(item => !attachmentIds.has(item.id)),
        ...draftAttachments,
      ]
      const fileIds = new Set(draftFiles.map(item => item.id))
      draftFiles = [...submittedDraft.files.filter(item => !fileIds.has(item.id)), ...draftFiles]
      const pasteIds = new Set(pendingPastes.map(item => item.placeholder))
      pendingPastes = [...submittedDraft.pendingPastes.filter(item => !pasteIds.has(item.placeholder)), ...pendingPastes]
      draftCapabilities = submittedDraft.capabilities.items.map(item => ({ ...item }))
      renderDraftTray()
      scheduleCanonicalTaskFlowRender()
      void draftRecordQueue.enqueue(() => bridge.recordDraft(currentDraft())).catch(() => undefined)
      const fallbackSnapshot = getCurrentSnapshot()
      if (fallbackSnapshot) updateRunButton(fallbackSnapshot)
      showToast(errorMessage(error))
    }
  }

  async function controlRunFromComposer(action: 'pause' | 'resume') {
    if (!bridge || composerActionGuard.active) return
    const release = composerActionGuard.tryAcquire()
    if (!release) return
    const initialSnapshot = getCurrentSnapshot()
    if (initialSnapshot) updateRunButton(initialSnapshot)
    try {
      if (action === 'pause') await bridge.pause()
      else await bridge.resume()
      applySnapshot(await bridge.getSnapshot(), false)
    } catch (error) {
      showToast(errorMessage(error))
    } finally {
      release()
      const latestSnapshot = getCurrentSnapshot()
      if (latestSnapshot) updateRunButton(latestSnapshot)
    }
  }

  function activateRunButton() {
    const currentSnapshot = getCurrentSnapshot()
    if (!currentSnapshot) return
    const presentation = currentRunButtonPresentation(currentSnapshot)
    if (presentation.disabled) return
    if (presentation.action === 'send') {
      void submitCurrentPrompt()
      return
    }
    if (presentation.action === 'pause' && submissionPending) {
      submissionPauseRequested = true
      updateRunButton(currentSnapshot)
      return
    }
    void controlRunFromComposer(presentation.action)
  }

  app.querySelector('#run-button')?.addEventListener('click', activateRunButton)
  app.querySelector('#composer-start-workspace')?.addEventListener('click', () => {
    if ((getCurrentSnapshot() as DesktopWorkbenchSnapshot | null)?.workspace.vps) openFilesInspector()
    else void chooseTaskWorkspace()
  })
  app.querySelector('#composer-add')?.addEventListener('click', toggleComposerMenu)
  approvalPill.addEventListener('click', toggleApprovalMenu)
  const allowApprovalTooltip = () => { approvalTooltip.hidden = false }
  approvalPill.addEventListener('pointerenter', allowApprovalTooltip)
  approvalPill.addEventListener('focus', allowApprovalTooltip)
  approvalMenu.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const row = event.target
    if (!(row instanceof HTMLButtonElement)) return
    let next: Element | null
    switch (event.key) {
      case 'ArrowDown': next = row.nextElementSibling ?? approvalMenu.querySelector('button'); break
      case 'ArrowUp': next = row.previousElementSibling instanceof HTMLButtonElement ? row.previousElementSibling : approvalMenu.lastElementChild; break
      case 'Home': next = approvalMenu.querySelector('button'); break
      case 'End': next = approvalMenu.lastElementChild; break
      default: return
    }
    event.preventDefault()
    if (next instanceof HTMLButtonElement) next.focus()
  })

  const composerResizeObserver = new ResizeObserver(() => {
    if (composerMenu.classList.contains('visible') || capabilityMenu.classList.contains('visible') || approvalMenu.classList.contains('visible')) syncComposerMenuPlacement()
    repositionModelPicker()
  })
  composerResizeObserver.observe(composerCard)
  composerResizeObserver.observe(mainScroll)
  lifetime.add(() => composerResizeObserver.disconnect())

  lifetime.listen(composerCard, 'click', event => {
    const target = event.target
    if (!(target instanceof Element)
      || target.closest('button, a[href], label, input, select, textarea, [contenteditable], [tabindex]')) return
    taskInput.focus({ preventScroll: true })
  })
  taskInput.addEventListener('input', () => {
    // Native field sizing can change the message viewport within this event.
    if (isRenderedConversationMode()) transcriptViewport.commit()
    const currentSnapshot = getCurrentSnapshot()
    if (currentSnapshot) updateRunButton(currentSnapshot)
    scheduleDraftRecord()
  })
  taskInput.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      void submitCurrentPrompt()
    }
  })
  taskInput.addEventListener('paste', event => {
    const clipboardFiles = Array.from(event.clipboardData?.files || [])
    if (clipboardFiles.length > 0 && bridge) {
      event.preventDefault()
      void importComposerFiles(clipboardFiles).catch(error => showToast(errorMessage(error)))
      return
    }
    const text = event.clipboardData?.getData('text/plain') || ''
    if (text.length < 4_000) return
    event.preventDefault()
    const placeholder = t('workbench.clipboard.pastePlaceholder', { index: formatNumber(pendingPastes.length + 1), count: formatNumber(text.length) })
    pendingPastes.push({ placeholder, text })
    insertPromptText(placeholder)
    renderDraftTray()
    scheduleDraftRecord()
  })
  composerCard.dataset.dropLabel = t('workbench.composer.dropFiles')
  for (const eventName of ['dragenter', 'dragover']) {
    composerCard.addEventListener(eventName, event => {
      const dragEvent = event as DragEvent
      if (!dragEvent.dataTransfer?.types.includes('Files')) return
      event.preventDefault()
      composerCard.classList.add('drop-active')
    })
  }
  for (const eventName of ['dragleave', 'drop']) {
    composerCard.addEventListener(eventName, event => {
      if (eventName === 'drop') event.preventDefault()
      composerCard.classList.remove('drop-active')
    })
  }
  composerCard.addEventListener('drop', event => {
    const files = Array.from(event.dataTransfer?.files || [])
    if (files.length > 0) void importComposerFiles(files).catch(error => showToast(errorMessage(error)))
  })

  return {
    get submissionPending() { return submissionPending },
    clearSubmissionPending() { submissionPending = false },
    resetOnConversationChange() {
      submissionPending = false
      submissionPauseRequested = false
    },
    persistDraftNow,
    clearDraftInputs,
    loadDraft,
    renderCapabilityTray,
    updateRunButton,
    reasoningSummary,
    approvalPolicyName,
    closeComposerMenus,
    dismissApprovalMenu,
    selectApprovalPolicy,
    chooseTaskWorkspace,
    dispose() {
      if (draftTimer !== null) lifetime.clearTimeout(draftTimer)
    },
  }
}

export type WorkbenchComposerController = ReturnType<typeof createWorkbenchComposerController>
