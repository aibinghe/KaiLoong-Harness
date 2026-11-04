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
import { formatNumber, t } from '@fluxagent/i18n'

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
  dispose(): void
}

export function createFileEditorPanel(
  target: RetrievalFileTarget,
  bridge: Pick<FluxAgentDesktopBridge, 'readWorkspaceTextFile' | 'saveWorkspaceTextFile' | 'closeWorkspaceTextFile' | 'listWorkspaceDirectory' | 'openWorkspaceTextFileExternal' | 'revealWorkspaceTextFile'>,
  onDirtyChange: (dirty: boolean) => void,
  onOpenFile: (path: string) => void,
  workspacePath: string,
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
    const parts = filePath.slice(workspacePath.length).split(/[\\/]/).filter(Boolean)
    const names = [workspacePath.split(/[\\/]/).at(-1) || workspacePath, ...parts]
    names.forEach((name, index) => {
      if (index) { const separator = document.createElement('span'); separator.textContent = '›'; path.append(separator) }
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = name
      button.title = filePath
      const folder = [workspacePath, ...parts.slice(0, Math.min(index, parts.length - 1))].join('/')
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
  toolbar.append(path, revealFile, external, reload, save)
  const surface = document.createElement('div')
  surface.className = 'file-editor-surface'
  surface.setAttribute('aria-label', `${t('editor.label')} ${target.path}`)
  const footer = document.createElement('div')
  footer.className = 'file-editor-status'
  footer.setAttribute('role', 'status')
  footer.textContent = t('editor.reading')
  element.append(toolbar, popup, surface, footer)
  let openedDocument: WorkspaceTextDocument | undefined
  let editor: monaco.editor.IStandaloneCodeEditor | undefined
  let model: monaco.editor.ITextModel | undefined
  let disposed = false
  let saving = false
  let loading = false
  let dirty = false
  let destination = target
  let contentSubscription: monaco.IDisposable | undefined
  let positionSubscription: monaco.IDisposable | undefined

  const updateStatus = (message?: string) => {
    save.disabled = !openedDocument || !dirty || saving || loading
    reload.disabled = saving || loading
    const position = editor?.getPosition()
    footer.textContent = message || `${dirty ? t('editor.unsaved') : t('editor.saved')}${position ? ` · ${t('editor.lineColumn', { line: formatNumber(position.lineNumber), column: formatNumber(position.column) })}` : ''} · ${model?.getLanguageId() || t('editor.textLanguage')}`
    footer.classList.toggle('error', Boolean(message))
  }
  const updateDirty = () => {
    const next = Boolean(model && openedDocument && model.getValue(monaco.editor.EndOfLinePreference.TextDefined, true) !== openedDocument.content)
    if (dirty !== next) { dirty = next; onDirtyChange(dirty) }
    updateStatus()
  }
  const reveal = () => {
    if (!editor || !model) return
    const line = Math.min(Math.max(1, destination.line || 1), model.getLineCount())
    const column = Math.min(Math.max(1, destination.column || 1), model.getLineMaxColumn(line))
    editor.setPosition({ lineNumber: line, column })
    editor.revealLineInCenter(line)
    editor.focus()
    updateStatus()
  }
  monaco.editor.defineTheme('fluxagent-dark', { base: 'vs-dark', inherit: true, rules: [], colors: { 'editor.background': '#181818', 'editorGutter.background': '#181818', 'editor.lineHighlightBackground': '#222222', 'editorCursor.foreground': '#4daafc' } })
  monaco.editor.defineTheme('fluxagent-light', { base: 'vs', inherit: true, rules: [], colors: { 'editor.background': '#fafafa', 'editorGutter.background': '#fafafa', 'editorCursor.foreground': '#1676d2' } })
  const applyTheme = () => monaco.editor.setTheme(documentElementTheme())
  const closePopup = (event: MouseEvent) => { if (!toolbar.contains(event.target as Node) && !popup.contains(event.target as Node)) popup.hidden = true }
  window.document.addEventListener('click', closePopup)
  const themeObserver = new MutationObserver(applyTheme)
  themeObserver.observe(window.document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  applyTheme()

  const load = async () => {
    if (loading || saving) return
    loading = true
    save.disabled = true
    reload.disabled = true
    footer.textContent = t('editor.reading')
    try {
      const next = await bridge.readWorkspaceTextFile(target.path)
      if (disposed) { void bridge.closeWorkspaceTextFile(next.id); return }
      if (openedDocument) void bridge.closeWorkspaceTextFile(openedDocument.id)
      openedDocument = next
      setBreadcrumbs(next.path)
      if (!model) {
        const name = next.path.split(/[\\/]/).at(-1) || next.path
        const extension = '.' + name.split('.').at(-1)
        const language = monaco.languages.getLanguages().find(item => item.filenames?.includes(name) || item.extensions?.includes(extension))?.id || 'plaintext'
        model = monaco.editor.createModel(next.content, language)
        editor = monaco.editor.create(surface, {
          model, automaticLayout: true, theme: documentElementTheme(),
          fontFamily: 'SFMono-Regular, Menlo, Consolas, monospace', fontSize: 13, lineHeight: 21,
          minimap: { enabled: false }, scrollBeyondLastLine: false, wordWrap: 'on',
          lineNumbers: 'on', renderLineHighlight: 'line', renderLineHighlightOnlyWhenFocus: true,
          cursorStyle: 'line', cursorWidth: 2, selectionHighlight: false, occurrencesHighlight: 'off',
          padding: { top: 12, bottom: 12 },
          accessibilitySupport: 'on', ariaLabel: t('editor.content', { name }),
        })
        contentSubscription = model.onDidChangeContent(updateDirty)
        positionSubscription = editor.onDidChangeCursorPosition(() => updateStatus())
        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => { void persist() })
      } else model.setValue(next.content)
      updateDirty()
      reveal()
    } catch (error) { updateStatus((error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')) }
    finally { loading = false; reload.disabled = saving; save.disabled = !openedDocument || !dirty || saving }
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
      updateDirty()
    } catch (error) { if (!disposed) updateStatus((error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')) }
    finally { saving = false; save.textContent = t('editor.save'); save.disabled = !dirty; reload.disabled = false }
  }
  save.addEventListener('click', () => { void persist() })
  reload.addEventListener('click', () => {
    if (dirty && !window.confirm(t('editor.reloadConfirm'))) return
    void load()
  })
  void load()
  return {
    element,
    get dirty() { return dirty },
    reveal(next) { destination = next; reveal() },
    dispose() {
      disposed = true
      window.document.removeEventListener('click', closePopup)
      themeObserver.disconnect()
      contentSubscription?.dispose()
      positionSubscription?.dispose()
      editor?.dispose()
      model?.dispose()
      if (openedDocument) void bridge.closeWorkspaceTextFile(openedDocument.id)
    },
  }
}

function documentElementTheme(): string {
  return window.document.documentElement.dataset.theme === 'dark' ? 'fluxagent-dark' : 'fluxagent-light'
}
