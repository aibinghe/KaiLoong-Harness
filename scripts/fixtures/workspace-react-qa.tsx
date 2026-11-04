import { createWorkspaceTaskList, type WorkspaceTaskListModel } from '../../apps/desktop/renderer/workspaceTaskList'
import { icon } from '../../apps/desktop/renderer/workbenchIcons'
import type { WorkspaceConversationGroup } from '../../apps/desktop/renderer/workspaceConversationProjection'

type FolderState = { expanded: boolean; closedOpacity: number; openOpacity: number; width: number; height: number; visibleIcon: string | undefined; closedGeometry: string; openGeometry: string }
type MotionSample = { elapsed: number; height: number; rows: number; hidden: string | null; inert: boolean; folder: FolderState }
function folderState(toggle: HTMLElement): FolderState {
  const closed = toggle.querySelector<SVGSVGElement>('.workspace-folder-closed')!
  const opened = toggle.querySelector<SVGSVGElement>('.workspace-folder-open')!
  const expanded = toggle.getAttribute('aria-expanded') === 'true', visible = expanded ? opened : closed
  const bounds = visible.getBoundingClientRect()
  return { expanded, closedOpacity: Number(getComputedStyle(closed).opacity), openOpacity: Number(getComputedStyle(opened).opacity),
    width: bounds.width, height: bounds.height, visibleIcon: visible.dataset.fluxIcon, closedGeometry: closed.innerHTML, openGeometry: opened.innerHTML }
}
async function run() {
  const checks: string[] = [], motions: { name: string; samples: MotionSample[] }[] = []
  const assert = (value: unknown, label: string) => { if (!value) throw new Error(label); checks.push(label) }
  const frame = () => new Promise<number>(resolve => requestAnimationFrame(resolve))
  const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  document.documentElement.dataset.theme = 'dark'
  document.documentElement.dataset.cornerStyle = 'rounded'
  const host = document.createElement('aside'); host.className = 'sidebar'; host.style.cssText = 'width:320px;min-height:600px;padding-top:24px'
  ;(document.querySelector('#transcript') || document.body).append(host)
  const conversations = Array.from({ length: 50 }, (_, index) => ({ id: `task-${index}`, title: `Task ${index}`, titleSource: 'generated' as const,
    workspacePath: '/fixture', createdAt: 1, updatedAt: 1000, mode: 'code', model: 'fixture', provider: 'fixture', turnCount: 2 }))
  const group: WorkspaceConversationGroup = { key: 'project', projectId: 'project', name: 'Project', path: '/fixture', containsCurrent: true, conversations }
  let model: WorkspaceTaskListModel = { groups: [group], currentId: 'task-0', query: '', expanded: { project: true }, showAll: new Set(), runtimes: new Map() }
  let selected = '', renamed = false, errors = 0
  const actions: Parameters<typeof createWorkspaceTaskList>[1] = { icon, time: () => 'now', switchConversation: id => { selected = id },
    renameConversation: () => { renamed = true }, deleteConversation: () => {}, createConversation: () => {}, removeWorkspace: () => {},
    workspaceMenu: () => [{ label: 'Rename', glyph: 'edit', run: () => { renamed = true } }],
    expand(key, expanded) { model = { ...model, expanded: { ...model.expanded, [key]: expanded } }; list.render(model) },
    overflow(key, expanded) { model = { ...model, showAll: expanded ? new Set([key]) : new Set() }; list.render(model) },
    move() {}, error() { errors++ }, layout() {},
  }
  const list = createWorkspaceTaskList(host, actions)
  const element = (selector: string) => host.querySelector<HTMLElement>(selector)!
  const click = (selector: string) => element(selector).click()
  const measure = (target: HTMLElement, start: number): MotionSample => ({ elapsed: performance.now() - start, height: target.getBoundingClientRect().height,
    rows: target.querySelectorAll('.conversation-row').length, hidden: target.getAttribute('aria-hidden'), inert: target.inert,
    folder: folderState(element('.workspace-task-group-toggle')) })
  const sample = async (name: string, selector: string, action: () => void, duration = 380) => {
    const target = element(selector), start = performance.now(), samples = [measure(target, start)]
    action(); samples.push(measure(target, start))
    while (performance.now() - start < duration) { await frame(); samples.push(measure(target, start)) }
    motions.push({ name, samples }); return samples
  }
  const checkMotion = (samples: MotionSample[], direction: 'open' | 'close', label: string) => {
    const first = samples[0].height, last = samples.at(-1)!.height
    assert(direction === 'open' ? last > first + 30 : first > last + 30, `${label}: height reaches the requested state`)
    if (reduced) {
      const low = Math.min(first, last), high = Math.max(first, last)
      assert(samples.slice(2).every(item => item.height <= low + 1 || item.height >= high - 1)
        && Math.abs(samples[3].height - last) < 1, `${label}: reduced motion skips intermediate heights and settles within two animation frames`)
      return
    }
    const low = Math.min(first, last), high = Math.max(first, last)
    const intermediate = samples.slice(1, -1).filter(item => item.height > low + 1 && item.height < high - 1)
    assert(new Set(intermediate.map(item => Math.round(item.height * 10))).size >= 2, `${label}: multiple painted intermediate heights prevent an instant jump`)
    assert(samples.slice(1).every((item, index) => direction === 'open' ? item.height + 2 >= samples[index].height : item.height - 2 <= samples[index].height), `${label}: painted height changes continuously in the requested direction`)
  }
  const groupSelector = '.workspace-task-group-conversations', overflowSelector = '.workspace-task-overflow-items'
  const assertFolder = (expanded: boolean, label: string) => {
    const state = folderState(element('.workspace-task-group-toggle'))
    assert(state.expanded === expanded && (expanded ? state.openOpacity > .99 && state.closedOpacity < .01 : state.closedOpacity > .99 && state.openOpacity < .01), `${label}: aria-expanded and the visible folder SVG agree`)
    assert(state.visibleIcon === (expanded ? 'folderOpen' : 'folder') && Math.abs(state.width - 16) < .1 && Math.abs(state.height - 16) < .1,
      `${label}: the correct folder glyph renders at the production 16px size`)
    assert(state.closedGeometry !== state.openGeometry, `${label}: closed and open use distinct vector geometry`)
    return state
  }
  list.render(model); await frame(); await frame()
  assert(host.querySelectorAll('.conversation-row').length === 5, 'collapsed overflow mounts only five task rows')
  const folder = element('.workspace-task-group-toggle > .icon-workspace').getBoundingClientRect()
  assert(Math.round(folder.width) === 16 && Math.round(folder.height) === 16, 'workspace icon retains its original 16px layout and direct-child styling')
  assertFolder(true, 'initial expanded workspace')
  assert(document.querySelectorAll('.conversation-menu').length === 0, 'closed menus do not mount per-row menu trees')
  const current = host.querySelector<HTMLButtonElement>('[data-conversation-id="task-0"]')!
  current.focus(); list.render({ ...model, groups: [{ ...group, conversations: group.conversations.map(item => ({ ...item })) }] })
  assert(host.querySelector('[data-conversation-id="task-0"]') === current && document.activeElement === current, 'equivalent metadata keeps row identity and keyboard focus')
  current.click(); assert(selected === 'task-0', 'row selection uses the product callback')

  const closingGroup = await sample('workspace-close', groupSelector, () => click('.workspace-task-group-toggle'))
  assert(closingGroup[1].hidden === 'true' && closingGroup[1].inert, 'workspace becomes inaccessible and inert at the start of closing')
  checkMotion(closingGroup, 'close', 'workspace closing')
  assert(reduced || closingGroup[1].rows === 5, 'workspace retains task content while the close animation runs')
  assert(host.querySelectorAll('.conversation-row').length === 0, 'closing workspace releases hidden task rows after the animation')
  assertFolder(false, 'settled closed workspace')
  const openingGroup = await sample('workspace-open', groupSelector, () => click('.workspace-task-group-toggle'))
  checkMotion(openingGroup, 'open', 'workspace opening')
  assert(element(groupSelector).getAttribute('aria-hidden') === 'false' && !element(groupSelector).inert, 'opened workspace is accessible and interactive')
  assertFolder(true, 'settled reopened workspace')

  const openingOverflow = await sample('overflow-open', overflowSelector, () => click('.workspace-task-overflow'))
  checkMotion(openingOverflow, 'open', 'overflow opening')
  assert(host.querySelectorAll('.conversation-row').length === 50, 'show more reveals every task')
  const closingOverflow = await sample('overflow-close', overflowSelector, () => click('.workspace-task-overflow'))
  assert(closingOverflow[1].hidden === 'true' && closingOverflow[1].inert, 'overflow becomes inaccessible and inert at the start of closing')
  assert(reduced || closingOverflow[1].rows === 45, 'overflow retains hidden page rows while its close animation runs')
  checkMotion(closingOverflow, 'close', 'overflow closing')
  assert(host.querySelectorAll('.conversation-row').length === 5, 'closing overflow releases hidden task rows after the animation')

  const rapidGroupRow = host.querySelector('[data-conversation-id="task-0"]')
  await sample('workspace-close-reversed', groupSelector, () => click('.workspace-task-group-toggle'), 80)
  await sample('workspace-reopen-after-reversal', groupSelector, () => click('.workspace-task-group-toggle'))
  await pause(80)
  assert(host.querySelectorAll('.conversation-row').length === 5 && element(groupSelector).getBoundingClientRect().height > 100, 'rapid workspace reversal cancels stale close cleanup and finishes open')
  assert(reduced || host.querySelector('[data-conversation-id="task-0"]') === rapidGroupRow, 'rapid workspace reversal retains existing task row identity')
  assertFolder(true, 'rapid close then reopen')
  await sample('workspace-close-before-open-reversal', groupSelector, () => click('.workspace-task-group-toggle'))
  await sample('workspace-open-reversed', groupSelector, () => click('.workspace-task-group-toggle'), 80)
  await sample('workspace-reclose-after-reversal', groupSelector, () => click('.workspace-task-group-toggle'))
  assert(host.querySelectorAll('.conversation-row').length === 0, 'rapid open then close releases the task tree in the final closed state')
  assertFolder(false, 'rapid open then close')
  await sample('workspace-open-after-both-reversals', groupSelector, () => click('.workspace-task-group-toggle'))
  assertFolder(true, 'workspace restored after rapid reversals')
  await sample('overflow-open-for-reversal', overflowSelector, () => click('.workspace-task-overflow'))
  const rapidOverflowRow = host.querySelector('[data-conversation-id="task-49"]')
  await sample('overflow-close-reversed', overflowSelector, () => click('.workspace-task-overflow'), 80)
  await sample('overflow-reopen-after-reversal', overflowSelector, () => click('.workspace-task-overflow'))
  await pause(80)
  assert(host.querySelectorAll('.conversation-row').length === 50 && element(overflowSelector).getBoundingClientRect().height > 100, 'rapid overflow reversal cancels stale close cleanup and finishes open')
  assert(reduced || host.querySelector('[data-conversation-id="task-49"]') === rapidOverflowRow, 'rapid overflow reversal retains existing hidden page row identity')
  host.querySelector<HTMLButtonElement>('[data-conversation-id="task-49"]')!.click()
  assert(selected === 'task-49', 'a task revealed after rapid reversal keeps its exact selection callback')
  await sample('overflow-final-close', overflowSelector, () => click('.workspace-task-overflow'))

  const more = host.querySelector<HTMLButtonElement>('.workspace-task-group-more')!
  more.click(); await frame()
  assert(document.querySelectorAll('.conversation-menu').length === 1 && more.getAttribute('aria-expanded') === 'true', 'one React portal menu opens on demand')
  document.querySelector<HTMLButtonElement>('.conversation-menu button')!.click(); await frame()
  assert(renamed && !document.querySelector('.conversation-menu') && document.activeElement === more, 'menu action releases portal and restores trigger focus')
  assert(errors === 0, 'actions finish without asynchronous errors')
  list.dispose(); await frame()
  assert(host.childNodes.length === 0 && !document.querySelector('.conversation-menu'), 'unmount clears task tree and portals')
  // Leave a fresh, bounded sidebar for the isolated runner's screenshot.
  model = { ...model, expanded: { project: true }, showAll: new Set() }
  const preview = createWorkspaceTaskList(host, actions); preview.render(model); await frame(); await frame()
  let originalPreviewDisposed = false
  let comparisonLists: ReturnType<typeof createWorkspaceTaskList>[] = []
  ;(window as unknown as { workspaceFolderQa: { comparison(theme: 'light' | 'dark'): Promise<unknown> } }).workspaceFolderQa = {
    async comparison(theme) {
      if (!originalPreviewDisposed) { preview.dispose(); originalPreviewDisposed = true }
      comparisonLists.forEach(list => list.dispose()); comparisonLists = []
      document.documentElement.dataset.theme = theme
      document.documentElement.style.colorScheme = theme
      const figure = document.createElement('section')
      figure.id = 'workspace-folder-comparison'
      figure.style.cssText = 'display:grid;grid-template-columns:repeat(2,300px);gap:24px;width:max-content;padding:24px;background:var(--surface);color:var(--text)'
      const rendered: { label: string; host: HTMLElement; actions: number }[] = []
      for (const expanded of [false, true]) {
        const label = expanded ? '展开' : '收起', key = expanded ? 'preview-open' : 'preview-closed'
        const column = document.createElement('article')
        const heading = document.createElement('h2'); heading.textContent = label; heading.style.cssText = 'font:500 13px/1.5 var(--font-ui);margin:0 0 12px;color:var(--muted)'
        const sidebar = document.createElement('aside'); sidebar.className = 'sidebar'
        sidebar.style.cssText = 'width:300px;height:270px;min-height:270px;padding:12px 8px;border:1px solid var(--line);border-radius:var(--radius-overlay)'
        column.append(heading, sidebar); figure.append(column)
        const entry = { label, host: sidebar, actions: 0 }; rendered.push(entry)
        let previewModel: WorkspaceTaskListModel = { ...model, groups: [{ ...group, key, name: 'FluxAgent 工作区', conversations: group.conversations.slice(0, 3) }],
          expanded: { [key]: !expanded }, showAll: new Set() }
        const controller = createWorkspaceTaskList(sidebar, { ...actions,
          expand(groupKey, next) { entry.actions++; previewModel = { ...previewModel, expanded: { ...previewModel.expanded, [groupKey]: next } }; controller.render(previewModel) },
        })
        comparisonLists.push(controller); controller.render(previewModel)
      }
      ;(document.querySelector('#transcript') || document.body).replaceChildren(figure)
      await frame(); await frame()
      // Use each real task-list toggle to reach its photographed state.
      rendered.forEach(entry => entry.host.querySelector<HTMLButtonElement>('.workspace-task-group-toggle')!.click())
      await pause(360); await frame(); await frame()
      const states = rendered.map(entry => ({ label: entry.label, actions: entry.actions, ...folderState(entry.host.querySelector<HTMLElement>('.workspace-task-group-toggle')!) }))
      const bounds = figure.getBoundingClientRect()
      return { theme, states, bounds: { x: Math.floor(bounds.x), y: Math.floor(bounds.y), width: Math.ceil(bounds.width), height: Math.ceil(bounds.height) } }
    },
  }
  return { ok: true, reducedMotion: reduced, checks, motions }
}
;(window as unknown as { qaResult: Promise<unknown> }).qaResult = run()
