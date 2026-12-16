import type { WorkbenchSnapshot, WorkStep, WorkStepControlAction } from '@fluxagent/workbench'
import { contextUsageTokenCount } from '../contextUsageRecovery'
import {
  activeSiblingCount,
  orderedWorkSteps,
  presentWorkRun,
  selectWorkRun,
  workRunHistory,
  workRunStatusLabel,
  workStepDependencies,
} from './workExecutionPresentation'
import { describeRuntimeTask, runtimeTaskStatusLabel } from './runtimeTaskPresentation'
import { presentDesktopError } from './conversationRendering'
import { formatNumber, getLocale, t, type MessageKey } from '@fluxagent/i18n'
import { brandIcon } from '@fluxagent/renderer/brandIcons'

export interface WorkbenchPanelActions {
  compactContext(): Promise<void>
  refreshGit(): Promise<void>
  acknowledgeNotification(id: string): Promise<void>
  controlWorkStep(id: string, action: WorkStepControlAction): Promise<void>
  pauseRun(): Promise<void>
  resumeRun(): Promise<void>
  stopRun(): Promise<void>
  selectWorkRun(id: string): void
  stageGit(paths: string[]): Promise<void>
  unstageGit(paths: string[]): Promise<void>
  commitGit(message: string): Promise<void>
  createGitBranch(name: string): Promise<void>
  switchGitBranch(name: string): Promise<void>
  restoreGit(paths: string[]): Promise<void>
  pushGit(remote?: string, branch?: string, setUpstream?: boolean): Promise<void>
  readGitDiff(path: string, scope: 'working' | 'staged' | 'all'): Promise<string>
  confirm(title: string, message: string, danger?: boolean): Promise<boolean>
  prompt(title: string, message: string, initialValue?: string): Promise<string | null>
}

const expandedWorkStepIds = new Set<string>()
const selectedGitPaths = new Set<string>()
export const GIT_DIFF_VIEW_MODE_STORAGE_KEY = 'fluxagent.git.diffViewMode'
export type GitDiffViewMode = 'unified' | 'split'

function readSavedGitDiffViewMode(): GitDiffViewMode {
  try {
    return globalThis.localStorage?.getItem(GIT_DIFF_VIEW_MODE_STORAGE_KEY) === 'split' ? 'split' : 'unified'
  } catch {
    return 'unified'
  }
}

function writeSavedGitDiffViewMode(mode: GitDiffViewMode): void {
  try {
    globalThis.localStorage?.setItem(GIT_DIFF_VIEW_MODE_STORAGE_KEY, mode)
  } catch {
    // Ignore restricted storage environments.
  }
}

const gitDiffCache = new Map<string, string>()
const gitSnapshotFingerprints = new Map<string, string>()
const commitMessageDrafts = new Map<string, string>()
const lastClearedCommitTimestamps = new Map<string, number>()
const latestGitStates = new Map<string, WorkbenchSnapshot['git']>()
let expandedGitPath: string | null = null

export function resetGitPanelState(): void {
  gitDiffCache.clear()
  gitSnapshotFingerprints.clear()
  commitMessageDrafts.clear()
  lastClearedCommitTimestamps.clear()
  latestGitStates.clear()
  selectedGitPaths.clear()
  expandedGitPath = null
}

function gitWorkspaceScope(snapshot: WorkbenchSnapshot): string {
  return snapshot.workspace?.path?.trim() || 'default'
}

function gitDiffCacheKey(workspaceScope: string, diffScope: 'working' | 'staged' | 'all', filePath: string): string {
  return `${workspaceScope}\0${diffScope}\0${filePath}`
}

function clearGitDiffCacheForScope(workspaceScope: string): void {
  const prefix = `${workspaceScope}\0`
  for (const key of [...gitDiffCache.keys()]) {
    if (key.startsWith(prefix)) gitDiffCache.delete(key)
  }
}

function clearGitDiffCacheForPaths(workspaceScope: string, paths: Iterable<string>): void {
  for (const path of paths) {
    for (const diffScope of ['working', 'staged', 'all'] as const) {
      gitDiffCache.delete(gitDiffCacheKey(workspaceScope, diffScope, path))
    }
  }
}

function computeGitSnapshotFingerprint(workspaceScope: string, snapshot: WorkbenchSnapshot): string {
  const git = snapshot.git.snapshot
  if (!git) return `${workspaceScope}::none`
  const filesSignature = git.files
    .map(file => `${file.path}:${file.originalPath || ''}:${file.indexStatus}:${file.worktreeStatus}:${Number(file.staged)}:${Number(file.unstaged)}:${Number(file.untracked)}:${Number(file.conflicted)}`)
    .join('|')
  return `${workspaceScope}:${git.branch}:${git.head || ''}:${snapshot.git.updatedAt || 0}:${filesSignature}`
}
const gitBranchIcon = brandIcon('git')
const rightChevronIcon = brandIcon('chevron')
const gitAheadIcon = brandIcon('sendUp')
const gitBehindIcon = brandIcon('sendUp', { style: 'transform:rotate(180deg)' })

function gitFileStateIcon(state: 'conflicted' | 'untracked' | 'mixed' | 'staged' | 'modified'): string {
  const icons: Record<typeof state, string> = {
    conflicted: brandIcon('alert'),
    untracked: brandIcon('changeAdd'),
    mixed: brandIcon('changeModify'),
    staged: brandIcon('check'),
    modified: brandIcon('changeModify'),
  }
  return icons[state]
}

function formatCount(value: number): string {
  if (value < 1_000) return String(value)
  if (value < 1_000_000) return `${(value / 1_000).toFixed(value < 10_000 ? 1 : 0)}K`
  return `${(value / 1_000_000).toFixed(1)}M`
}

function section(title: string, count?: number): HTMLElement {
  const wrapper = document.createElement('section')
  wrapper.className = 'workbench-panel-section'
  const header = document.createElement('header')
  const label = document.createElement('strong')
  label.textContent = title
  header.append(label)
  if (count !== undefined) {
    const badge = document.createElement('span')
    badge.textContent = String(count)
    header.append(badge)
  }
  wrapper.append(header)
  return wrapper
}

function empty(text: string): HTMLElement {
  const note = document.createElement('p')
  note.className = 'panel-empty-note'
  note.textContent = text
  return note
}

function queuedInputs(snapshot: WorkbenchSnapshot) {
  const projection = snapshot.work.projection
  return projection.order
    .map(id => projection.nodes[id])
    .filter(node => node?.kind === 'input' && node.status === 'waiting' && !node.settled)
}

function statusLabel(status: string): string {
  const labels: Record<string, MessageKey> = {
    pending: 'panel.status.pending', in_progress: 'panel.status.in_progress', completed: 'panel.status.completed', succeeded: 'panel.status.completed',
    failed: 'panel.status.failed', starting: 'panel.status.starting', running: 'panel.status.running', stopping: 'panel.status.stopping',
    stopped: 'panel.status.stopped', interrupted: 'panel.status.interrupted', orphaned: 'panel.status.orphaned', exited: 'panel.status.exited',
    error: 'panel.status.error', ready: 'panel.status.ready', waiting: 'panel.status.waiting', blocked: 'panel.status.blocked',
    retrying: 'panel.status.retrying', partial: 'panel.status.partial', cancelled: 'panel.status.cancelled', skipped: 'panel.status.skipped',
    paused: 'panel.status.paused', unavailable: 'panel.status.unavailable',
  }
  return labels[status] ? t(labels[status]) : status
}

function workStepControls(step: WorkStep, actions: WorkbenchPanelActions): HTMLElement | null {
  const controls = document.createElement('span')
  controls.className = 'work-step-controls'
  const options: Array<{ action: WorkStepControlAction; label: string }> = []
  if (step.status === 'failed' || step.status === 'cancelled') options.push({ action: 'retry', label: t('common.retry') })
  if (step.status === 'pending' || step.status === 'ready' || step.status === 'blocked') options.push({ action: 'skip', label: t('panel.action.skip') })
  if (step.status === 'running' || step.status === 'waiting' || step.status === 'retrying') options.push({ action: 'cancel', label: t('common.cancel') })
  for (const option of options) {
    const button = document.createElement('button')
    button.textContent = option.label
    button.addEventListener('click', event => {
      event.stopPropagation()
      button.disabled = true
      void actions.controlWorkStep(step.id, option.action).finally(() => { button.disabled = false })
    })
    controls.append(button)
  }
  return controls.childElementCount > 0 ? controls : null
}

function renderRuntimeProcesses(snapshot: WorkbenchSnapshot): HTMLElement | null {
  const processes = snapshot.activity.runtimeTasks
    .filter(task => task.kind === 'shell' || task.kind === 'terminal')
    .map(task => ({ task, view: describeRuntimeTask(task) }))
    .filter(item => item.view !== null)
    .sort((left, right) => right.task.updatedAt - left.task.updatedAt)
  if (processes.length === 0) return null

  const list = section(t('panel.terminalProcesses'), processes.length)
  for (const { task, view } of processes) {
    if (!view) continue
    const row = document.createElement('div')
    row.className = `runtime-activity-row status-${task.status}`
    const marker = document.createElement('i')
    const copy = document.createElement('span')
    const title = document.createElement('strong')
    title.textContent = view.title
    const detail = document.createElement('small')
    detail.textContent = view.detail
    const status = document.createElement('b')
    status.textContent = runtimeTaskStatusLabel(task.status)
    copy.append(title, detail)
    row.append(marker, copy, status)
    list.append(row)
  }
  return list
}

function renderExecutionStep(
  step: WorkStep,
  run: WorkbenchSnapshot['activity']['execution']['runs'][number],
  actions: WorkbenchPanelActions,
  depth = 0,
): HTMLElement {
  const wrapper = document.createElement('div')
  wrapper.className = `work-step status-${step.status}`
  wrapper.style.setProperty('--work-step-depth', String(depth))
  const row = document.createElement('button')
  row.className = 'work-step-row'
  const marker = document.createElement('i')
  const copy = document.createElement('span')
  const title = document.createElement('strong')
  title.textContent = step.title
  const detail = document.createElement('small')
  const dependencies = workStepDependencies(step, run)
  const parallel = activeSiblingCount(step, run) > 1
  detail.textContent = [
    statusLabel(step.status),
    step.progress !== null ? `${Math.round(step.progress)}%` : '',
    parallel ? t('panel.parallel') : '',
    dependencies.unresolved.length > 0 ? t('panel.waitingFor', { items: new Intl.ListFormat(getLocale(), { style: 'long', type: 'conjunction' }).format(dependencies.unresolved.map(item => item.title)) }) : '',
  ]
    .filter(Boolean)
    .join(' · ')
  copy.append(title, detail)
  const disclosure = document.createElement('b')
  const hasDetails = Boolean(step.description || step.outcome || step.error || step.childIds.length || dependencies.all.length)
  disclosure.innerHTML = hasDetails ? (expandedWorkStepIds.has(step.id) ? brandIcon('chevronDown') : rightChevronIcon) : ''
  row.append(marker, copy, disclosure)
  row.addEventListener('click', () => {
    if (!hasDetails) return
    if (expandedWorkStepIds.has(step.id)) expandedWorkStepIds.delete(step.id)
    else expandedWorkStepIds.add(step.id)
    const host = wrapper.parentElement
    if (host) host.replaceChild(renderExecutionStep(step, run, actions, depth), wrapper)
  })
  wrapper.append(row)
  const controls = workStepControls(step, actions)
  if (controls) wrapper.append(controls)
  if (expandedWorkStepIds.has(step.id)) {
    const detailHost = document.createElement('div')
    detailHost.className = 'work-step-detail'
    if (step.description) {
      const description = document.createElement('p')
      description.textContent = step.description
      detailHost.append(description)
    }
    if (step.outcome || step.error) {
      const outcome = document.createElement('p')
      outcome.className = step.error ? 'work-step-error' : 'work-step-outcome'
      outcome.textContent = step.error || step.outcome || ''
      detailHost.append(outcome)
    }
    if (dependencies.all.length > 0) {
      const dependencyDetail = document.createElement('p')
      dependencyDetail.className = 'work-step-dependencies'
      dependencyDetail.textContent = t('panel.dependencies', { items: new Intl.ListFormat(getLocale(), { style: 'long', type: 'conjunction' }).format(dependencies.all.map(item => `${item.title} (${statusLabel(item.status)})`)) })
      detailHost.append(dependencyDetail)
    }
    for (const child of orderedWorkSteps(run, step.childIds)) detailHost.append(renderExecutionStep(child, run, actions, depth + 1))
    wrapper.append(detailHost)
  }
  return wrapper
}

export function renderActivityPanel(
  container: HTMLElement,
  snapshot: WorkbenchSnapshot,
  actions: WorkbenchPanelActions,
  selectedRunId?: string | null,
): void {
  container.replaceChildren()
  const execution = snapshot.activity.execution
  const run = selectWorkRun(execution, selectedRunId)
  const runtimeProcesses = renderRuntimeProcesses(snapshot)

  if (!run || run.presentation !== 'work') {
    if (runtimeProcesses) {
      container.append(runtimeProcesses)
      return
    }
    const blank = document.createElement('div')
    blank.className = 'work-execution-empty'
    blank.innerHTML = `<strong>${t('panel.emptyWork.title')}</strong><p>${t('panel.emptyWork.body')}</p>`
    container.append(blank)
    return
  }

  const history = workRunHistory(execution)
  if (history.length > 1) {
    const navigation = document.createElement('label')
    navigation.className = 'work-run-history'
    const copy = document.createElement('span')
    const selectedIndex = history.findIndex(item => item.id === run.id)
  copy.textContent = t('panel.workHistory', { current: formatNumber(selectedIndex + 1), total: formatNumber(history.length) })
    const selector = document.createElement('select')
  selector.setAttribute('aria-label', t('panel.selectHistory'))
    for (const [index, item] of history.entries()) {
      const option = document.createElement('option')
      option.value = item.id
      option.textContent = t('panel.historyRun', { index: formatNumber(index + 1), status: workRunStatusLabel(item.status) })
      option.selected = item.id === run.id
      selector.append(option)
    }
    selector.addEventListener('change', () => actions.selectWorkRun(selector.value))
    navigation.append(copy, selector)
    container.append(navigation)
  }

  const header = document.createElement('header')
  header.className = `work-run-header status-${run.status}`
  const presentation = presentWorkRun(run)
  const copy = document.createElement('span')
  const title = document.createElement('strong')
  title.textContent = presentation.statusLabel
  const meta = document.createElement('small')
  meta.textContent = [
    !presentation.terminal && presentation.currentStep ? presentation.currentStep.title : '',
    presentation.detail,
    presentation.duration,
  ]
    .filter(Boolean)
    .join(' · ')
  copy.append(title, meta)
  const runControls = document.createElement('span')
  runControls.className = 'work-run-controls'
  const isCurrentRun = run.id === execution.currentRunId
  if (isCurrentRun && (run.status === 'running' || run.status === 'waiting')) {
    const pause = document.createElement('button')
    pause.textContent = t('panel.pause')
    pause.addEventListener('click', () => void actions.pauseRun())
    runControls.append(pause)
  } else if (isCurrentRun && run.status === 'paused') {
    const resume = document.createElement('button')
    resume.textContent = t('panel.resume')
    resume.addEventListener('click', () => void actions.resumeRun())
    runControls.append(resume)
  }
  if (isCurrentRun && ['running', 'waiting', 'paused'].includes(run.status)) {
    const stop = document.createElement('button')
    stop.textContent = t('panel.stop')
    stop.className = 'danger'
    stop.addEventListener('click', () => void actions.stopRun())
    runControls.append(stop)
  }
  header.append(copy, runControls)
  container.append(header)

  const rootSteps = orderedWorkSteps(run, run.rootStepIds)
  if (rootSteps.length > 0) {
    const steps = section(t('panel.steps'))
    steps.classList.add('work-execution-steps')
    for (const step of rootSteps) steps.append(renderExecutionStep(step, run, actions))
    container.append(steps)
  }

  if (runtimeProcesses) container.append(runtimeProcesses)

  const queued = queuedInputs(snapshot)
  if (queued.length > 0) {
    const queue = section(t('panel.next'), queued.length)
    for (const input of queued) {
      const row = document.createElement('div')
      row.className = 'work-queue-row'
      row.innerHTML = `<strong></strong><small>${t('panel.queued')}</small>`
      row.querySelector('strong')!.textContent = input.content.slice(0, 120) || t('panel.attachmentWork')
      queue.append(row)
    }
    container.append(queue)
  }

  if (run.error || (run.completedAt && run.outcome)) {
    const result = document.createElement('section')
    result.className = `work-run-result ${run.error ? 'failed' : ''}`
    const title = document.createElement('strong')
    title.textContent = run.error ? t('panel.needsAttention') : t('panel.result')
    const text = document.createElement('p')
    text.textContent = run.error || run.outcome || ''
    result.append(title, text)
    container.append(result)
  }
}

export function renderContextPanel(
  container: HTMLElement,
  snapshot: WorkbenchSnapshot,
  actions: WorkbenchPanelActions,
): void {
  container.replaceChildren()
  const usage = snapshot.context.usage
  const used = contextUsageTokenCount(usage)
  const contextWindow = Math.max(1, snapshot.context.contextWindow || 1)
  const percent = Math.max(0, Math.min(100, (used / contextWindow) * 100))
  const meter = document.createElement('section')
  meter.className = 'context-meter-card'
  meter.innerHTML = `<div><span>${t('panel.context')}</span><strong>${formatCount(used)} / ${formatCount(contextWindow)}</strong></div><div class="context-meter"><i style="width:${percent}%"></i></div><footer><span>${t('panel.contextUsed', { percent: formatNumber(Math.round(percent)) })}</span><button id="compact-context">${t('panel.compact')}</button></footer>`
  const compactButton = meter.querySelector<HTMLButtonElement>('#compact-context')!
  compactButton.disabled = snapshot.runtime.status !== 'ready' || snapshot.conversation.turns.length === 0
  compactButton.addEventListener('click', () => void actions.compactContext())
  container.append(meter)

  const compaction = snapshot.context.compaction
  if (compaction && !['completed', 'interrupted'].includes(compaction.phase)) {
    const card = document.createElement('section')
    card.className = `compaction-card ${compaction.phase}`
  card.innerHTML = `<div><span class="compaction-spinner"></span><strong>${t('panel.compacting')}</strong><b>${formatNumber(Math.round(compaction.progress || 0))}%</b></div><p></p><div class="compaction-progress"><i style="width:${Math.max(4, compaction.progress || 0)}%"></i></div>`
    card.querySelector('p')!.textContent = compaction.error || compaction.detail || statusLabel(compaction.phase)
    container.append(card)
  }

  const metrics = document.createElement('div')
  metrics.className = 'context-metrics'
  metrics.innerHTML = `<div><span>${t('panel.contextInput')}</span><strong>${formatCount(usage.input || 0)}</strong></div><div><span>${t('panel.newOutput')}</span><strong>${formatCount(usage.output || 0)}</strong></div><div><span>${t('panel.cacheHits')}</span><strong>${formatCount(usage.cached || 0)}</strong></div>`
  container.append(metrics)

  const segments = section(t('panel.contextSegments'), snapshot.context.segments.length)
  if (snapshot.context.segments.length === 0) segments.append(empty(t('panel.contextEmpty')))
  for (const segment of [...snapshot.context.segments].reverse()) {
    const item = document.createElement('article')
    item.className = `context-segment ${segment.isValid ? '' : 'invalid'}`
    const header = document.createElement('div')
    header.innerHTML = `<strong>${segment.kind === 'manual' ? t('panel.compaction.manual') : segment.kind === 'compact' ? t('panel.compaction.automatic') : t('panel.workSummary')}</strong><span>${t('panel.characters', { count: formatCount(segment.originalCharCount) })}</span>`
    const summary = document.createElement('p')
    summary.textContent = segment.summary
    item.append(header, summary)
    segments.append(item)
  }
  container.append(segments)

}

export function renderGitPanel(
  container: HTMLElement,
  snapshot: WorkbenchSnapshot,
  actions: WorkbenchPanelActions,
): void {
  const workspaceScope = gitWorkspaceScope(snapshot)
  latestGitStates.set(workspaceScope, snapshot.git)
  if (
    snapshot.git.operation?.name === 'commit'
    && snapshot.git.operation.status === 'success'
    && lastClearedCommitTimestamps.get(workspaceScope) !== snapshot.git.operation.updatedAt
  ) {
    lastClearedCommitTimestamps.set(workspaceScope, snapshot.git.operation.updatedAt)
    commitMessageDrafts.delete(workspaceScope)
  }
  const snapshotFingerprint = computeGitSnapshotFingerprint(workspaceScope, snapshot)
  if (gitSnapshotFingerprints.get(workspaceScope) !== snapshotFingerprint) {
    gitSnapshotFingerprints.set(workspaceScope, snapshotFingerprint)
    clearGitDiffCacheForScope(workspaceScope)
  }

  container.replaceChildren()
  const header = document.createElement('section')
  header.className = `git-summary-card phase-${snapshot.git.phase}`
  const git = snapshot.git.snapshot
  header.innerHTML = `<div><span class="git-branch-symbol">${gitBranchIcon}</span><span><strong></strong><small></small></span><button id="refresh-git">${t('panel.refresh')}</button></div>`
  header.querySelector('strong')!.textContent = git?.branch || (snapshot.git.enabled ? t('panel.readingRepository') : t('panel.gitDisabled'))
  header.querySelector('small')!.textContent = snapshot.git.error || (git ? `${git.head?.slice(0, 8) || t('panel.noCommit')}${git.upstream ? ` · ${git.upstream}` : ''}` : statusLabel(snapshot.git.phase))
  header.querySelector<HTMLButtonElement>('#refresh-git')!.addEventListener('click', () => {
    clearGitDiffCacheForScope(workspaceScope)
    void actions.refreshGit()
  })
  container.append(header)
  if (!git) {
    container.append(empty(snapshot.git.enabled ? t('panel.notGitRepository') : t('panel.enableGitHint')))
    return
  }

  const metrics = document.createElement('div')
  metrics.className = 'git-metrics'
  metrics.innerHTML = `<div><span>${t('panel.git.staged')}</span><strong>${formatNumber(git.stagedCount)}</strong></div><div><span>${t('panel.git.unstaged')}</span><strong>${formatNumber(git.unstagedCount)}</strong></div><div><span>${t('panel.git.untracked')}</span><strong>${formatNumber(git.untrackedCount)}</strong></div><div class="${git.conflictedCount ? 'danger' : ''}"><span>${t('panel.git.conflicts')}</span><strong>${formatNumber(git.conflictedCount)}</strong></div>`
  container.append(metrics)
  if (git.ahead || git.behind) {
    const sync = document.createElement('div')
    sync.className = 'git-sync-row'
    sync.innerHTML = `<span class="git-sync-item">${gitAheadIcon}<span>${t('panel.git.ahead', { count: formatNumber(git.ahead) })}</span></span><span class="git-sync-item">${gitBehindIcon}<span>${t('panel.git.behind', { count: formatNumber(git.behind) })}</span></span>`
    container.append(sync)
  }

  const branch = document.createElement('section')
  branch.className = 'git-control-card'
  const branchSelect = document.createElement('select')
  branchSelect.setAttribute('aria-label', t('panel.git.switchBranchLabel'))
  for (const name of git.branches?.length ? git.branches : [git.branch]) {
    const option = document.createElement('option')
    option.value = name
    option.textContent = name
    option.selected = name === git.branch
    branchSelect.append(option)
  }
  branchSelect.disabled = snapshot.git.phase === 'syncing' || git.detached
  branchSelect.addEventListener('change', async () => {
    const name = branchSelect.value
    if (name === git.branch) return
  const confirmed = git.clean || await actions.confirm(t('panel.git.switchBranchTitle'), t('panel.git.switchBranchBody', { current: git.branch, next: name }))
    if (!confirmed) {
      branchSelect.value = git.branch
      return
    }
    clearGitDiffCacheForScope(workspaceScope)
    await actions.switchGitBranch(name)
    clearGitDiffCacheForScope(workspaceScope)
  })
  const createBranch = document.createElement('button')
  createBranch.textContent = t('panel.git.newBranch')
  createBranch.disabled = snapshot.git.phase === 'syncing'
  createBranch.addEventListener('click', async () => {
    const name = await actions.prompt(t('panel.git.newBranch'), t('panel.git.newBranchPrompt', { branch: git.branch }))
    if (name) {
      clearGitDiffCacheForScope(workspaceScope)
      await actions.createGitBranch(name)
      clearGitDiffCacheForScope(workspaceScope)
    }
  })
  const push = document.createElement('button')
  push.textContent = git.ahead > 0 ? t('panel.git.pushCount', { count: formatNumber(git.ahead) }) : t('panel.git.push')
  push.disabled = snapshot.git.phase === 'syncing' || git.detached || (!git.upstream && !git.branch)
  push.addEventListener('click', async () => {
    const remote = git.upstream?.split('/')[0] || 'origin'
  const confirmed = await actions.confirm(t('panel.git.pushTitle'), t('panel.git.pushBody', { branch: git.branch, upstream: git.upstream || `${remote}/${git.branch}` }))
    if (confirmed) await actions.pushGit(remote, git.branch, !git.upstream)
  })
  branch.append(branchSelect, createBranch, push)
  container.append(branch)

  for (const path of [...selectedGitPaths]) {
    if (!git.files.some(file => file.path === path)) selectedGitPaths.delete(path)
  }
  const toolbar = document.createElement('div')
  toolbar.className = 'git-selection-toolbar'
  const selection = document.createElement('span')
  selection.textContent = selectedGitPaths.size ? t('panel.git.selectedCount', { count: formatNumber(selectedGitPaths.size) }) : t('panel.git.selectFilesHint')
  const stage = document.createElement('button')
  stage.textContent = t('panel.git.stage')
  stage.disabled = !git.files.some(file => selectedGitPaths.has(file.path) && (file.unstaged || file.untracked)) || snapshot.git.phase === 'syncing'
  stage.addEventListener('click', () => {
    const paths = [...selectedGitPaths]
    clearGitDiffCacheForPaths(workspaceScope, paths)
    void actions.stageGit(paths).finally(() => clearGitDiffCacheForPaths(workspaceScope, paths))
  })
  const unstage = document.createElement('button')
  unstage.textContent = t('panel.git.unstage')
  unstage.disabled = !git.files.some(file => selectedGitPaths.has(file.path) && file.staged) || snapshot.git.phase === 'syncing'
  unstage.addEventListener('click', () => {
    const paths = [...selectedGitPaths]
    clearGitDiffCacheForPaths(workspaceScope, paths)
    void actions.unstageGit(paths).finally(() => clearGitDiffCacheForPaths(workspaceScope, paths))
  })
  const restore = document.createElement('button')
  restore.className = 'danger'
  restore.textContent = t('panel.git.restore')
  restore.disabled = !git.files.some(file => selectedGitPaths.has(file.path) && file.unstaged && !file.untracked) || snapshot.git.phase === 'syncing'
  restore.addEventListener('click', async () => {
    const paths = git.files.filter(file => selectedGitPaths.has(file.path) && file.unstaged && !file.untracked).map(file => file.path)
  const confirmed = await actions.confirm(t('panel.git.restoreTitle'), t('panel.git.restoreBody', { paths: paths.join('\n') }), true)
    if (confirmed) {
      clearGitDiffCacheForPaths(workspaceScope, paths)
      await actions.restoreGit(paths)
      clearGitDiffCacheForPaths(workspaceScope, paths)
    }
  })
  toolbar.append(selection, stage, unstage, restore)
  container.append(toolbar)

  const files = section(t('panel.git.changedFiles'), git.files.length)
  if (git.files.length === 0) files.append(empty(t('panel.git.clean')))
  for (const file of git.files.slice(0, 80)) {
    const item = document.createElement('div')
    item.className = `git-file-item${expandedGitPath === file.path ? ' expanded' : ''}`
    const row = document.createElement('div')
    row.className = `git-file-row${file.conflicted ? ' conflicted' : ''}`
    const stateKey = file.conflicted ? 'conflicted' : file.untracked ? 'untracked' : file.staged && file.unstaged ? 'mixed' : file.staged ? 'staged' : 'modified'
    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    checkbox.checked = selectedGitPaths.has(file.path)
      checkbox.setAttribute('aria-label', t('panel.git.selectFile', { path: file.path }))
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) selectedGitPaths.add(file.path)
      else selectedGitPaths.delete(file.path)
      renderGitPanel(container, snapshot, actions)
    })
    const state = document.createElement('b')
    state.className = `git-file-state ${stateKey}`
    state.innerHTML = gitFileStateIcon(stateKey)
    const copy = document.createElement('button')
    copy.className = 'git-file-copy'
    copy.innerHTML = `<span><strong></strong><small></small></span><i>${rightChevronIcon}</i>`
    copy.querySelector('strong')!.textContent = file.path.split(/[\\/]/).at(-1) || file.path
    copy.querySelector('small')!.textContent = file.path
    copy.addEventListener('click', () => {
      clearGitDiffCacheForPaths(workspaceScope, [file.path])
      expandedGitPath = expandedGitPath === file.path ? null : file.path
      renderGitPanel(container, snapshot, actions)
    })
    row.append(checkbox, state, copy)
    item.append(row)
    if (expandedGitPath === file.path) {
      const diff = document.createElement('div')
      diff.className = 'git-inline-diff'
      const scope = file.staged && !file.unstaged ? 'staged' : file.staged && file.unstaged ? 'all' : 'working'
      const key = gitDiffCacheKey(workspaceScope, scope, file.path)
      const cached = gitDiffCache.get(key)
      if (cached !== undefined) {
        renderStructuredGitDiff(diff, cached, file.path, readSavedGitDiffViewMode())
      } else {
        diff.textContent = t('panel.git.readingDiff')
      }
      item.append(diff)
      if (cached === undefined) {
        const requestFingerprint = snapshotFingerprint
        void actions.readGitDiff(file.path, scope).then(output => {
          if (gitSnapshotFingerprints.get(workspaceScope) === requestFingerprint) {
            gitDiffCache.set(key, output)
          }
          if (expandedGitPath === file.path && diff.isConnected) {
            renderStructuredGitDiff(diff, output, file.path, readSavedGitDiffViewMode())
          }
        }).catch(error => {
          if (diff.isConnected) diff.textContent = presentDesktopError(error)
        })
      }
    }
    files.append(item)
  }
  container.append(files)

  const commit = document.createElement('section')
  commit.className = 'git-commit-card'
  const message = document.createElement('textarea')
  message.rows = 2
  message.maxLength = 4_000
  message.placeholder = git.stagedCount > 0 ? t('panel.git.commitDescription') : t('panel.git.stageBeforeCommit')
  message.disabled = git.stagedCount === 0 || snapshot.git.phase === 'syncing'
  message.value = commitMessageDrafts.get(workspaceScope) ?? ''
  message.addEventListener('input', () => {
    if (message.value) commitMessageDrafts.set(workspaceScope, message.value)
    else commitMessageDrafts.delete(workspaceScope)
  })
  const commitButton = document.createElement('button')
  commitButton.textContent = t('panel.git.commit', { count: git.stagedCount ? formatNumber(git.stagedCount) : '' }).trim()
  commitButton.disabled = git.stagedCount === 0 || snapshot.git.phase === 'syncing'
  commitButton.addEventListener('click', async () => {
    const value = message.value.trim()
    if (!value) {
      message.focus()
      return
    }
    const paths = git.files.filter(file => file.staged).map(file => file.path)
  const confirmed = await actions.confirm(t('panel.git.commitTitle'), t('panel.git.commitBody', { paths: paths.join('\n') }))
    if (!confirmed) return
    await actions.commitGit(value)
    const latestGit = latestGitStates.get(workspaceScope)
    const commitFailed = latestGit?.phase === 'error' || (latestGit?.operation?.name === 'commit' && latestGit.operation.status === 'error')
    if (!commitFailed) {
      commitMessageDrafts.delete(workspaceScope)
      clearGitDiffCacheForScope(workspaceScope)
      if (message.isConnected) message.value = ''
    }
  })
  commit.append(message, commitButton)
  container.append(commit)

  if (git.recentCommits.length > 0) {
  const recent = section(t('panel.git.recentCommits'), git.recentCommits.length)
    for (const entry of git.recentCommits) {
      const row = document.createElement('div')
      row.className = 'git-commit-row'
      row.innerHTML = '<code></code><span><strong></strong><small></small></span>'
      row.querySelector('code')!.textContent = entry.shortHash
      row.querySelector('strong')!.textContent = entry.subject
      row.querySelector('small')!.textContent = `${entry.author} · ${new Date(entry.authoredAt).toLocaleDateString()}`
      recent.append(row)
    }
    container.append(recent)
  }
}

const CODE_TOKEN_RE = /(\/\/.*$|#.*$|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|\b(?:import|export|from|const|let|var|function|async|await|return|if|else|for|while|switch|case|break|continue|class|interface|type|enum|struct|fn|pub|def|try|catch|finally|throw|new|true|false|null|undefined)\b|-?\b\d+(?:\.\d+)?\b)/g

function appendHighlightedCodeTokens(target: HTMLElement, text: string): void {
  let cursor = 0
  CODE_TOKEN_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = CODE_TOKEN_RE.exec(text)) !== null) {
    if (match.index > cursor) {
      target.append(document.createTextNode(text.slice(cursor, match.index)))
    }
    const token = match[0]
    const span = document.createElement('span')
    if (token.startsWith('//') || token.startsWith('#')) span.className = 'diff-tok-comment'
    else if (token.startsWith('"') || token.startsWith("'") || token.startsWith('`')) span.className = 'diff-tok-string'
    else if (/^-?\d/.test(token)) span.className = 'diff-tok-number'
    else span.className = 'diff-tok-keyword'
    span.textContent = token
    target.append(span)
    cursor = match.index + token.length
  }
  if (cursor < text.length) {
    target.append(document.createTextNode(text.slice(cursor)))
  }
}

export function renderStructuredGitDiff(
  diffText: string,
  filePath?: string,
  viewMode?: GitDiffViewMode,
): HTMLElement
export function renderStructuredGitDiff(
  container: HTMLElement,
  rawDiff: string,
  filePath?: string,
  viewMode?: GitDiffViewMode,
): HTMLElement
export function renderStructuredGitDiff(
  containerOrDiffText: HTMLElement | string,
  rawDiffOrFilePath?: string,
  filePathOrViewMode?: string,
  maybeViewMode?: GitDiffViewMode,
): HTMLElement {
  let container: HTMLElement
  let rawDiff: string
  let filePath: string | undefined
  let viewMode: GitDiffViewMode

  if (typeof containerOrDiffText === 'string') {
    container = document.createElement('div')
    container.className = 'git-inline-diff'
    rawDiff = containerOrDiffText
    if (filePathOrViewMode === undefined && (rawDiffOrFilePath === 'unified' || rawDiffOrFilePath === 'split')) {
      filePath = undefined
      viewMode = rawDiffOrFilePath
    } else {
      filePath = rawDiffOrFilePath
      viewMode = filePathOrViewMode === 'split' ? 'split' : 'unified'
    }
  } else {
    container = containerOrDiffText
    rawDiff = rawDiffOrFilePath ?? ''
    if (maybeViewMode === undefined && (filePathOrViewMode === 'unified' || filePathOrViewMode === 'split')) {
      filePath = undefined
      viewMode = filePathOrViewMode
    } else {
      filePath = filePathOrViewMode
      viewMode = maybeViewMode === 'split' ? 'split' : 'unified'
    }
  }

  container.replaceChildren()
  const baseClasses = (container.className || 'git-inline-diff')
    .split(/\s+/)
    .filter(token => token && token !== 'split-mode')
  if (viewMode === 'split') baseClasses.push('split-mode')
  container.className = baseClasses.join(' ')

  if (!rawDiff.trim()) {
    container.textContent = t('panel.git.noTextualDiff')
    return container
  }

  const lines = rawDiff.replace(/\r\n?/g, '\n').split('\n')
  if (lines.length > 1 && lines.at(-1) === '') lines.pop()
  const hasUnifiedHunks = lines.some(line => line.startsWith('@@ '))
  if (!hasUnifiedHunks) {
    container.textContent = rawDiff
    return container
  }

  let added = 0
  let removed = 0
  let oldLine = 0
  let newLine = 0

  const summaryBar = document.createElement('div')
  summaryBar.className = 'git-diff-stats-bar'

  const table = document.createElement('div')
  table.className = `git-diff-lines ${viewMode}`

  const isMetadataHeaderLine = (line: string): boolean => (
    line.startsWith('diff --git ') ||
    line.startsWith('index ') ||
    line.startsWith('--- ') ||
    line.startsWith('+++ ') ||
    line.startsWith('new file mode ') ||
    line.startsWith('deleted file mode ') ||
    line.startsWith('old mode ') ||
    line.startsWith('new mode ') ||
    line.startsWith('similarity index ') ||
    line.startsWith('rename from ') ||
    line.startsWith('rename to ')
  )

  if (viewMode === 'split') {
    const pendingRemovals: Array<{ lineNumber: number; code: string }> = []
    const pendingAdditions: Array<{ lineNumber: number; code: string }> = []

    const createSplitSide = (
      sideRole: 'left' | 'right',
      kind: 'ctx' | 'del' | 'add' | 'empty',
      lineNumber: number | null,
      sign: string,
      code?: string,
    ): HTMLElement => {
      const side = document.createElement('div')
      side.className = `git-diff-split-side ${sideRole} ${kind}`
      const lnCol = document.createElement('span')
      lnCol.className = 'git-diff-ln'
      lnCol.textContent = lineNumber !== null && lineNumber > 0 ? String(lineNumber) : ''
      const signCol = document.createElement('span')
      signCol.className = 'git-diff-sign'
      signCol.textContent = sign
      const codeCol = document.createElement('span')
      codeCol.className = 'git-diff-code'
      if (code !== undefined) appendHighlightedCodeTokens(codeCol, code)
      side.append(lnCol, signCol, codeCol)
      return side
    }

    const flushSplitChanges = (): void => {
      const count = Math.max(pendingRemovals.length, pendingAdditions.length)
      for (let idx = 0; idx < count; idx += 1) {
        const delItem = pendingRemovals[idx]
        const addItem = pendingAdditions[idx]
        const splitRow = document.createElement('div')
        splitRow.className = `git-diff-split-row ${delItem && addItem ? 'pair' : delItem ? 'del-only' : 'add-only'}`
        const leftSide = delItem
          ? createSplitSide('left', 'del', delItem.lineNumber, '-', delItem.code)
          : createSplitSide('left', 'empty', null, '')
        const rightSide = addItem
          ? createSplitSide('right', 'add', addItem.lineNumber, '+', addItem.code)
          : createSplitSide('right', 'empty', null, '')
        splitRow.append(leftSide, rightSide)
        table.append(splitRow)
      }
      pendingRemovals.length = 0
      pendingAdditions.length = 0
    }

    for (const line of lines) {
      if (isMetadataHeaderLine(line)) continue

      const hunkMatch = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/)
      if (hunkMatch) {
        flushSplitChanges()
        oldLine = Number(hunkMatch[1]) || 1
        newLine = Number(hunkMatch[2]) || 1
        const hunkRow = document.createElement('div')
        hunkRow.className = 'git-diff-row hunk'
        hunkRow.textContent = line
        table.append(hunkRow)
        continue
      }

      if (line === '' && oldLine === 0 && newLine === 0) continue

      if (line.startsWith('-')) {
        if (pendingAdditions.length > 0) flushSplitChanges()
        removed += 1
        pendingRemovals.push({ lineNumber: oldLine++, code: line.slice(1) })
      } else if (line.startsWith('+')) {
        added += 1
        pendingAdditions.push({ lineNumber: newLine++, code: line.slice(1) })
      } else if (line.startsWith('\\')) {
        flushSplitChanges()
        const metaRow = document.createElement('div')
        metaRow.className = 'git-diff-row meta'
        const codeCol = document.createElement('span')
        codeCol.className = 'git-diff-code'
        codeCol.textContent = line
        metaRow.append(codeCol)
        table.append(metaRow)
      } else {
        flushSplitChanges()
        const text = line.startsWith(' ') ? line.slice(1) : line
        const leftNo = oldLine > 0 ? oldLine++ : null
        const rightNo = newLine > 0 ? newLine++ : null
        const splitRow = document.createElement('div')
        splitRow.className = 'git-diff-split-row ctx'
        splitRow.append(
          createSplitSide('left', 'ctx', leftNo, ' ', text),
          createSplitSide('right', 'ctx', rightNo, ' ', text),
        )
        table.append(splitRow)
      }
    }
    flushSplitChanges()
  } else {
    for (const line of lines) {
      if (isMetadataHeaderLine(line)) continue

      const hunkMatch = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/)
      if (hunkMatch) {
        oldLine = Number(hunkMatch[1]) || 1
        newLine = Number(hunkMatch[2]) || 1
        const hunkRow = document.createElement('div')
        hunkRow.className = 'git-diff-row hunk'
        hunkRow.textContent = line
        table.append(hunkRow)
        continue
      }

      if (line === '' && oldLine === 0 && newLine === 0) continue

      const row = document.createElement('div')
      const oldCol = document.createElement('span')
      oldCol.className = 'git-diff-ln'
      const newCol = document.createElement('span')
      newCol.className = 'git-diff-ln'
      const signCol = document.createElement('span')
      signCol.className = 'git-diff-sign'
      const codeCol = document.createElement('span')
      codeCol.className = 'git-diff-code'

      if (line.startsWith('+')) {
        added += 1
        row.className = 'git-diff-row add'
        oldCol.textContent = ''
        newCol.textContent = String(newLine++)
        signCol.textContent = '+'
        appendHighlightedCodeTokens(codeCol, line.slice(1))
      } else if (line.startsWith('-')) {
        removed += 1
        row.className = 'git-diff-row del'
        oldCol.textContent = String(oldLine++)
        newCol.textContent = ''
        signCol.textContent = '-'
        appendHighlightedCodeTokens(codeCol, line.slice(1))
      } else if (line.startsWith('\\')) {
        row.className = 'git-diff-row meta'
        codeCol.textContent = line
      } else {
        row.className = 'git-diff-row ctx'
        oldCol.textContent = oldLine > 0 ? String(oldLine++) : ''
        newCol.textContent = newLine > 0 ? String(newLine++) : ''
        signCol.textContent = ' '
        appendHighlightedCodeTokens(codeCol, line.startsWith(' ') ? line.slice(1) : line)
      }

      row.append(oldCol, newCol, signCol, codeCol)
      table.append(row)
    }
  }

  const addBadge = document.createElement('span')
  addBadge.className = 'git-diff-stat-add'
  addBadge.textContent = `+${formatNumber(added)}`
  const delBadge = document.createElement('span')
  delBadge.className = 'git-diff-stat-del'
  delBadge.textContent = `-${formatNumber(removed)}`
  summaryBar.append(addBadge, delBadge)

  if (filePath) {
    const fileBadge = document.createElement('span')
    fileBadge.className = 'git-diff-file-path'
    fileBadge.textContent = filePath
    fileBadge.title = filePath
    summaryBar.append(fileBadge)
  }

  const modeSwitch = document.createElement('div')
  modeSwitch.className = 'git-diff-mode-switch'
  modeSwitch.setAttribute('role', 'group')
  modeSwitch.setAttribute('aria-label', 'Diff view mode')
  for (const mode of ['unified', 'split'] as const) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = `git-diff-mode-btn${viewMode === mode ? ' active' : ''}`
    btn.dataset.diffMode = mode
    btn.setAttribute('aria-pressed', String(viewMode === mode))
    btn.textContent = mode === 'unified' ? 'Unified' : 'Split'
    btn.addEventListener('click', event => {
      event.stopPropagation()
      if (viewMode === mode) return
      writeSavedGitDiffViewMode(mode)
      renderStructuredGitDiff(container, rawDiff, filePath, mode)
    })
    modeSwitch.append(btn)
  }
  summaryBar.append(modeSwitch)

  container.append(summaryBar, table)
  return container
}
