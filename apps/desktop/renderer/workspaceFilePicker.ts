import type { WorkspaceDirectory } from '../workspaceTextFiles'
import { createFileIcon } from './fileIcons'
import { icon } from './workbenchIcons'
import { t } from '@fluxagent/i18n'

type Entry = WorkspaceDirectory['entries'][number]

export function createWorkspaceFilePicker(
  bridge: Pick<FluxAgentDesktopBridge, 'listWorkspaceDirectory'>,
  onOpen: (path: string) => void,
  initialDirectory = '.',
): HTMLElement {
  const host = document.createElement('section')
  host.className = 'workspace-file-picker'
  const heading = document.createElement('div')
  heading.className = 'file-picker-heading'
  const tree = document.createElement('div')
  tree.className = 'file-picker-list'
  tree.setAttribute('role', 'tree')
  tree.setAttribute('aria-label', t('workspacePicker.ariaLabel'))
  const status = document.createElement('p')
  status.className = 'file-picker-status'
  status.setAttribute('role', 'status')
  host.append(heading, tree, status)
  let focused: HTMLElement | undefined
  let selected: HTMLElement | undefined
  const selectRow = (row: HTMLElement) => {
    selected?.setAttribute('aria-selected', 'false')
    selected = row
    row.setAttribute('aria-selected', 'true')
  }
  const visibleRows = () => Array.from(tree.querySelectorAll<HTMLElement>('[role="treeitem"]'))
    .filter(row => !row.closest('[hidden]'))
  const focusRow = (row: HTMLElement) => {
    selectRow(row)
    if (focused) focused.tabIndex = -1
    focused = row
    row.tabIndex = 0
    row.focus({ preventScroll: true })
    row.scrollIntoView({ block: 'nearest' })
  }
  const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))
    .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
  const appendEntries = (directory: WorkspaceDirectory, parent: HTMLElement, ancestors: string[], depth: number) => {
    for (const entry of directory.entries) appendEntry(entry, parent, ancestors, depth)
    if (!directory.entries.length || directory.truncated) {
      const message = document.createElement('p')
      message.className = 'file-picker-status file-picker-child-status'
      message.textContent = directory.truncated ? t('workspacePicker.firstEntries') : t('workspacePicker.emptyFolder')
      parent.append(message)
    }
  }
  const appendEntry = (entry: Entry, parent: HTMLElement, ancestors: string[], depth: number) => {
    const node = document.createElement('div')
    node.className = 'file-picker-node'
    node.setAttribute('role', 'treeitem')
    node.setAttribute('aria-label', entry.name)
    node.setAttribute('aria-level', String(depth + 1))
    node.dataset.path = entry.path
    node.tabIndex = -1
    const row = document.createElement('div')
    row.className = 'file-picker-entry'
    row.title = entry.path
    const marker = document.createElement('span')
    marker.className = 'file-picker-chevron'
    marker.setAttribute('aria-hidden', 'true')
    if (entry.directory) marker.innerHTML = icon('chevron')
    row.append(marker)
    if (!entry.directory) row.append(createFileIcon(entry.path))
    const name = document.createElement('span')
    name.className = 'file-picker-name'
    name.textContent = entry.name
    row.append(name)
    node.append(row)
    parent.append(node)
    let children: HTMLElement | undefined
    let loaded = false
    let loading = false
    if (entry.directory) {
      node.setAttribute('aria-expanded', 'false')
      children = document.createElement('div')
      children.className = 'file-picker-children'
      children.setAttribute('role', 'group')
      children.hidden = true
      node.append(children)
    }
    const toggle = async () => {
      if (!children) return
      const expanded = node.getAttribute('aria-expanded') !== 'true'
      node.setAttribute('aria-expanded', String(expanded))
      children.hidden = !expanded
      if (!expanded || loaded || loading) return
      loading = true
      node.setAttribute('aria-busy', 'true')
      const message = document.createElement('p')
      message.className = 'file-picker-status file-picker-child-status'
      message.textContent = t('workspacePicker.loading')
      children.replaceChildren(message)
      try {
        const next = await bridge.listWorkspaceDirectory(entry.path)
        children.replaceChildren()
        if (ancestors.includes(next.path)) {
          message.textContent = t('workspacePicker.parentLink')
          children.append(message)
        } else appendEntries(next, children, [...ancestors, next.path], depth + 1)
        loaded = true
      } catch (error) { message.textContent = errorMessage(error) }
      finally { loading = false; node.removeAttribute('aria-busy') }
    }
    row.addEventListener('click', () => {
      focusRow(node)
      if (entry.directory) void toggle()
      else onOpen(entry.path)
    })
    node.addEventListener('keydown', event => {
      if (event.target !== node) return
      const rows = visibleRows()
      const index = rows.indexOf(node)
      let target: HTMLElement | undefined
      switch (event.key) {
        case 'ArrowDown': target = rows[index + 1]; break
        case 'ArrowUp': target = rows[index - 1]; break
        case 'Home': target = rows[0]; break
        case 'End': target = rows.at(-1); break
        case 'ArrowRight':
          if (entry.directory && node.getAttribute('aria-expanded') !== 'true') void toggle()
          else target = children?.querySelector<HTMLElement>('[role="treeitem"]') || undefined
          break
        case 'ArrowLeft':
          if (entry.directory && node.getAttribute('aria-expanded') === 'true') void toggle()
          else target = node.parentElement?.closest<HTMLElement>('[role="treeitem"]') || undefined
          break
        case 'Enter': case ' ': row.click(); break
        default: return
      }
      event.preventDefault()
      event.stopPropagation()
      if (target) focusRow(target)
    })
    node.addEventListener('focus', event => {
      if (event.target !== node) return
      selectRow(node)
      if (focused && focused !== node) focused.tabIndex = -1
      focused = node
      node.tabIndex = 0
    })
  }
  status.textContent = t('workspacePicker.loadingDirectory')
  void bridge.listWorkspaceDirectory(initialDirectory).then(directory => {
    heading.textContent = directory.path.split(/[\\/]/).at(-1) || directory.path
    heading.title = directory.path
    appendEntries(directory, tree, [directory.path], 0)
    const first = visibleRows()[0]
    if (first) { focused = first; first.tabIndex = 0 }
    status.textContent = ''
  }).catch(error => { status.textContent = errorMessage(error) })
  return host
}
