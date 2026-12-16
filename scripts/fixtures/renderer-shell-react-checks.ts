import { createWorkspaceTaskList, type WorkspaceTaskListModel } from '../../apps/desktop/renderer/workspaceTaskList'
import { createConversationNavigatorMarkers } from '../../apps/desktop/renderer/conversationNavigatorView'
import { conversationNavigatorDirectory } from '../../apps/desktop/renderer/conversationNavigator'
import type { TaskFlowNode, TaskFlowProjectionState } from '@fluxagent/presentation'

const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
function assert(value: unknown, message: string): asserts value { if (!value) throw new Error(message) }

export async function runRendererShellChecks(): Promise<string[]> {
  const host = document.createElement('aside'); document.body.append(host)
  const events: string[] = []
  const conversations = Array.from({ length: 8 }, (_, index) => ({ id: `task-${index}`, title: `Exact task ${index}`, titleSource: 'manual',
    turnCount: 2, updatedAt: index * 60_000, workspacePath: '/fixture' })) as WorkspaceTaskListModel['groups'][number]['conversations']
  let model: WorkspaceTaskListModel = { groups: [{ key: 'fixture', projectId: 'project', name: 'Fixture workspace', path: '/fixture', containsCurrent: true, conversations }],
    runtimes: new Map(), currentId: 'task-0', query: '', expanded: { fixture: true }, showAll: new Set() }
  let list: ReturnType<typeof createWorkspaceTaskList>
  const actions: Parameters<typeof createWorkspaceTaskList>[1] = {
    icon: name => `<svg aria-hidden="true" data-fixture-icon="${name}"></svg>`, time: () => 'fixture time',
    switchConversation: id => { events.push(`switch:${id}`) }, renameConversation: item => { events.push(`rename:${item.id}`) },
    deleteConversation: item => { events.push(`delete:${item.id}`) }, createConversation: group => { events.push(`create:${group.key}`) },
    workspaceMenu: group => [{ label: 'First exact menu action', glyph: 'folder', run: () => { events.push(`first:${group.key}`) } },
      { label: 'Second exact menu action', glyph: 'edit', run: () => { events.push(`second:${group.key}`) } }],
    removeWorkspace: group => { events.push(`remove:${group.key}`) },
    expand: (key, expanded) => { model = { ...model, expanded: { ...model.expanded, [key]: expanded } }; list.render(model) },
    overflow: (key, expanded) => { const showAll = new Set(model.showAll); if (expanded) showAll.add(key); else showAll.delete(key); model = { ...model, showAll }; list.render(model) },
    move: (source, target, after) => { events.push(`move:${source}:${target}:${after}`) }, error: error => { throw error }, layout() {},
  }
  list = createWorkspaceTaskList(host, actions); list.render(model)
  assert(host.querySelectorAll('[data-conversation-id]').length === 5, 'React task list did not mount its initial five-task page')
  const first = host.querySelector<HTMLButtonElement>('[data-conversation-id="task-0"]')!
  first.focus(); list.render({ ...model, currentId: 'task-1' })
  assert(host.querySelector('[data-conversation-id="task-0"]') === first && document.activeElement === first, 'Task-list update replaced a focused task')
  host.querySelector<HTMLButtonElement>('.workspace-task-overflow')!.click()
  assert(host.querySelectorAll('[data-conversation-id]').length === 8, 'Task-list overflow did not reveal every task')
  host.querySelector<HTMLButtonElement>('[data-conversation-id="task-7"]')!.click()
  host.querySelector<HTMLButtonElement>('.workspace-task-group-create')!.click()
  assert(events.includes('switch:task-7') && events.includes('create:fixture'), 'Task-list actions lost exact task/workspace identity')
  const toggle = host.querySelector<HTMLButtonElement>('.workspace-task-group-toggle')!
  toggle.click()
  const collapsedGroup = host.querySelector<HTMLElement>('.workspace-task-group-conversations')!
  assert(toggle.getAttribute('aria-expanded') === 'false' && collapsedGroup.getAttribute('aria-hidden') === 'true' && collapsedGroup.inert, 'Closing task group remained accessible or interactive')
  await new Promise(resolve => setTimeout(resolve, 320))
  assert(!host.querySelector('[data-conversation-id]'), 'Collapsed task group retained task controls after its animation')
  toggle.click()
  const anchor = host.querySelector<HTMLButtonElement>('.workspace-task-group-more')!
  anchor.click(); await frame()
  const menu = document.querySelector<HTMLElement>('[role="menu"]')!
  assert(menu && menu.querySelectorAll('button').length === 2 && document.activeElement === menu.querySelector('button'), 'Workspace menu did not mount its exact actions or focus the first action')
  menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  assert(document.activeElement === menu.querySelectorAll('button')[1], 'Workspace menu arrow navigation lost keyboard focus')
  menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await frame()
  assert(!document.querySelector('[role="menu"]') && document.activeElement === anchor, 'Workspace menu Escape did not close and restore its trigger')
  anchor.click(); await frame(); document.querySelectorAll<HTMLButtonElement>('[role="menu"] button')[1].click(); await frame()
  assert(events.filter(value => value === 'second:fixture').length === 1 && !document.querySelector('[role="menu"]'), 'Workspace menu action did not run exactly once and close')
  list.dispose()
  assert(!host.childElementCount && !document.querySelector('[role="menu"]'), 'Task-list disposal retained rows or a portal menu')
  host.remove()

  const navHost = document.createElement('div'); document.body.append(navHost)
  const nodes: Record<string, TaskFlowNode> = {}, order: string[] = []
  for (let index = 0; index < 100; index++) {
    for (const kind of ['input', 'answer'] as const) {
      const id = `${kind}-${index}`
      nodes[id] = { id, kind, ordinal: order.length, phase: kind === 'input' ? 'control' : 'delivery', status: 'completed', settled: true,
        content: `${kind} content ${index}`, turnId: `turn-${id}`, createdAt: index, updatedAt: index }
      order.push(id)
    }
  }
  const flow: TaskFlowProjectionState = { conversationId: 'directory', source: 'work', revision: 1, lastSeq: order.length, sequenceGaps: [], nodes, order }
  const directory = conversationNavigatorDirectory(flow)
  assert(directory.length === 100 && directory[99].answerNodeId === 'answer-99', 'Navigation directory omitted facts outside the transcript DOM')
  const jumps: number[] = [], previews: (number | undefined)[] = [], bindings = new Map<number, HTMLButtonElement>()
  const navigator = createConversationNavigatorMarkers(navHost, { bind(index, button) { if (button) bindings.set(index, button); else bindings.delete(index) },
    jump: index => { jumps.push(index) }, preview: index => { previews.push(index) }, interacting: () => false })
  navigator.render(directory, new Set([99]))
  const last = navHost.querySelector<HTMLButtonElement>('[data-navigator-index="99"]')!
  assert(navHost.querySelectorAll('button').length === 100 && last.getAttribute('aria-setsize') === '100' && last.getAttribute('aria-current') === 'true', 'React navigation did not expose the complete accessible directory')
  last.click(); last.focus()
  // showInactive preserves the user's foreground app, so explicitly deliver the
  // native focus event as well as checking the real document selection.
  last.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
  navigator.render(directory, new Set([50]), 50)
  assert(jumps[0] === 99 && previews.includes(99) && navHost.querySelector('[data-navigator-index="99"]') === last && document.activeElement === last, 'Navigation update lost exact target, preview or marker focus: ' + JSON.stringify({ jumps, previews, same: navHost.querySelector('[data-navigator-index="99"]') === last, focused: document.activeElement?.outerHTML.slice(0, 300) }))
  navigator.dispose()
  assert(!navHost.childElementCount && bindings.size === 0, 'Navigation disposal retained marker DOM or refs')
  navHost.remove()
  return ['React task list: bounded initial tasks, full overflow, exact actions, focus and collapse',
    'React workspace menu: exact actions, keyboard navigation, Escape focus restoration and portal cleanup',
    'React navigation: complete fact-derived directory, exact offscreen target, stable marker focus and disposal']
}
