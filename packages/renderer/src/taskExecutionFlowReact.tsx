import './taskExecutionFlow.css'
import { createContext, createElement, forwardRef, memo, useCallback, useContext, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type Ref, type RefObject } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual'
import { brandIconNodes, type BrandIconName } from './brandIcons'
import type { TaskFlowNode, TaskFlowProjectionState } from '@fluxagent/presentation'
import type { WorkRun } from '@kailoongos/contracts/workExecutionTypes'
import { formatNumber, getLocale, t, type MessageKey } from '@fluxagent/i18n'
import { disposeRichContent, ReactThinkingContent, withDeferredRichContentMounts } from './richContent'
import { sameExecutionSnapshot, executionStagePage, EXECUTION_STAGE_PAGE_SIZE } from './executionFlowModel'
import { createExecutionToolContent, executionFileFacts, toolLabel, type ExecutionFileFacts } from './executionToolContent'
import { scrollFadeEdges } from './scrollFade'
import { restoreToolResultViewState } from './toolResultView'
import { toolActivityIcon, toolActivityStatus } from './toolActivityPresentation'
import { phaseStatusLabel, taskRunStatusLabel } from './taskRunPresentation'
import { TaskExecutionProjection, active, executionItemRunId, type ExecutionViewItem, type ExecutionViewSnapshot, type TaskExecutionFlowOptions } from './taskExecutionProjection'
import type { LinearTaskFlowTool } from './linearTaskFlow'

type Choice = { open?: boolean; epoch?: number; page?: number; command?: string | null }
type Choices = Record<string, Choice>
type Environment = { options: TaskExecutionFlowOptions; projection: TaskExecutionProjection; initialPaint: boolean; renderEpoch: number }
const EnvironmentContext = createContext<Environment>(null!)
const DisclosureContext = createContext<{ choices: Choices; change(key: string, next: Choice): void; collapse(items: ExecutionViewItem[]): void }>(null!)
type PlanStep = { id: string; title: string; status: 'pending' | 'in_progress' | 'completed' | 'failed' }
type PlanProjection = { anchors: Map<string, { steps: PlanStep[]; failures: string[]; runActive: boolean }>; hiddenMutations: Set<string> }
const PlanContext = createContext<PlanProjection>({ anchors: new Map(), hiddenMutations: new Set() })

function formatStepSeconds(durationMs: number | undefined): string | undefined {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 0) return undefined
  if (durationMs < 10_000) return `${Number(Math.max(0.1, durationMs / 1_000).toFixed(1))}s`
  const totalSeconds = Math.round(durationMs / 1_000)
  if (totalSeconds < 60) return `${totalSeconds}s`
  const minutes = Math.floor(totalSeconds / 60), seconds = totalSeconds % 60
  return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`
}

function compactFileActionLabel(tool: LinearTaskFlowTool): string {
  if (typeof tool.call.arguments.display_title === 'string' && tool.call.arguments.display_title.trim()) return toolLabel(tool)
  const zh = getLocale().startsWith('zh')
  if (tool.call.name === 'write_file') return zh ? '写入' : 'Write'
  if (tool.call.name === 'delete_file') return zh ? '删除' : 'Delete'
  if (['edit_file', 'replace_file', 'multi_edit', 'apply_patch'].includes(tool.call.name)) return zh ? '编辑' : 'Edit'
  return toolLabel(tool)
}

function normalizePlanStatus(raw: unknown): PlanStep['status'] {
  const value = String(raw || '').toLowerCase()
  if (value === 'completed' || value === 'done') return 'completed'
  if (value === 'in_progress' || value === 'running' || value === 'active' || value === 'started') return 'in_progress'
  if (value === 'failed' || value === 'error') return 'failed'
  return 'pending'
}

function buildPlanProjection(items: readonly ExecutionViewItem[], environment: Environment): PlanProjection {
  const anchors = new Map<string, { steps: PlanStep[]; failures: string[]; runActive: boolean }>()
  const hiddenMutations = new Set<string>()
  const byRun = new Map<string, { anchorKey: string; steps: PlanStep[]; failures: string[]; runActive: boolean }>()
  const visit = (item: ExecutionViewItem) => {
    if (item.kind === 'process') { item.children.forEach(visit); return }
    if (item.kind !== 'node' || item.node.kind !== 'tool') return
    const tool = environment.projection.tool(item.node)
    const name = tool.call.name
    if (name !== 'create_tasks' && name !== 'update_task') return
    const runKey = item.node.runId || 'default'
    const run = item.node.runId ? environment.options.resolveRun?.(item.node.runId) : undefined
    const runActive = run ? ['pending', 'running', 'waiting'].includes(run.status) : active(item.node)
    const receipt = tool.result?.data?.kind === 'tasks' ? tool.result.data : undefined
    if (name === 'create_tasks') {
      const rawTasks = receipt?.tasks?.length ? receipt.tasks
        : Array.isArray(tool.call.arguments.tasks) ? tool.call.arguments.tasks.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object') : []
      const parsed: PlanStep[] = rawTasks.map((entry, idx) => ({
        id: String((entry as Record<string, unknown>).id || `step-${idx}`),
        title: String((entry as Record<string, unknown>).title || '').trim(),
        status: normalizePlanStatus((entry as Record<string, unknown>).status),
      })).filter(step => step.title.length > 0)
      if (!parsed.length) return
      const failures = (receipt?.failures || []).map(failure => failure.message).filter(Boolean)
      let plan = byRun.get(runKey)
      if (!plan) {
        plan = { anchorKey: item.key, steps: parsed, failures, runActive }
        byRun.set(runKey, plan)
        anchors.set(item.key, plan)
      } else {
        for (const step of parsed) {
          const existing = plan.steps.find(candidate => candidate.id === step.id || candidate.title === step.title)
          if (existing) existing.status = step.status
          else plan.steps.push(step)
        }
        plan.failures.push(...failures)
        plan.runActive = plan.runActive || runActive
        if (!failures.length && !tool.result?.isError) hiddenMutations.add(item.key)
      }
      return
    }
    const plan = byRun.get(runKey)
    if (!plan) return
    if (receipt?.tasks?.length) {
      for (const updated of receipt.tasks) {
        const match = plan.steps.find(step => step.id === updated.id || step.title === updated.title)
        if (match) match.status = normalizePlanStatus(updated.status)
      }
    } else {
      const targetId = String(tool.call.arguments.taskId || tool.call.arguments.id || '')
      const targetTitle = String(tool.call.arguments.title || '').trim()
      const match = plan.steps.find(step => (targetId && step.id === targetId) || (targetTitle && step.title === targetTitle))
      if (match && tool.call.arguments.status) match.status = normalizePlanStatus(tool.call.arguments.status)
    }
    if (!tool.result?.isError && item.node.status !== 'failed') hiddenMutations.add(item.key)
  }
  items.forEach(visit)
  for (const plan of byRun.values()) {
    if (plan.runActive && !plan.steps.some(step => step.status === 'in_progress')) {
      const nextPending = plan.steps.find(step => step.status === 'pending')
      if (nextPending) nextPending.status = 'in_progress'
    } else if (!plan.runActive && runSettledCompleted(plan, items, environment)) {
      for (const step of plan.steps) if (step.status === 'in_progress') step.status = 'completed'
    }
  }
  return { anchors, hiddenMutations }
}

function runSettledCompleted(plan: { anchorKey: string }, items: readonly ExecutionViewItem[], environment: Environment): boolean {
  for (const item of items) {
    if (item.kind === 'process' && item.children.some(child => child.key === plan.anchorKey)) {
      const run = environment.options.resolveRun?.(item.runId)
      return run?.status === 'completed'
    }
    if (item.key === plan.anchorKey && item.kind === 'node' && item.node.runId) {
      return environment.options.resolveRun?.(item.node.runId)?.status === 'completed'
    }
  }
  return false
}

function Icon({ name, chevron = false }: { name: BrandIconName; chevron?: boolean }) {
  return <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" data-flux-icon={name} className={chevron ? 'flux-icon execution-chevron' : 'flux-icon'}>
    {brandIconNodes(name).map(([tag, attributes], index) => createElement(tag, { ...attributes, key: index }))}
  </svg>
}

/** 原生产品内容是有限的适配岛；消息壳、行顺序、分页与生命周期均由 React 管理。 */
const DomIsland = memo(function DomIsland({ version, create, update, preserveFocus = false, className, onClick, onContentChange }: {
  version: readonly unknown[]; create(): HTMLElement | null; update?(element: HTMLElement): boolean; preserveFocus?: boolean; className?: string; onClick?(): void; onContentChange?(element: HTMLElement | null): void
}) {
  const host = useRef<HTMLDivElement>(null), rendered = useRef<readonly unknown[] | undefined>(undefined)
  const { options } = useContext(EnvironmentContext)
  const [, retry] = useState(0)
  useLayoutEffect(() => {
    const container = host.current!
    if (sameExecutionSnapshot(rendered.current, version)) return
    const current = container.firstElementChild as HTMLElement | null
    if (current && preserveFocus && current.contains(document.activeElement) && !document.activeElement?.classList.contains('tool-command-panel')) return
    withDeferredRichContentMounts(() => {
      if (!current || !update?.(current)) {
        const next = create()
        if (current !== next) {
          const restoreFocus = next ? restoreToolResultViewState(container, next) : undefined
          for (const child of [...container.childNodes]) if (child !== next) {
            if (child instanceof HTMLElement) options.onContentUnmount?.(child)
            disposeRichContent(child)
          }
          container.replaceChildren(...(next ? [next] : []))
          restoreFocus?.focus({ preventScroll: true })
        }
        onContentChange?.(next)
      }
    })
    rendered.current = version
  })
  useLayoutEffect(() => { const element = host.current!; return () => { options.onContentUnmount?.(element); disposeRichContent(element) } }, [options])
  return <div ref={host} className={className} style={{ display: 'contents' }} onClick={onClick}
    onBlur={() => queueMicrotask(() => { if (host.current?.isConnected && !sameExecutionSnapshot(rendered.current, version)) retry(value => value + 1) })} />
})

function useDisclosure(key: string, retain = false) {
  const { options } = useContext(EnvironmentContext), state = useContext(DisclosureContext)
  const choice = state.choices[key] || {}, open = Boolean(choice.open)
  const [mounted, setMounted] = useState(open || retain)
  const trigger = useRef<HTMLButtonElement>(null), body = useRef<HTMLDivElement>(null), shell = useRef<HTMLDivElement>(null)
  const id = `execution-content-${useId().replace(/:/g, '')}`
  useLayoutEffect(() => {
    if (open || retain) { setMounted(true); return }
    if (body.current?.contains(document.activeElement)) trigger.current?.focus({ preventScroll: true })
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setMounted(false); return }
    // 动画结束后立即提交卸载；并发 React 的后台优先级不能继续保留隐藏的工具树。
    const timer = window.setTimeout(() => flushSync(() => setMounted(false)), 220)
    return () => window.clearTimeout(timer)
  }, [open, retain])
  useLayoutEffect(() => { if (shell.current) shell.current.inert = !open }, [open])
  const change = (next: Choice) => state.change(key, next)
  const perform = (apply: () => void) => {
    const commit = () => flushSync(apply)
    if (trigger.current && options.onDisclosureToggle) options.onDisclosureToggle(trigger.current, commit)
    else commit()
    options.onLayoutChange?.()
  }
  const toggle = (onClose?: () => void) => perform(() => {
    if (!open && shell.current?.isConnected) void shell.current.offsetHeight
    change({ open: !open })
    if (open) onClose?.()
  })
  return { open, mounted: open || mounted || retain, trigger, body, shell, id, choice, change, toggle, perform,
    content(children: ReactNode, bodyClass = '', attributes: { role?: string; tabIndex?: number; 'aria-label'?: string } = {}) {
      return <div ref={shell} className="execution-disclosure-content" id={id} aria-hidden={!open}
        onTransitionEnd={event => { if (event.target === shell.current && event.propertyName === 'grid-template-rows') options.onLayoutChange?.() }}>
        <div className="execution-disclosure-clip"><div ref={body} className={`execution-disclosure-inner ${bodyClass}`} {...attributes}>{children}</div></div>
      </div>
    },
  }
}

function useScrollFade(body: RefObject<HTMLDivElement | null>, open: boolean, revision: unknown, follow = false, tolerance = 2) {
  const following = useRef(true)
  useLayoutEffect(() => {
    const element = body.current
    if (!element) return
    if (open && follow && following.current) element.scrollTop = element.scrollHeight
    const edges = open ? scrollFadeEdges(element) : { top: false, bottom: false }
    element.classList.toggle('has-overflow', edges.top || edges.bottom)
    element.classList.toggle('can-scroll-up', edges.top)
    element.classList.toggle('can-scroll-down', edges.bottom)
  }, [body, open, revision, follow])
  useEffect(() => {
    const element = body.current
    if (!element) return
    let frame: number | undefined
    const sync = () => {
      const edges = open ? scrollFadeEdges(element) : { top: false, bottom: false }
      element.classList.toggle('has-overflow', edges.top || edges.bottom)
      element.classList.toggle('can-scroll-up', edges.top)
      element.classList.toggle('can-scroll-down', edges.bottom)
    }
    const schedule = () => { if (frame === undefined) frame = window.requestAnimationFrame(() => { frame = undefined; sync() }) }
    const scroll = () => { following.current = element.scrollHeight - element.scrollTop - element.clientHeight <= tolerance; sync() }
    const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(schedule)
    resize?.observe(element)
    element.addEventListener('scroll', scroll, { passive: true })
    schedule()
    return () => { resize?.disconnect(); element.removeEventListener('scroll', scroll); if (frame !== undefined) window.cancelAnimationFrame(frame) }
  }, [body, open, tolerance])
}

type RowProps = { item: ExecutionViewItem; index?: number; gap?: number; measure?: (element: HTMLElement | null) => void }
function attributes({ item, index, gap, measure }: RowProps, className = '') {
  return { ref: measure, className: `execution-item linear-flow-item ${className}`, 'data-execution-key': item.key, 'data-execution-owned': 'true',
    'data-index': index, 'data-run-id': executionItemRunId(item) || '',
    'data-task-flow-node-id': item.kind === 'node' ? item.node.id : item.kind === 'work' ? item.nodes[0].id : undefined,
    style: gap === undefined ? undefined : { marginTop: gap } as CSSProperties }
}

const Header = memo(function Header(props: RowProps & { item: Extract<ExecutionViewItem, { kind: 'header' }> }) {
  const { run } = props.item
  const isLive = ['pending', 'running', 'waiting'].includes(run.status)
  const [, tick] = useState(0)
  useEffect(() => {
    if (!isLive) return
    const timer = window.setInterval(() => tick(value => value + 1), 1000)
    return () => window.clearInterval(timer)
  }, [run, isLive])
  return <div {...attributes(props, 'execution-run-header')} data-status={run.status}>
    <span className={`execution-run-duration${isLive ? ' execution-active-text' : ''}`}>{taskRunStatusLabel(run)}</span>
  </div>
})

const MessageRow = memo(function MessageRow(props: RowProps & { item: Extract<ExecutionViewItem, { kind: 'node' }> }) {
  const { options, initialPaint } = useContext(EnvironmentContext), { node, finalDelivery, reserveFooter, inputVersion } = props.item
  const first = useRef(true)
  const [visible, setVisible] = useState(true)
  const version = node.kind === 'input' ? [node.id, node.turnId, node.content, inputVersion] : [node, finalDelivery, reserveFooter]
  useLayoutEffect(() => { first.current = false }, [])
  return <div {...attributes(props, `linear-flow-${node.kind}${node.kind !== 'input' && node.kind !== 'answer' ? ' execution-runtime' : ''}`)} data-final-delivery={String(finalDelivery)} data-reserve-footer={String(reserveFooter)} hidden={!visible}>
    {node.kind === 'input' || node.kind === 'answer' ? <DomIsland version={version}
      create={() => node.kind === 'input' ? options.createInput(node) : options.createAnswer(node, { finalDelivery, reserveFooter, animateInitial: !initialPaint && first.current && active(node) })}
      update={element => node.kind === 'input' ? options.updateInput?.(element, node) || false : options.updateAnswer?.(element, node, { finalDelivery, reserveFooter }) || false}
      onContentChange={element => setVisible(Boolean(element))} />
      : node.kind === 'approval' ? t(node.settled ? 'executionFlow.approval.handled' : 'executionFlow.approval.waiting') : node.detail || phaseStatusLabel(node)}
  </div>
})

const Thought = memo(function Thought(props: RowProps & { item: Extract<ExecutionViewItem, { kind: 'node' }> }) {
  const { node, thinkingDurationMs } = props.item, detail = useDisclosure(props.item.key)
  const isRunning = active(node)
  const durationLabel = !isRunning && node.status !== 'paused' ? formatStepSeconds(thinkingDurationMs) : undefined
  const label = isRunning ? t('taskRun.phase.thinking') : node.status === 'paused' ? t('executionFlow.thinking.paused')
    : durationLabel === undefined ? t('taskFlow.thinkingComplete') : (getLocale().startsWith('zh') ? '思考' : 'Thought')
  useScrollFade(detail.body, detail.open, node.content, true, 32)
  return <section {...attributes(props, `execution-thought linear-flow-thinking${detail.open ? ' is-open' : ''}`)}>
    <button type="button" className="execution-thought-trigger" ref={detail.trigger} aria-controls={detail.id} aria-expanded={detail.open} onClick={() => detail.toggle()}>
      <Icon name="lightbulb" /><span className={`execution-thought-label${isRunning ? ' execution-active-text' : ''}`}>{label}</span>{durationLabel ? <span className="execution-step-duration">{durationLabel}</span> : null}<Icon name="chevron" chevron />
    </button>
    {detail.content(detail.mounted ? <ReactThinkingContent source={node.content} streaming={isRunning} expanded={detail.open} /> : null, 'execution-thought-body thinking-content')}
  </section>
})

function stageCounts(nodes: TaskFlowNode[], family: 'explore' | 'execute'): string {
  const count = (value: number, one: MessageKey, many: MessageKey) => t(value === 1 ? one : many, { count: formatNumber(value) })
  if (family === 'execute') return count(nodes.length, 'executionFlow.count.command', 'executionFlow.count.commands')
  let files = 0, dirs = 0, searches = 0, pages = 0
  for (const node of nodes) { const name = node.toolName || node.content; if (name.startsWith('read_file')) files++; else if (name === 'list_directory') dirs++; else if (name === 'web_fetch' || name === 'read_web_source') pages++; else searches++ }
  return [files ? count(files, 'executionFlow.count.file', 'executionFlow.count.files') : '', dirs ? count(dirs, 'executionFlow.count.directory', 'executionFlow.count.directories') : '',
    searches ? count(searches, 'executionFlow.count.search', 'executionFlow.count.searches') : '', pages ? count(pages, 'executionFlow.count.page', 'executionFlow.count.pages') : ''].filter(Boolean).join(t('executionFlow.count.separator'))
}
const STATUS_KEYS: Record<string, MessageKey> = { running: 'toolResult.status.running', completed: 'toolResult.status.completed', failed: 'toolResult.status.failed', paused: 'toolResult.status.paused', cancelled: 'toolResult.status.cancelled', interrupted: 'toolResult.status.interrupted', waiting: 'toolResult.status.waiting' }

const StageEntry = memo(function StageEntry({ node, terminal, multiple, group, open, onOpenChange }: { node: TaskFlowNode; terminal: boolean; multiple: boolean; group: string; open: boolean; onOpenChange(open: boolean): void }) {
  const { projection } = useContext(EnvironmentContext), tool = projection.tool(node)
  const status = toolActivityStatus(node, tool.result), source = tool.result?.data?.kind === 'command' ? tool.result.data.command : tool.call.arguments.command
  const content = <DomIsland version={[node, tool.call, tool.result, multiple]} preserveFocus create={() => {
    const element = createExecutionToolContent(tool, node)
    if (terminal) for (const panel of element.querySelectorAll('.tool-command-panel')) { panel.removeAttribute('role'); panel.removeAttribute('tabindex'); panel.removeAttribute('aria-label') }
    return element
  }} />
  return <article className="execution-stage-entry" data-task-flow-node-id={node.id}>
    {terminal && multiple ? <details className="execution-command-entry" data-result-key="command-entry" name={group} open={open}
      onToggle={event => { if (event.currentTarget.open !== open) onOpenChange(event.currentTarget.open) }}>
      <summary className="execution-command-summary" onClick={event => { event.preventDefault(); onOpenChange(!open) }}><span className="execution-command-title">{toolLabel(tool)}</span><span className="execution-command-state" data-status={status}>{STATUS_KEYS[status] ? t(STATUS_KEYS[status]) : ''}</span>
        <span className="execution-command-preview">{typeof source === 'string' ? source.replace(/\s+/g, ' ').trim() : ''}</span></summary>{open ? content : null}
    </details> : content}
  </article>
})

const Stage = memo(function Stage(props: RowProps & { item: Extract<ExecutionViewItem, { kind: 'work' }> }) {
  const { projection } = useContext(EnvironmentContext), item = props.item, detail = useDisclosure(item.key)
  const terminal = item.family === 'execute', previousCount = useRef(item.nodes.length)
  const pinPreviousPage = detail.open && detail.choice.page === undefined && item.nodes.length > previousCount.current && Boolean(detail.body.current?.contains(document.activeElement))
  const pageStart = pinPreviousPage ? executionStagePage(previousCount.current).start : detail.choice.page
  const page = executionStagePage(item.nodes.length, pageStart), visible = item.nodes.slice(page.start, page.end)
  useLayoutEffect(() => { if (pinPreviousPage) detail.change({ page: pageStart }); previousCount.current = item.nodes.length }, [item.nodes.length, pinPreviousPage, pageStart])
  const selectedCommand = detail.choice.command === null ? null
    : visible.some(node => node.id === detail.choice.command) ? detail.choice.command : visible.at(-1)?.id
  useScrollFade(detail.body, detail.open, item, terminal)
  let latest = item.nodes.at(-1)!
  for (let i = item.nodes.length - 1; i >= 0; i--) if (active(item.nodes[i])) { latest = item.nodes[i]; break }
  const running = item.tail && item.nodes.some(active), total = stageCounts(item.nodes, item.family)
  const names = item.nodes.map(candidate => candidate.toolName || candidate.content)
  const pureRead = !terminal && names.every(name => name.startsWith('read_file') || name === 'read_tool_result' || name === 'list_directory')
  const pureWeb = !terminal && names.every(name => name === 'web_search' || name === 'web_fetch' || name === 'read_web_source')
  const stageIcon: BrandIconName = terminal ? 'terminal' : pureRead ? 'file' : pureWeb ? 'globe' : 'search'
  const summary = item.family === 'explore' ? total : item.nodes.length === 1 || running ? toolLabel(projection.tool(latest)) : total
  const label = terminal ? t('executionFlow.stage.execute') : pureRead ? t('taskFlow.read.active') : t('executionFlow.stage.explore')
  const minStart = Math.min(...item.nodes.map(candidate => candidate.createdAt))
  const maxEnd = Math.max(...item.nodes.map(candidate => candidate.updatedAt))
  const stageDuration = !running && Number.isFinite(minStart) && Number.isFinite(maxEnd) && maxEnd > minStart ? formatStepSeconds(maxEnd - minStart) : undefined
  const status = running ? 'running' : item.nodes.some(node => ['failed', 'paused', 'interrupted', 'cancelled'].includes(node.status)) ? 'attention' : 'completed'
  const changePage = (start: number | undefined) => detail.perform(() => detail.change({ page: start }))
  return <section {...attributes(props, `execution-stage${detail.open ? ' is-open' : ''}`)} data-family={item.family} data-status={status} data-tool-count={item.nodes.length}>
    <button type="button" className="execution-stage-trigger" ref={detail.trigger} aria-label={t('executionFlow.stage.aria', { kind: label, summary }).trim()} aria-controls={detail.id} aria-expanded={detail.open} onClick={() => detail.toggle()}>
      <Icon name={stageIcon} /><span className={`execution-stage-kind${running ? ' execution-active-text' : ''}`}>{label}</span><span className="execution-stage-summary">{summary}</span>{stageDuration ? <span className="execution-step-duration">{stageDuration}</span> : null}<Icon name="chevron" chevron />
    </button>
    {detail.content(detail.mounted ? <>
      <nav className="execution-stage-pages" aria-label={t('executionFlow.pagination.label')} hidden={page.previous === undefined && page.next === undefined}>
        <button type="button" className="ui-button execution-stage-page" disabled={page.previous === undefined} onClick={() => changePage(page.previous)}>{t('executionFlow.pagination.previous')}</button>
        <span className="execution-stage-range" aria-live="polite">{t('executionFlow.pagination.range', { start: formatNumber(page.start + 1), end: formatNumber(page.end), total: formatNumber(item.nodes.length) })}</span>
        <button type="button" className="ui-button execution-stage-page" disabled={page.next === undefined} onClick={() => changePage(page.next === Math.max(0, item.nodes.length - EXECUTION_STAGE_PAGE_SIZE) ? undefined : page.next)}>{t('executionFlow.pagination.next')}</button>
      </nav>
      {visible.map(node => <StageEntry key={`${node.id}:${detail.choice.epoch || 0}`} node={node} terminal={terminal} multiple={item.nodes.length > 1} group={detail.id} open={selectedCommand === node.id}
        onOpenChange={open => { if (open || selectedCommand === node.id) detail.perform(() => detail.change({ command: open ? node.id : null })) }} />)}
    </> : null, terminal ? 'execution-terminal-body' : '', terminal ? { role: 'region', tabIndex: 0, 'aria-label': t('toolResult.commandDetails') } : {})}
  </section>
})

const FileLine = memo(function FileLine({ tool, facts }: { tool: LinearTaskFlowTool; facts: ExecutionFileFacts }) {
  const { path, count, added, removed, stateKey } = facts
  // The name opens the file in the drawer editor; it falls back to the captured diff when no editor is wired.
  const open = tool.onOpenResource ? () => tool.onOpenResource!({ path: path! }) : tool.result?.changeSummary && tool.onPreviewDiff ? () => tool.onPreviewDiff!(tool.result!.changeSummary!) : undefined
  const lastSep = path ? Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) : -1
  const dirPrefix = path && lastSep >= 0 ? path.slice(0, lastSep + 1) : ''
  const fileBase = path && lastSep >= 0 ? path.slice(lastSep + 1) : path || ''
  return <>
    {path ? <button type="button" className="execution-action-file" title={path} disabled={!open} onClick={open}>{dirPrefix ? <span className="execution-file-dir">{dirPrefix}</span> : null}<span className="execution-file-base">{fileBase}</span></button>
      : count ? <span className="execution-action-file" data-static="true">{t(count === 1 ? 'executionFlow.count.file' : 'executionFlow.count.files', { count: formatNumber(count) })}</span> : null}
    {added !== undefined ? <span className="execution-file-added">+{formatNumber(added)}</span> : null}
    {removed !== undefined ? <span className="execution-file-removed">−{formatNumber(removed)}</span> : null}
    {stateKey ? <span className="execution-file-state">{t(stateKey)}</span> : null}
  </>
})

const PlanCard = memo(function PlanCard(props: RowProps & { plan: { steps: PlanStep[]; failures: string[]; runActive: boolean } }) {
  const { steps, failures, runActive } = props.plan
  return <section {...attributes(props, 'execution-plan linear-flow-tool')}>
    <div className="execution-plan-card" role="list">
      {steps.map(step => {
        const live = step.status === 'in_progress' && runActive
        return <div key={step.id} className="execution-plan-step" data-status={live ? 'in_progress' : step.status} role="listitem">
          <span className="execution-plan-mark" aria-hidden="true">
            {step.status === 'completed' ? <Icon name="check" />
              : live ? <span className="execution-plan-dots"><i /><i /><i /><i /></span>
                : step.status === 'failed' ? <Icon name="close" />
                  : <span className="execution-plan-ring" />}
          </span>
          <span className="execution-plan-title">{step.title}</span>
        </div>
      })}
      {failures.map((message, index) => <p key={index} className="execution-tool-notice is-error">{message}</p>)}
    </div>
  </section>
})

const Action = memo(function Action(props: RowProps & { item: Extract<ExecutionViewItem, { kind: 'node' }> }) {
  const { projection } = useContext(EnvironmentContext), plans = useContext(PlanContext)
  const { node } = props.item, tool = projection.tool(node), detail = useDisclosure(props.item.key)
  const plan = plans.anchors.get(props.item.key)
  if (plan) return <PlanCard {...props} plan={plan} />
  if (plans.hiddenMutations.has(props.item.key)) return <div {...attributes(props, 'execution-plan-mutation')} hidden aria-hidden="true" />
  const facts = executionFileFacts(tool, node)
  const title = facts ? compactFileActionLabel(tool) : toolLabel(tool)
  return <section {...attributes(props, `execution-action linear-flow-tool${detail.open ? ' is-open' : ''}${facts ? ' execution-file-change' : ''}`)}>
    <div className="execution-action-row">
      <button type="button" className="execution-action-trigger" ref={detail.trigger} aria-controls={detail.id} aria-expanded={detail.open} onClick={() => detail.toggle()}>
        <span className="execution-action-icon" dangerouslySetInnerHTML={{ __html: toolActivityIcon(tool.call.name) }} /><span className={`execution-action-title${active(node) ? ' execution-active-text' : ''}`}>{title}</span>{facts ? null : <Icon name="chevron" chevron />}
      </button>
      {facts ? <FileLine tool={tool} facts={facts} /> : null}
      {facts ? <button type="button" className="execution-action-expand" tabIndex={-1} aria-hidden="true" onClick={() => detail.toggle()}><Icon name="chevron" chevron /></button> : null}
    </div>
    {detail.content(detail.mounted ? <DomIsland key={detail.choice.epoch || 0} version={[tool.call, tool.result, node]} preserveFocus create={() => createExecutionToolContent(tool, node)} /> : null)}
  </section>
})

const Process = memo(function Process(props: RowProps & { item: Extract<ExecutionViewItem, { kind: 'process' }> }) {
  const detail = useDisclosure(props.item.key, true), disclosures = useContext(DisclosureContext)
  const stepCount = props.item.children.reduce((total, child) => total + (child.kind === 'work' ? child.nodes.length : child.kind === 'node' && (child.node.kind === 'thinking' || child.node.kind === 'tool') ? 1 : 0), 0)
  const countLabel = stepCount > 0 ? (getLocale().startsWith('zh') ? `${formatNumber(stepCount)} 步` : `${formatNumber(stepCount)} steps`) : undefined
  return <section {...attributes(props, `execution-process${detail.open ? ' is-open' : ''}`)}>
    <button type="button" className="execution-stage-trigger execution-process-trigger" ref={detail.trigger} aria-controls={detail.id} aria-expanded={detail.open} onClick={() => detail.toggle(() => disclosures.collapse(props.item.children))}>
      <Icon name="layers" /><span className="execution-stage-kind">{t('executionFlow.process.label')}</span>{countLabel ? <span className="execution-step-duration">{countLabel}</span> : null}<Icon name="chevron" chevron />
    </button>
    {detail.content(props.item.children.map(item => <ViewRow key={`${item.key}:${disclosures.choices[item.key]?.epoch || 0}`} item={item} />), 'execution-process-body')}
  </section>
})

const ViewRow = memo(function ViewRow(props: RowProps) {
  const item = props.item
  if (item.kind === 'header') return <Header {...props} item={item} />
  if (item.kind === 'process') return <Process {...props} item={item} />
  if (item.kind === 'work') return <Stage {...props} item={item} />
  if (item.kind === 'waiting') { const label = phaseStatusLabel(item.node); return <div {...attributes(props, 'execution-wait')} role="status">
    <div className="execution-thought-trigger execution-wait-trigger"><Icon name="lightbulb" /><span className={`execution-thought-label${item.node.status === 'running' ? ' execution-active-text' : ''}`}>{label === t('taskRun.phase.requesting') ? t('taskRun.phase.thinking') : label}</span></div>
  </div> }
  if (item.node.kind === 'thinking') return <Thought {...props} item={item} />
  if (item.node.kind === 'tool') return <Action {...props} item={item} />
  return <MessageRow {...props} item={item} />
})

interface TimelineHandle {
  revealNode(nodeId: string): void
  revealTurn(turnId: string): void
  revealTarget(target: HTMLElement): void
  resetDisclosureState(): void
  getNodeOffset(nodeId: string): number | undefined
  getNodeOffsets(nodeIds: readonly string[]): Map<string, number>
}
function containsNode(item: ExecutionViewItem, nodeId: string): boolean {
  return item.kind === 'process' ? item.children.some(child => containsNode(child, nodeId)) : item.kind === 'work' ? item.nodes.some(node => node.id === nodeId) : item.kind === 'node' || item.kind === 'waiting' ? item.node.id === nodeId : false
}
function containsTurn(item: ExecutionViewItem, turnId: string): boolean {
  return item.kind === 'process' ? item.children.some(child => containsTurn(child, turnId)) : item.kind === 'work' ? item.nodes.some(node => node.turnId === turnId) : item.kind === 'node' || item.kind === 'waiting' ? item.node.turnId === turnId : false
}
function rowGap(item: ExecutionViewItem, previous?: ExecutionViewItem): number {
  if (item.kind === 'node' && item.node.kind === 'input') return 32
  if (item.kind === 'header' || previous?.kind === 'node' && previous.node.kind === 'input') return 20
  if (item.kind === 'node' && item.node.kind === 'answer') return previous?.kind === 'header' || previous?.kind === 'node' && previous.node.kind === 'thinking' ? 16 : 20
  if (previous?.kind === 'header') return 6
  if (previous && (item.kind === 'work' || item.kind === 'process' || item.kind === 'waiting' || (item.kind === 'node' && (item.node.kind === 'thinking' || item.node.kind === 'tool')))) {
    const prevTrace = previous.kind === 'work' || previous.kind === 'process' || (previous.kind === 'node' && (previous.node.kind === 'thinking' || previous.node.kind === 'tool'))
    if (prevTrace) return 5
  }
  return previous ? 12 : 0
}
function findScrollElement(host: HTMLElement, options: TaskExecutionFlowOptions): HTMLElement {
  const selected = options.getScrollElement?.()
  if (selected) return selected
  let element: HTMLElement | null = host
  while (element) { if (/(auto|scroll)/.test(getComputedStyle(element).overflowY)) return element; element = element.parentElement }
  return host
}

const Timeline = forwardRef(function Timeline({ host, snapshot, environment }: { host: HTMLElement; snapshot: ExecutionViewSnapshot; environment: Environment }, ref: Ref<TimelineHandle>) {
  const [choices, setChoices] = useState<Choices>({}), [revealIndex, setRevealIndex] = useState<number | null>(null)
  const [focusedKey, setFocusedKey] = useState<string | undefined>(undefined)
  const history = snapshot.items.slice(0, snapshot.liveStart), live = snapshot.items.slice(snapshot.liveStart)
  const nodeIndexes = useMemo(() => {
    const result = new Map<string, number>()
    const visit = (item: ExecutionViewItem, index: number) => {
      if (item.kind === 'process') item.children.forEach(child => visit(child, index))
      else if (item.kind === 'work') item.nodes.forEach(node => result.set(node.id, index))
      else if (item.kind === 'node' || item.kind === 'waiting') result.set(item.node.id, index)
    }
    snapshot.items.forEach(visit)
    return result
  }, [snapshot.items])
  const virtualized = history.length > (environment.options.virtualizeAfter ?? 60)
  const heights = useRef(new Map<string, number>()), items = useRef(history)
  items.current = history
  const getScrollElement = useCallback(() => findScrollElement(host, environment.options), [host, environment.options])
  const measureElement = useCallback((element: HTMLElement, entry: ResizeObserverEntry | undefined) => {
    const height = (entry?.borderBoxSize?.[0]?.blockSize ?? element.getBoundingClientRect().height) + (parseFloat(element.style.marginTop) || 0)
    const key = element.dataset.executionKey
    if (key) {
      heights.current.delete(key); heights.current.set(key, height)
      while (heights.current.size > 4000) heights.current.delete(heights.current.keys().next().value!)
    }
    return height
  }, [])
  const focusedIndex = focusedKey ? history.findIndex(item => item.key === focusedKey) : -1
  const getItemKey = useCallback((index: number) => items.current[index]?.key || index, [])
  const estimateSize = useCallback((index: number) => heights.current.get(items.current[index]?.key || '') ?? 80, [])
  const rangeExtractor = useCallback((range: Parameters<typeof defaultRangeExtractor>[0]) => {
    const indexes = defaultRangeExtractor(range)
    if (focusedIndex >= 0) indexes.push(focusedIndex)
    if (revealIndex !== null && revealIndex < items.current.length) indexes.push(revealIndex)
    return [...new Set(indexes)].sort((a, b) => a - b)
  }, [focusedIndex, revealIndex])
  const virtualizer = useVirtualizer({ count: history.length, getScrollElement, enabled: virtualized,
    estimateSize, getItemKey, overscan: 8, measureElement, rangeExtractor,
    initialOffset: () => getScrollElement().scrollTop,
    // TanStack also writes on mount; TranscriptViewport owns that position too.
    scrollToFn: () => {},
  })
  // 位置写入仍归桌面 TranscriptViewport；virtualizer 只负责测量和窗口选择。
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = () => false
  const virtualRows = virtualized ? virtualizer.getVirtualItems() : []
  const visible = virtualized ? virtualRows.map(row => ({ item: history[row.index], index: row.index })) : history.map((item, index) => ({ item, index }))
  const change = useCallback((key: string, next: Choice) => setChoices(previous => ({ ...previous, [key]: { ...previous[key], ...next } })), [])
  const collapse = useCallback((rows: ExecutionViewItem[]) => setChoices(previous => {
    const next = { ...previous }
    const visit = (item: ExecutionViewItem) => { next[item.key] = { open: false, command: null, epoch: (previous[item.key]?.epoch || 0) + 1 }; if (item.kind === 'process') item.children.forEach(visit) }
    rows.forEach(visit); return next
  }), [])
  useLayoutEffect(() => {
    for (const runId of snapshot.newlyFoldedRunIds) {
      const process = snapshot.items.find(item => item.kind === 'process' && item.runId === runId)
      if (process?.kind === 'process') { change(process.key, { open: false }); collapse(process.children) }
    }
  }, [snapshot.newlyFoldedRunIds, change, collapse])
  useEffect(() => {
    const focus = () => {
      let element = document.activeElement instanceof HTMLElement ? document.activeElement : null
      while (element?.parentElement && element.parentElement !== host) element = element.parentElement
      setFocusedKey(element?.parentElement === host ? element.dataset.executionKey : undefined)
    }
    const blur = () => queueMicrotask(focus)
    host.addEventListener('focusin', focus); host.addEventListener('focusout', blur)
    return () => { host.removeEventListener('focusin', focus); host.removeEventListener('focusout', blur) }
  }, [host])
  useLayoutEffect(() => {
    host.dataset.executionHistoryCount = String(history.length)
    host.dataset.executionMountedHistory = String(visible.length)
    host.dataset.executionVirtualized = String(virtualized)
    environment.options.onLayoutChange?.()
  }, [host, history.length, visible.length, virtualized, snapshot.revision, environment.options])
  const reveal = (nodeId: string) => {
    const index = nodeIndexes.get(nodeId)
    if (index === undefined) return
    // The caller flushes this range pin before TranscriptViewport navigates.
    // Revealing a row must not also start the virtualizer's scroll corrections.
    if (virtualized && index < history.length) setRevealIndex(index)
    const open = (item: ExecutionViewItem) => {
      if (item.kind === 'process') { change(item.key, { open: true }); for (const child of item.children) if (containsNode(child, nodeId)) open(child) }
      else if (item.kind === 'work') { const at = item.nodes.findIndex(node => node.id === nodeId); change(item.key, { open: true, page: Math.floor(at / EXECUTION_STAGE_PAGE_SIZE) * EXECUTION_STAGE_PAGE_SIZE, command: nodeId }) }
      else if (item.kind === 'node' && (item.node.kind === 'thinking' || item.node.kind === 'tool')) change(item.key, { open: true })
    }
    open(snapshot.items[index])
  }
  const getNodeOffsets = (nodeIds: readonly string[]) => {
    const offsets = new Map<string, number>(), mounted = new Map<string, HTMLElement>()
    for (const element of host.querySelectorAll<HTMLElement>('[data-task-flow-node-id]')) {
      const id = element.dataset.taskFlowNodeId
      if (id && !mounted.has(id)) mounted.set(id, element)
    }
    const scrollElement = getScrollElement(), viewportTop = scrollElement.getBoundingClientRect().top, scrollTop = scrollElement.scrollTop
    for (const nodeId of nodeIds) {
      const index = nodeIndexes.get(nodeId)
      if (index === undefined) continue
      const element = mounted.get(nodeId)
      if (element) {
        const anchor = element.closest<HTMLElement>('.execution-process:not(.is-open)') || element
        offsets.set(nodeId, anchor.getBoundingClientRect().top - viewportTop + scrollTop)
      } else if (virtualized && index < history.length) {
        const offset = virtualizer.getOffsetForIndex(index, 'start')?.[0]
        if (offset !== undefined) offsets.set(nodeId, offset)
      }
    }
    return offsets
  }
  useImperativeHandle(ref, () => ({
    revealNode: reveal,
    revealTurn(turnId) { const item = snapshot.items.find(item => containsTurn(item, turnId)); if (!item) return; const nodes = item.kind === 'node' ? [item.node] : item.kind === 'work' ? item.nodes : item.kind === 'process' ? item.children.flatMap(child => child.kind === 'node' ? [child.node] : child.kind === 'work' ? child.nodes : []) : []; const node = nodes.find(node => node.turnId === turnId); if (node) reveal(node.id) },
    revealTarget(target) { const id = target.closest<HTMLElement>('[data-task-flow-node-id]')?.dataset.taskFlowNodeId; if (id) reveal(id) },
    resetDisclosureState() { collapse(snapshot.items) },
    getNodeOffsets,
    getNodeOffset(nodeId) { return getNodeOffsets([nodeId]).get(nodeId) },
  }))
  // 钉住的焦点/导航行可能位于窗口之外；每个不连续区间用独立 spacer 保留真实总高度。
  let previousEnd = 0
  const historicalContent = virtualized ? virtualRows.flatMap(row => {
    const gap = Math.max(0, row.start - previousEnd); previousEnd = row.end
    return [gap > 0 ? <div key={`spacer:${row.index}`} data-execution-owned="true" data-execution-spacer="before" style={{ height: gap, flex: '0 0 auto', pointerEvents: 'none' }} aria-hidden="true" /> : null,
      <ViewRow key={history[row.index].key} item={history[row.index]} index={row.index} gap={rowGap(history[row.index], snapshot.items[row.index - 1])} measure={virtualizer.measureElement} />]
  }) : visible.map(({ item, index }) => <ViewRow key={item.key} item={item} gap={rowGap(item, snapshot.items[index - 1])} />)
  const remaining = virtualized ? Math.max(0, virtualizer.getTotalSize() - previousEnd) : 0
  const planState = useMemo(() => buildPlanProjection(snapshot.items, environment), [snapshot.items, snapshot.revision, environment])
  const disclosureState = useMemo(() => ({ choices, change, collapse }), [choices, change, collapse])
  const children = [...historicalContent,
    remaining > 0 ? <div key="history-after" data-execution-owned="true" data-execution-spacer="after" style={{ height: remaining, flex: '0 0 auto', pointerEvents: 'none' }} aria-hidden="true" /> : null,
    ...live.map((item, index) => <ViewRow key={item.key} item={item} gap={rowGap(item, snapshot.items[snapshot.liveStart + index - 1])} />)]
  return <EnvironmentContext.Provider value={environment}><PlanContext.Provider value={planState}><DisclosureContext.Provider value={disclosureState}>
    {children}
  </DisclosureContext.Provider></PlanContext.Provider></EnvironmentContext.Provider>
})

export function createTaskExecutionFlowRenderer(host: HTMLElement, options: TaskExecutionFlowOptions) {
  const projection = new TaskExecutionProjection(options)
  // Portal 不清空 host，保留 viewport reserve、待提交输入和请求/错误卡等外部兄弟节点。
  const control = document.createElement('div')
  control.hidden = true
  control.dataset.executionOwned = 'true'
  control.dataset.executionReactRoot = 'true'
  host.append(control)
  const root = createRoot(control)
  let handle: TimelineHandle | null = null, generation = 0, disposed = false, conversationId = ''
  let environment: Environment = { options, projection, initialPaint: true, renderEpoch: 0 }
  const findNode = (id: string) => [...host.querySelectorAll<HTMLElement>('[data-task-flow-node-id]')].find(element => element.dataset.taskFlowNodeId === id) || null
  return {
    render(state: TaskFlowProjectionState, force = false) {
      if (disposed) throw new Error('Task execution renderer has been disposed')
      host.classList.add('linear-task-flow', 'execution-flow')
      const result = projection.project(state)
      if (conversationId !== state.conversationId) { generation++; conversationId = state.conversationId }
      const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null
      const focusedRun = focused?.closest<HTMLElement>('[data-run-id]')?.dataset.runId
      if (force || result.snapshot.initialPaint !== environment.initialPaint) environment = { ...environment, initialPaint: result.snapshot.initialPaint, renderEpoch: environment.renderEpoch + (force ? 1 : 0) }
      flushSync(() => root.render(createPortal(<Timeline key={`${conversationId}:${generation}`} ref={value => { handle = value }} host={host} snapshot={result.snapshot} environment={environment} />, host)))
      if (focusedRun && result.snapshot.newlyFoldedRunIds.includes(focusedRun) && focused && !focused.isConnected) {
        [...host.querySelectorAll<HTMLButtonElement>('.execution-process-trigger')].find(trigger => trigger.closest<HTMLElement>('[data-run-id]')?.dataset.runId === focusedRun)?.focus({ preventScroll: true })
      }
      return { structureChanged: result.structureChanged, changedRunIds: result.changedRunIds }
    },
    prepareForInput() { projection.prepareForInput() },
    revealTarget(target: HTMLElement) { flushSync(() => handle?.revealTarget(target)) },
    revealNode(nodeId: string): HTMLElement | null { flushSync(() => handle?.revealNode(nodeId)); return findNode(nodeId) },
    revealTurn(turnId: string): HTMLElement | null { flushSync(() => handle?.revealTurn(turnId)); return [...host.querySelectorAll<HTMLElement>('[data-turn-id]')].find(element => element.dataset.turnId === turnId) || null },
    getNodeOffset(nodeId: string): number | undefined { return handle?.getNodeOffset(nodeId) },
    getNodeOffsets(nodeIds: readonly string[]): Map<string, number> { return handle?.getNodeOffsets(nodeIds) || new Map() },
    resetDisclosureState() { flushSync(() => handle?.resetDisclosureState()) },
    clear() { flushSync(() => root.render(null)); projection.clear(); handle = null; generation++; conversationId = ''; delete host.dataset.executionHistoryCount; delete host.dataset.executionMountedHistory; delete host.dataset.executionVirtualized },
    dispose() { if (disposed) return; disposed = true; root.unmount(); control.remove(); projection.clear(); handle = null },
  }
}
