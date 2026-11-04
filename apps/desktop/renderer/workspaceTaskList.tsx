import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { createPortal, flushSync } from 'react-dom'
import { formatNumber, t } from '@fluxagent/i18n'
import type { WorkbenchSnapshot } from '@fluxagent/workbench'
import { taskDisplayTitle } from '../conversationPolicy'
import type { WorkspaceConversationGroup } from './workspaceConversationProjection'
import { workspaceDropOrder } from './workspaceDrop'

type Conversation = WorkspaceConversationGroup['conversations'][number]
type Runtime = WorkbenchSnapshot['conversationRuntimes'][number]
export interface WorkspaceMenuAction { label: string; glyph: string; run(): void | Promise<void> }
export interface WorkspaceTaskListModel {
  groups: WorkspaceConversationGroup[]
  runtimes: Map<string, Runtime>
  currentId: string
  query: string
  expanded: Record<string, boolean>
  showAll: ReadonlySet<string>
}
interface Actions {
  icon(name: string): string
  time(at: number): string
  switchConversation(id: string): void | Promise<void>
  renameConversation(conversation: Conversation): void | Promise<void>
  deleteConversation(conversation: Conversation): void | Promise<void>
  createConversation(group: WorkspaceConversationGroup, button: HTMLButtonElement): void | Promise<void>
  workspaceMenu(group: WorkspaceConversationGroup): WorkspaceMenuAction[]
  removeWorkspace(group: WorkspaceConversationGroup): void | Promise<void>
  expand(key: string, expanded: boolean): void
  overflow(key: string, expanded: boolean): void
  move(source: string, target: string, after: boolean): void
  error(error: unknown): void
  layout(): void
}
const Glyph = memo(function Glyph({ name, icon }: { name: string; icon: Actions['icon'] }) {
  const svg = icon(name).replace(/^<span\b[^>]*>([\s\S]*)<\/span>$/, '$1')
  return <span className={`icon icon-${name}`} aria-hidden="true" dangerouslySetInnerHTML={{ __html: svg }} />
})
function ActionButton({ className, glyph, label, disabled, action, actions }: {
  className: string; glyph: string; label: string; disabled?: boolean
  action(button: HTMLButtonElement): void | Promise<void>; actions: Actions
}) {
  return <button type="button" className={`sidebar-action ${className}`} title={label} aria-label={label} disabled={disabled}
    onClick={event => { event.stopPropagation(); void Promise.resolve(action(event.currentTarget)).catch(actions.error) }}>
    <Glyph name={glyph} icon={actions.icon} />
  </button>
}
function ContextMenu({ anchor, items, actions, close }: {
  anchor: HTMLButtonElement; items: WorkspaceMenuAction[]; actions: Actions; close(restore?: boolean): void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<CSSProperties>({ visibility: 'hidden', position: 'fixed' })
  useLayoutEffect(() => {
    const menu = ref.current!
    const bounds = menu.getBoundingClientRect(), rect = anchor.getBoundingClientRect()
    setPosition({ position: 'fixed', left: Math.max(8, Math.min(rect.right - bounds.width, innerWidth - bounds.width - 8)),
      top: Math.max(8, Math.min(rect.bottom + 4, innerHeight - bounds.height - 8)) })
    anchor.setAttribute('aria-expanded', 'true')
    return () => { anchor.setAttribute('aria-expanded', 'false') }
  }, [anchor])
  useLayoutEffect(() => {
    if (position.visibility !== 'hidden') ref.current?.querySelector<HTMLButtonElement>('button')?.focus()
  }, [anchor, position.visibility])
  useEffect(() => {
    const outside = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node) && !anchor.contains(event.target as Node)) close() }
    const dismiss = () => close()
    document.addEventListener('pointerdown', outside)
    window.addEventListener('resize', dismiss)
    return () => { document.removeEventListener('pointerdown', outside); window.removeEventListener('resize', dismiss) }
  }, [anchor, close])
  return createPortal(<div ref={ref} className="conversation-menu" role="menu" aria-label={anchor.getAttribute('aria-label') || ''} style={position}
    onKeyDown={event => {
      event.stopPropagation()
      if (event.key === 'Escape' || event.key === 'Tab') { if (event.key === 'Escape') event.preventDefault(); close(true); return }
      const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')]
      const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
      const next = event.key === 'ArrowDown' ? (at + 1) % buttons.length : event.key === 'ArrowUp' ? (at + buttons.length - 1) % buttons.length
        : event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : -1
      if (next >= 0) { event.preventDefault(); buttons[next]?.focus() }
    }}>
    {items.map(item => <button type="button" role="menuitem" key={item.label} onClick={event => {
      event.stopPropagation(); close(true); void Promise.resolve(item.run()).catch(actions.error)
    }}><Glyph name={item.glyph} icon={actions.icon} /><span>{item.label}</span></button>)}
  </div>, document.body)
}
const ConversationRow = memo(function ConversationRow({ conversation, runtime, current, actions }: {
  conversation: Conversation; runtime?: Runtime; current: boolean; actions: Actions
}) {
  const title = taskDisplayTitle(conversation), status = runtime?.status
  const running = status && ['running', 'paused', 'awaiting-action'].includes(status)
  const className = `${current ? ' active' : ''}${status && status !== 'ready' ? ` ${status}` : ''}`
  const time = status === 'running' ? t('workbench.conversation.status.working') : status === 'paused' ? t('workbench.conversation.status.paused')
    : status === 'awaiting-action' ? t('workbench.conversation.status.approval') : actions.time(conversation.updatedAt)
  return <div className={`conversation-row${className}`}>
    <button type="button" className={`conversation${className}`} data-conversation-id={conversation.id} title={title} aria-current={current ? 'page' : undefined}
      onClick={() => { void Promise.resolve(actions.switchConversation(conversation.id)).catch(actions.error) }}>
      <span className="conversation-copy"><strong>{title}</strong><time>{time}</time></span>
    </button>
    <div className="conversation-actions">
      <ActionButton className="conversation-rename" glyph="edit" label={t('workbench.conversation.renameAction', { title })} actions={actions} action={() => actions.renameConversation(conversation)} />
      <ActionButton className="conversation-delete danger" glyph="trash" label={running ? t('workbench.conversation.stopBeforeDelete') : t('workbench.conversation.deleteAction', { title })}
        disabled={Boolean(running)} actions={actions} action={() => actions.deleteConversation(conversation)} />
    </div>
  </div>
}, (before, after) => before.current === after.current && before.runtime?.status === after.runtime?.status && before.actions === after.actions
  && before.conversation.id === after.conversation.id && before.conversation.title === after.conversation.title
  && before.conversation.titleSource === after.conversation.titleSource && before.conversation.turnCount === after.conversation.turnCount
  && Math.floor(before.conversation.updatedAt / 60_000) === Math.floor(after.conversation.updatedAt / 60_000))

function AnimatedTaskList({ expanded, className, innerClassName, children }: {
  expanded: boolean; className: string; innerClassName: string; children: ReactNode
}) {
  const host = useRef<HTMLDivElement>(null)
  const [present, setPresent] = useState(expanded), [open, setOpen] = useState(expanded)
  useLayoutEffect(() => {
    if (expanded) {
      setPresent(true)
      // Measure the mounted rows at 0fr before starting their height transition.
      if (host.current) void host.current.offsetHeight
      setOpen(true)
      return
    }
    setOpen(false)
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setPresent(false); return }
    // Keep the rows for the 280ms exit, then release the hidden task tree.
    const timer = window.setTimeout(() => flushSync(() => setPresent(false)), 300)
    return () => window.clearTimeout(timer)
  }, [expanded])
  return <div ref={host} className={`${className}${open ? ' expanded' : ''}`} aria-hidden={!expanded} inert={!expanded}
    onTransitionEnd={event => {
      if (event.target === host.current && event.propertyName === 'grid-template-rows' && !expanded) setPresent(false)
    }}>
    <div className={innerClassName}>{(expanded || present) && children}</div>
  </div>
}

function TaskList({ model, actions, controls }: { model: WorkspaceTaskListModel; actions: Actions; controls: { close?: (restore?: boolean) => void } }) {
  const [dragging, setDragging] = useState('')
  const [drop, setDrop] = useState<{ key: string; after: boolean } | null>(null)
  const [menu, setMenu] = useState<{ anchor: HTMLButtonElement; items: WorkspaceMenuAction[] } | null>(null)
  const close = (restore = false) => { if (restore && menu?.anchor.isConnected) menu.anchor.focus({ preventScroll: true }); setMenu(null) }
  controls.close = close
  useEffect(() => () => { controls.close = undefined }, [controls])
  useLayoutEffect(actions.layout, [model, actions])
  const dropAt = (group: WorkspaceConversationGroup, target: HTMLElement, clientY: number) => {
    const rect = target.getBoundingClientRect(), after = clientY >= rect.top + rect.height / 2
    return workspaceDropOrder(model.groups.map(group => group.key), dragging, group.key, after) ? { key: group.key, after } : null
  }
  return <>
    {model.groups.map((group, index) => {
      const expanded = Boolean(model.query || model.expanded[group.key]), showAll = Boolean(model.query || model.showAll.has(group.key))
      return <section key={group.key} className={`workspace-task-group${group.containsCurrent ? ' contains-current' : ''}${expanded ? ' expanded' : ''}${!group.conversations.length ? ' is-empty' : ''}${dragging === group.key ? ' workspace-dragging' : ''}${drop?.key === group.key ? drop.after ? ' workspace-drop-after' : ' workspace-drop-before' : ''}`}
        data-workspace-key={group.key}
        onDragOver={event => { if (!dragging) return; const next = dropAt(group, event.currentTarget, event.clientY); setDrop(next); event.dataTransfer.dropEffect = next ? 'move' : 'none'; if (next) event.preventDefault() }}
        onDragLeave={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDrop(null) }}
        onDrop={event => { event.preventDefault(); const next = dropAt(group, event.currentTarget, event.clientY); const source = dragging; setDragging(''); setDrop(null); if (next) actions.move(source, group.key, next.after) }}>
        <div className="workspace-task-group-header">
          <button type="button" className="workspace-task-group-toggle" draggable aria-expanded={expanded}
            aria-label={t('workbench.conversation.groupTasks', { name: group.name, count: formatNumber(group.conversations.length) })}
            aria-description={t('workbench.conversation.reorderHint')} title={group.path || group.name}
            onClick={() => { if (!model.query) actions.expand(group.key, !expanded) }}
            onKeyDown={event => { if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return; event.preventDefault(); const down = event.key === 'ArrowDown'; const target = model.groups[index + (down ? 1 : -1)]; if (target) actions.move(group.key, target.key, down) }}
            onDragStart={event => { setDragging(group.key); event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('application/x-fluxagent-workspace', group.key); close() }}
            onDragEnd={() => { setDragging(''); setDrop(null) }}><Glyph name="workspace" icon={actions.icon} /><strong>{group.name}</strong></button>
          {group.projectId && <>
            <ActionButton className="workspace-task-group-create" glyph="plus" label={t('workbench.conversation.groupNewTask', { name: group.name })} actions={actions} action={button => actions.createConversation(group, button)} />
            <button type="button" className="sidebar-action workspace-task-group-more" title={t('workbench.conversation.groupMore', { name: group.name })}
              aria-label={t('workbench.conversation.groupMore', { name: group.name })} aria-haspopup="menu" aria-expanded={menu?.anchor.dataset.workspaceMenu === group.key}
              data-workspace-menu={group.key} onClick={event => { const anchor = event.currentTarget; if (menu?.anchor === anchor) close(true); else setMenu({ anchor, items: actions.workspaceMenu(group) }) }}><Glyph name="more" icon={actions.icon} /></button>
            <ActionButton className="workspace-task-group-remove danger" glyph="trash" label={t('workbench.conversation.removeWorkspace', { name: group.name })} actions={actions}
              action={() => { close(); return actions.removeWorkspace(group) }} />
          </>}
        </div>
        <AnimatedTaskList expanded={expanded} className="workspace-task-group-conversations" innerClassName="workspace-task-group-conversations-inner">
          {group.projectId && !group.conversations.length && <p className="workspace-task-group-empty">{t('workbench.conversation.none')}</p>}
          {group.conversations.slice(0, 5).map(conversation => <ConversationRow key={conversation.id} conversation={conversation} runtime={model.runtimes.get(conversation.id)} current={conversation.id === model.currentId} actions={actions} />)}
          {group.conversations.length > 5 && <>
            <AnimatedTaskList expanded={showAll} className="workspace-task-overflow-items" innerClassName="workspace-task-overflow-inner">
              {group.conversations.slice(5).map(conversation => <ConversationRow key={conversation.id} conversation={conversation} runtime={model.runtimes.get(conversation.id)} current={conversation.id === model.currentId} actions={actions} />)}
            </AnimatedTaskList>
            {!model.query && <button className="workspace-task-overflow" type="button" aria-expanded={showAll} onClick={() => actions.overflow(group.key, !showAll)}>{t(showAll ? 'workbench.conversation.collapse' : 'workbench.conversation.showMore')}</button>}
          </>}
        </AnimatedTaskList>
      </section>
    })}
    {!model.groups.length && <p className="workspace-task-empty">{t(model.query ? 'workbench.conversation.noneMatching' : 'workbench.conversation.noneInWorkspace')}</p>}
    {menu && <ContextMenu anchor={menu.anchor} items={menu.items} actions={actions} close={close} />}
  </>
}
export function createWorkspaceTaskList(host: HTMLElement, actions: Actions) {
  const root = createRoot(host), controls: { close?: (restore?: boolean) => void } = {}
  let disposed = false
  return {
    render(model: WorkspaceTaskListModel) { if (!disposed) flushSync(() => root.render(<TaskList model={model} actions={actions} controls={controls} />)) },
    closeMenu(restore = false) { controls.close?.(restore) },
    dispose() { if (disposed) return; disposed = true; root.unmount() },
  }
}
