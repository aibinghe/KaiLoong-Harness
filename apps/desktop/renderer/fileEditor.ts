import * as monaco from 'monaco-editor/editor/editor.api.js'
import 'monaco-editor/basic-languages/monaco.contribution.js'
import 'monaco-editor/editor/contrib/find/browser/findController.js'
import 'monaco-editor/editor/contrib/folding/browser/folding.js'
import 'monaco-editor/editor/contrib/bracketMatching/browser/bracketMatching.js'
// Vite turns the worker query import into a default worker factory.
// oxlint-disable-next-line import/default
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker&inline'
import type { RetrievalFileTarget } from '@fluxagent/renderer/retrievalView'
import type { WorkspaceTextDocument } from '../workspaceTextFiles'
import './fileEditor.css'
import { createWorkspaceFilePicker } from './workspaceFilePicker'
import { icon } from './workbenchIcons'
import { formatNumber, getLocale, t } from '@fluxagent/i18n'

;(globalThis as typeof globalThis & { MonacoEnvironment: monaco.Environment }).MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
}
monaco.languages.register({ id: 'json', extensions: ['.json', '.jsonc'] })
monaco.languages.setMonarchTokensProvider('json', {
  tokenizer: { root: [
    [/"(?:[^"\\]|\\.)*"(?=\s*:)/, 'string.key.json'],
    [/"(?:[^"\\]|\\.)*"/, 'string.value.json'],
    [/\b(?:true|false|null)\b/, 'keyword'],
    [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/, 'number'],
    [/\/\/.*$/, 'comment'],
  ] },
})

export interface FileEditorPanel {
  element: HTMLElement
  readonly dirty: boolean
  reveal(target: RetrievalFileTarget): void
  revealDiff(originalContent: string, modifiedContent: string, target: RetrievalFileTarget): void
  dispose(): void
}

function languageForFilePath(filePath: string): string {
  const name = filePath.split(/[\\/]/).at(-1) || filePath
  const dotIndex = name.lastIndexOf('.')
  const extension = dotIndex >= 0 ? name.slice(dotIndex) : ''
  return monaco.languages.getLanguages()
    .find(item => item.filenames?.includes(name) || (extension && item.extensions?.includes(extension)))?.id || 'plaintext'
}

export function createFileEditorPanel(
  target: RetrievalFileTarget,
  bridge: Pick<FluxAgentDesktopBridge, 'readWorkspaceTextFile' | 'saveWorkspaceTextFile' | 'closeWorkspaceTextFile' | 'listWorkspaceDirectory' | 'openWorkspaceTextFileExternal' | 'revealWorkspaceTextFile'>,
  onDirtyChange: (dirty: boolean) => void,
  onOpenFile: (path: string) => void,
  workspacePath: string,
  remote = false,
): FileEditorPanel {
  const element = document.createElement('section')
  element.className = 'file-editor-panel'
  const toolbar = document.createElement('div')
  toolbar.className = 'file-editor-toolbar'
  const path = document.createElement('nav')
  path.className = 'file-editor-breadcrumbs'
  path.setAttribute('aria-label', t('editor.path'))
  const popup = document.createElement('div')
  popup.className = 'file-editor-path-popup'
  popup.hidden = true
  let popupTrigger: HTMLButtonElement | undefined
  popup.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return
    event.stopPropagation()
    popup.hidden = true
    popupTrigger?.focus()
  })
  const setBreadcrumbs = (filePath: string) => {
    path.replaceChildren()
    const cleanWorkspaceRaw = workspacePath.replace(/\\/g, '/').trim()
    const cleanWorkspace = cleanWorkspaceRaw === '/'
      ? '/'
      : /^[A-Za-z]:\/+$/.test(cleanWorkspaceRaw)
        ? `${cleanWorkspaceRaw.slice(0, 2)}/`
        : cleanWorkspaceRaw.replace(/\/+$/, '')
    const cleanFile = filePath.replace(/\\/g, '/').trim().replace(/^(?:\.\/)+/, '')
    let relativeFile = cleanFile
    if (cleanWorkspace === '/') {
      relativeFile = cleanFile.replace(/^\/+/, '')
    } else if (cleanWorkspace) {
      const wsPrefix = cleanWorkspace.endsWith('/') ? cleanWorkspace : `${cleanWorkspace}/`
      const isWinDrive = /^[A-Za-z]:\//.test(cleanWorkspace)
      const sameRoot = isWinDrive
        ? cleanFile.toLowerCase() === cleanWorkspace.toLowerCase()
        : cleanFile === cleanWorkspace
      const hasPrefix = isWinDrive
        ? cleanFile.toLowerCase().startsWith(wsPrefix.toLowerCase())
        : cleanFile.startsWith(wsPrefix)
      if (sameRoot) relativeFile = ''
      else if (hasPrefix) relativeFile = cleanFile.slice(wsPrefix.length)
      else if (/^(?:\/|[A-Za-z]:\/)/.test(cleanFile)) relativeFile = cleanFile.replace(/^\/+/, '')
    }
    const parts = relativeFile.split('/').filter(Boolean)
    let rootLabel = cleanWorkspace || workspacePath
    for (const segment of cleanWorkspace.split('/')) {
      if (segment) rootLabel = segment
    }
    const names = [rootLabel, ...parts]
    const folderBase = cleanWorkspace === '/' ? '' : cleanWorkspace.replace(/\/+$/, '')
    names.forEach((name, index) => {
      if (index) path.insertAdjacentHTML('beforeend', icon('chevron'))
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = name
      button.title = filePath
      const subParts = parts.slice(0, Math.min(index, Math.max(0, parts.length - 1)))
      const folder = subParts.length === 0
        ? (cleanWorkspace || workspacePath)
        : cleanWorkspace === '/'
          ? `/${subParts.join('/')}`
          : `${folderBase}/${subParts.join('/')}`
      button.addEventListener('click', () => {
        const closing = !popup.hidden && popup.dataset.folder === folder
        popup.hidden = closing
        if (closing) return
        popupTrigger = button
        popup.dataset.folder = folder
        popup.replaceChildren(createWorkspaceFilePicker(bridge, path => { popup.hidden = true; onOpenFile(path) }, folder))
      })
      path.append(button)
    })
  }
  setBreadcrumbs(target.path)
  const diffToggle = document.createElement('button')
  diffToggle.type = 'button'
  diffToggle.className = 'file-editor-diff-toggle'
  diffToggle.textContent = 'Diff'
  diffToggle.disabled = true
  diffToggle.setAttribute('aria-pressed', 'false')
  const reload = document.createElement('button')
  reload.type = 'button'
  reload.textContent = t('editor.reload')
  const save = document.createElement('button')
  save.type = 'button'
  save.textContent = t('editor.save')
  save.title = t('editor.saveShortcut')
  save.disabled = true
  const revealFile = document.createElement('button')
  revealFile.type = 'button'
  revealFile.innerHTML = icon('folder')
  revealFile.title = t('editor.reveal')
  revealFile.setAttribute('aria-label', revealFile.title)
  const external = document.createElement('button')
  external.type = 'button'
  external.textContent = t('editor.open')
  external.title = t('editor.openDefault')
  const externalAction = (action: (id: string) => Promise<void>) => {
    if (openedDocument) void action(openedDocument.id).catch(error => updateStatus((error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')))
  }
  revealFile.addEventListener('click', () => externalAction(id => bridge.revealWorkspaceTextFile(id)))
  external.addEventListener('click', () => externalAction(id => bridge.openWorkspaceTextFileExternal(id)))
  toolbar.append(path, ...(remote ? [] : [revealFile, external]), diffToggle, reload, save)
  const surface = document.createElement('div')
  surface.className = 'file-editor-surface'
  surface.setAttribute('aria-label', `${t('editor.label')} ${target.path}`)
  const codeContainer = document.createElement('div')
  codeContainer.className = 'file-editor-code-container'
  const diffContainer = document.createElement('div')
  diffContainer.className = 'file-editor-diff-container'
  diffContainer.hidden = true
  surface.append(codeContainer, diffContainer)
  const footer = document.createElement('div')
  footer.className = 'file-editor-status'
  footer.setAttribute('role', 'status')
  footer.textContent = t('editor.reading')
  element.append(toolbar, popup, surface, footer)
  let openedDocument: WorkspaceTextDocument | undefined
  let baselineContent: string | undefined
  let pendingRevealDiff: { originalContent: string; modifiedContent: string; target: RetrievalFileTarget } | undefined
  let editor: monaco.editor.IStandaloneCodeEditor | undefined
  let diffEditor: monaco.editor.IStandaloneDiffEditor | undefined
  let model: monaco.editor.ITextModel | undefined
  let originalModel: monaco.editor.ITextModel | undefined
  let diffMode = false
  let disposed = false
  let saving = false
  let loading = false
  let dirty = false
  let destination = target
  let contentSubscription: monaco.IDisposable | undefined
  let positionSubscription: monaco.IDisposable | undefined
  let diffPositionSubscription: monaco.IDisposable | undefined

  const syncDiffToggle = () => {
    const hasBaseline = baselineContent !== undefined
    const currentText = model?.getValue(monaco.editor.EndOfLinePreference.TextDefined, true)
    const differsFromBaseline = Boolean(hasBaseline && currentText !== undefined && currentText !== baselineContent)
    diffToggle.disabled = !hasBaseline || saving || loading
    diffToggle.textContent = diffMode ? (getLocale() === 'zh-CN' ? '编辑' : 'Edit') : 'Diff'
    diffToggle.title = diffMode
      ? (getLocale() === 'zh-CN' ? '切换到单栏编辑视图' : 'Switch to single-pane editor')
      : (getLocale() === 'zh-CN' ? '并排对比基线与当前内容' : 'Compare baseline and current edits side by side')
    diffToggle.setAttribute('aria-pressed', String(diffMode))
    diffToggle.classList.toggle('active', diffMode)
    diffToggle.classList.toggle('has-changes', differsFromBaseline)
  }

  const updateStatus = (message?: string) => {
    save.disabled = !openedDocument || !dirty || saving || loading
    reload.disabled = saving || loading
    syncDiffToggle()
    const activeEditor = diffMode ? diffEditor?.getModifiedEditor() : editor
    const position = activeEditor?.getPosition()
    footer.textContent = message || `${dirty ? t('editor.unsaved') : t('editor.saved')}${diffMode ? ' · Diff' : ''}${position ? ` · ${t('editor.lineColumn', { line: formatNumber(position.lineNumber), column: formatNumber(position.column) })}` : ''} · ${model?.getLanguageId() || t('editor.textLanguage')}`
    footer.classList.toggle('error', Boolean(message))
  }
  const updateDirty = () => {
    const referenceContent = openedDocument?.content ?? baselineContent
    const next = Boolean(model && referenceContent !== undefined && model.getValue(monaco.editor.EndOfLinePreference.TextDefined, true) !== referenceContent)
    if (dirty !== next) { dirty = next; onDirtyChange(dirty) }
    updateStatus()
  }
  const reveal = () => {
    const activeEditor = diffMode ? diffEditor?.getModifiedEditor() : editor
    if (!activeEditor || !model) return
    const line = Math.min(Math.max(1, destination.line || 1), model.getLineCount())
    const column = Math.min(Math.max(1, destination.column || 1), model.getLineMaxColumn(line))
    activeEditor.setPosition({ lineNumber: line, column })
    activeEditor.revealLineInCenter(line)
    activeEditor.focus()
    updateStatus()
  }
  const sharedEditorOptions = {
    fontFamily: '"JetBrains Mono", "SF Mono", "SFMono-Regular", Menlo, Monaco, Consolas, monospace',
    fontSize: 12.5,
    lineHeight: 20,
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    wordWrap: 'on' as const,
    padding: { top: 12, bottom: 12 },
  }
  const ensureCodeEditor = (initialContent: string, filePath: string) => {
    const language = languageForFilePath(filePath)
    const name = filePath.split(/[\\/]/).at(-1) || filePath
    if (!model) {
      model = monaco.editor.createModel(initialContent, language)
      editor = monaco.editor.create(codeContainer, {
        model,
        automaticLayout: true,
        theme: documentElementTheme(),
        ...sharedEditorOptions,
        lineNumbers: 'on',
        renderLineHighlight: 'line',
        renderLineHighlightOnlyWhenFocus: true,
        cursorStyle: 'line',
        cursorWidth: 2,
        selectionHighlight: false,
        occurrencesHighlight: 'off',
        accessibilitySupport: 'on',
        ariaLabel: t('editor.content', { name }),
      })
      contentSubscription = model.onDidChangeContent(updateDirty)
      positionSubscription = editor.onDidChangeCursorPosition(() => updateStatus())
      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => { void persist() })
    } else {
      if (model.getLanguageId() !== language) monaco.editor.setModelLanguage(model, language)
      if (model.getValue(monaco.editor.EndOfLinePreference.TextDefined, true) !== initialContent) {
        model.setValue(initialContent)
      }
    }
  }
  const ensureOriginalModel = (content: string, filePath: string) => {
    const language = languageForFilePath(filePath)
    if (!originalModel) {
      originalModel = monaco.editor.createModel(content, language)
    } else {
      if (originalModel.getLanguageId() !== language) monaco.editor.setModelLanguage(originalModel, language)
      if (originalModel.getValue(monaco.editor.EndOfLinePreference.TextDefined, true) !== content) {
        originalModel.setValue(content)
      }
    }
  }
  const ensureDiffEditor = () => {
    if (!model || !originalModel) return
    if (!diffEditor) {
      diffEditor = monaco.editor.createDiffEditor(diffContainer, {
        readOnly: false,
        originalEditable: false,
        renderSideBySide: true,
        automaticLayout: true,
        theme: documentElementTheme(),
        ...sharedEditorOptions,
        renderOverviewRuler: false,
        ignoreTrimWhitespace: false,
      })
      diffEditor.setModel({ original: originalModel, modified: model })
      const modifiedEditor = diffEditor.getModifiedEditor()
      diffPositionSubscription = modifiedEditor.onDidChangeCursorPosition(() => updateStatus())
      modifiedEditor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => { void persist() })
    } else if (diffEditor.getModel()?.original !== originalModel || diffEditor.getModel()?.modified !== model) {
      diffEditor.setModel({ original: originalModel, modified: model })
    }
  }
  const setDiffMode = (nextMode: boolean) => {
    if (nextMode) {
      if (!model || baselineContent === undefined) return
      ensureOriginalModel(baselineContent, destination.path)
      diffMode = true
      codeContainer.hidden = true
      diffContainer.hidden = false
      ensureDiffEditor()
      diffEditor?.layout()
    } else {
      diffMode = false
      diffContainer.hidden = true
      codeContainer.hidden = false
      editor?.layout()
    }
    reveal()
  }
  diffToggle.addEventListener('click', () => {
    if (baselineContent === undefined) return
    setDiffMode(!diffMode)
  })
  monaco.editor.defineTheme('fluxagent-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: '', foreground: 'e2e4e9' },
      { token: 'comment', foreground: '6e7686', fontStyle: 'italic' },
      { token: 'keyword', foreground: '83d6c5' },
      { token: 'operator', foreground: '949da9' },
      { token: 'delimiter', foreground: '8b93a1' },
      { token: 'string', foreground: 'e394dc' },
      { token: 'string.key.json', foreground: 'aa9bf5' },
      { token: 'string.value.json', foreground: 'e394dc' },
      { token: 'regexp', foreground: 'e394dc' },
      { token: 'number', foreground: 'ebc88d' },
      { token: 'constant', foreground: '82d2ce' },
      { token: 'type', foreground: '87c3ff' },
      { token: 'type.identifier', foreground: '87c3ff' },
      { token: 'tag', foreground: '87c3ff' },
      { token: 'attribute.name', foreground: 'aaa0fa' },
      { token: 'attribute.value', foreground: 'e394dc' },
      { token: 'function', foreground: 'efb080' },
      { token: 'identifier', foreground: 'e2e4e9' },
    ],
    colors: {
      'editor.background': '#17181c',
      'editor.foreground': '#e2e4e9',
      'editorGutter.background': '#17181c',
      'editorLineNumber.foreground': '#5c6270',
      'editorLineNumber.activeForeground': '#c4c8d0',
      'editor.lineHighlightBackground': '#1d1f24',
      'editor.selectionBackground': '#264f7866',
      'editorCursor.foreground': '#eceef2',
      'editorIndentGuide.background1': '#ffffff12',
      'editorIndentGuide.activeBackground1': '#ffffff26',
      'diffEditor.insertedTextBackground': '#2ea04326',
      'diffEditor.insertedLineBackground': '#2ea0431a',
      'diffEditor.removedTextBackground': '#f8514926',
      'diffEditor.removedLineBackground': '#f851491a',
      'diffEditor.diagonalFill': '#ffffff0a',
    },
  })
  monaco.editor.defineTheme('fluxagent-light', {
    base: 'vs',
    inherit: true,
    rules: [
      { token: '', foreground: '1f2328' },
      { token: 'comment', foreground: '6e7781', fontStyle: 'italic' },
      { token: 'keyword', foreground: 'cf222e' },
      { token: 'operator', foreground: '57606a' },
      { token: 'delimiter', foreground: '57606a' },
      { token: 'string', foreground: '0a3069' },
      { token: 'string.key.json', foreground: '116329' },
      { token: 'string.value.json', foreground: '0a3069' },
      { token: 'regexp', foreground: '116329' },
      { token: 'number', foreground: '0550ae' },
      { token: 'constant', foreground: '0550ae' },
      { token: 'type', foreground: '953800' },
      { token: 'type.identifier', foreground: '953800' },
      { token: 'tag', foreground: '116329' },
      { token: 'attribute.name', foreground: '0550ae' },
      { token: 'attribute.value', foreground: '0a3069' },
      { token: 'function', foreground: '7c3aed' },
      { token: 'identifier', foreground: '1f2328' },
    ],
    colors: {
      'editor.background': '#ffffff',
      'editor.foreground': '#1f2328',
      'editorGutter.background': '#ffffff',
      'editorLineNumber.foreground': '#8c959f',
      'editorLineNumber.activeForeground': '#1f2328',
      'editor.lineHighlightBackground': '#f7f8fa',
      'editor.selectionBackground': '#0969da24',
      'editorCursor.foreground': '#181a1f',
      'editorIndentGuide.background1': '#11131812',
      'editorIndentGuide.activeBackground1': '#11131828',
      'diffEditor.insertedTextBackground': '#2da44e24',
      'diffEditor.insertedLineBackground': '#dafbe180',
      'diffEditor.removedTextBackground': '#cf222e24',
      'diffEditor.removedLineBackground': '#ffebe980',
      'diffEditor.diagonalFill': '#1113180a',
    },
  })
  const applyTheme = () => monaco.editor.setTheme(documentElementTheme())
  const closePopup = (event: MouseEvent) => { if (!toolbar.contains(event.target as Node) && !popup.contains(event.target as Node)) popup.hidden = true }
  window.document.addEventListener('click', closePopup)
  const themeObserver = new MutationObserver(applyTheme)
  themeObserver.observe(window.document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  applyTheme()

  const applyRevealDiff = (originalContent: string, modifiedContent: string, nextTarget: RetrievalFileTarget) => {
    destination = nextTarget
    baselineContent = originalContent
    setBreadcrumbs(nextTarget.path)
    ensureCodeEditor(modifiedContent, nextTarget.path)
    ensureOriginalModel(originalContent, nextTarget.path)
    setDiffMode(true)
    updateDirty()
  }

  const load = async () => {
    if (loading || saving) return
    loading = true
    save.disabled = true
    reload.disabled = true
    syncDiffToggle()
    footer.textContent = t('editor.reading')
    try {
      const next = await bridge.readWorkspaceTextFile(target.path)
      if (disposed) { void bridge.closeWorkspaceTextFile(next.id); return }
      if (openedDocument) void bridge.closeWorkspaceTextFile(openedDocument.id)
      openedDocument = next
      if (pendingRevealDiff) {
        const queued = pendingRevealDiff
        pendingRevealDiff = undefined
        applyRevealDiff(queued.originalContent, queued.modifiedContent, queued.target)
      } else {
        baselineContent = next.content
        setBreadcrumbs(next.path)
        ensureCodeEditor(next.content, next.path)
        ensureOriginalModel(next.content, next.path)
        updateDirty()
        reveal()
      }
    } catch (error) { updateStatus((error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')) }
    finally { loading = false; reload.disabled = saving; save.disabled = !openedDocument || !dirty || saving; syncDiffToggle() }
  }
  const persist = async () => {
    if (!openedDocument || !model || saving || loading || !dirty) return
    saving = true
    const content = model.getValue(monaco.editor.EndOfLinePreference.TextDefined, true)
    const opened = openedDocument
    updateStatus()
    save.textContent = t('editor.saving')
    try {
      const next = await bridge.saveWorkspaceTextFile(opened.id, content, opened.revision)
      if (disposed) return
      openedDocument = next
      baselineContent = next.content
      if (originalModel) originalModel.setValue(next.content)
      updateDirty()
    } catch (error) { if (!disposed) updateStatus((error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')) }
    finally { saving = false; save.textContent = t('editor.save'); save.disabled = !dirty; reload.disabled = false; syncDiffToggle() }
  }
  save.addEventListener('click', () => { void persist() })
  reload.addEventListener('click', () => {
    if (dirty && !window.confirm(t('editor.reloadConfirm'))) return
    pendingRevealDiff = undefined
    void load()
  })
  void load()
  return {
    element,
    get dirty() { return dirty },
    reveal(next) { destination = next; reveal() },
    revealDiff(originalContent, modifiedContent, nextTarget) {
      if (disposed) return
      if (loading) pendingRevealDiff = { originalContent, modifiedContent, target: nextTarget }
      applyRevealDiff(originalContent, modifiedContent, nextTarget)
    },
    dispose() {
      disposed = true
      window.document.removeEventListener('click', closePopup)
      themeObserver.disconnect()
      contentSubscription?.dispose()
      positionSubscription?.dispose()
      diffPositionSubscription?.dispose()
      diffEditor?.dispose()
      editor?.dispose()
      originalModel?.dispose()
      model?.dispose()
      if (openedDocument) void bridge.closeWorkspaceTextFile(openedDocument.id)
    },
  }
}

function documentElementTheme(): string {
  return window.document.documentElement.dataset.theme === 'dark' ? 'fluxagent-dark' : 'fluxagent-light'
}
