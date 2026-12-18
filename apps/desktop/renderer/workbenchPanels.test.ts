import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkbenchSnapshot } from '@fluxagent/workbench'
import { setLocalePreference, translateForLocale } from '@fluxagent/i18n'
import { brandIcon } from '../../../packages/renderer/src/brandIcons'
import {
  GIT_DIFF_VIEW_MODE_STORAGE_KEY,
  renderGitPanel,
  renderStructuredGitDiff,
  resetGitPanelState,
  type WorkbenchPanelActions,
} from './workbenchPanels'

describe('workbench task panel product boundary', () => {
  const source = readFileSync(new URL('./workbenchPanels.ts', import.meta.url), 'utf8')
  const workbenchSource = [
    './workbench.ts',
    './workbenchShell.ts',
    './workbenchIcons.ts',
    './workbenchAttachments.ts',
    './workbenchWorkflowSurface.ts',
    './workbenchNavigatorController.ts',
    './workbenchHistoryRewrite.ts',
    './workbenchSidebarController.ts',
    './workbenchTranscriptController.ts',
    './workbenchInspectorController.ts',
    './workbenchComposerController.ts',
    './workbenchShortcuts.ts',
  ].map(file => readFileSync(new URL(file, import.meta.url), 'utf8')).join('\n')
  const workspaceTaskListSource = readFileSync(new URL('./workspaceTaskList.tsx', import.meta.url), 'utf8')
  const navigatorViewSource = readFileSync(new URL('./conversationNavigatorView.tsx', import.meta.url), 'utf8')
  const navigatorProjectionSource = readFileSync(new URL('./conversationNavigator.ts', import.meta.url), 'utf8')
  const executionEntrySource = readFileSync(new URL('../../../packages/renderer/src/taskExecutionFlow.ts', import.meta.url), 'utf8')
  const executionReactSource = readFileSync(new URL('../../../packages/renderer/src/taskExecutionFlowReact.tsx', import.meta.url), 'utf8')
  const executionProjectionSource = readFileSync(new URL('../../../packages/renderer/src/taskExecutionProjection.ts', import.meta.url), 'utf8')
  const terminalPanelSource = readFileSync(new URL('./terminalPanel.ts', import.meta.url), 'utf8')
  const executionStyles = readFileSync(new URL('../../../packages/renderer/src/taskExecutionFlow.css', import.meta.url), 'utf8')
  const styles = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')

  it.each([
    ['panel.steps', 'Steps', '步骤'],
    ['panel.terminalProcesses', 'Terminal processes', '终端进程'],
    ['panel.needsAttention', 'Needs your attention', '需要你处理'],
    ['panel.result', 'Result', '结果'],
    ['desktop.newTask', 'New task', '新建任务'],
    ['desktop.workbench', 'Workbench', '工作台'],
    ['settings.fullAccess', 'Full access', '完全访问'],
    ['panel.parallel', 'Parallel', '并行'],
  ] as const)('keeps %s available in both desktop locales', (key, english, chinese) => {
    expect(translateForLocale('en', key)).toBe(english)
    expect(translateForLocale('zh-CN', key)).toBe(chinese)
  })

  it('does not expose internal execution logs in the product panel', () => {
    expect(source).not.toContain('活动证据')
    expect(source).not.toContain('条证据')
    expect(source).not.toContain('renderWorkActivityRow')
    expect(source).not.toContain('activity.path')
    expect(source).not.toContain('activity.attempt')
  })

  it('keeps only semantic steps, user action, and result sections', () => {
    expect(source).toContain("section(t('panel.steps'))")
    expect(source).toContain("section(t('panel.terminalProcesses')")
    expect(source).toContain("t('panel.needsAttention')")
    expect(source).toContain("t('panel.result')")
  })

  it('keeps task surfaces independent from the work drawer', () => {
    expect(workbenchSource).not.toContain('task-companion')
    expect(workbenchSource).not.toContain('id="work-plan-dock"')
    expect(workbenchSource.match(/id="inspector-toggle"/g) ?? []).toHaveLength(1)
    expect(workbenchSource).toContain('class="icon-button work-drawer-toggle" id="inspector-toggle"')
    expect(workbenchSource.indexOf('</main>')).toBeLessThan(workbenchSource.indexOf('id="inspector-toggle"'))
    expect(workbenchSource).not.toContain('id="inspector-close"')
    expect(workbenchSource).not.toContain("icon('summary')")
    expect(workbenchSource).not.toContain('task-panel-toggle')
    expect(styles).not.toContain('.task-companion')
    expect(workbenchSource).toContain('createComputerControls(app, bridge')
    expect(styles).not.toContain('runtime-status-pulse')
    expect(workbenchSource).not.toContain('inspectorDismissedConversationIds')
    expect(workbenchSource).toContain('<div class="workbench-surface">')
    expect(workbenchSource.indexOf('<main class="main-panel"')).toBeLessThan(workbenchSource.indexOf('<aside class="inspector"'))
    expect(styles).toMatch(/\.workbench-surface \{[\s\S]*?z-index: 2;[\s\S]*?display: flex;/)
    expect(styles).toMatch(/\.sidebar \{[\s\S]*?z-index: 1;/)
    expect(styles).toContain('border: var(--hairline) solid var(--border-subtle);')
    expect(styles).not.toMatch(/\.sidebar \{[^}]*box-shadow: [1-9]\d*px 0/)
    expect(styles).toContain('.inspector { position: relative;')
    expect(styles).toMatch(/grid-template-columns: \d+px minmax\(0, 1fr\);/)
    expect(styles).toContain('--sidebar-row-height: 32px;')
    expect(styles).toContain('--sidebar-row-radius: var(--radius-row);')
    expect(styles).toContain('--sidebar-row-padding: 8px;')
    expect(workbenchSource).toContain('<div class="window-sidebar-control">')
    expect(workbenchSource).toContain('<button class="icon-button window-sidebar-toggle" id="sidebar-toggle"')
    expect(workbenchSource).toContain('<div class="sidebar-titlebar-drag-region" aria-hidden="true"></div>')
    expect(workbenchSource.match(/id="sidebar-toggle"/g) ?? []).toHaveLength(1)
    expect(workbenchSource).not.toContain('id="sidebar-reopen-toggle"')
    expect(workbenchSource).not.toContain('class="sidebar-heading"')
    expect(styles).toContain('width: 41px; height: var(--titlebar-height); padding-bottom: 1px; place-items: center; pointer-events: auto; -webkit-app-region: no-drag;')
    expect(styles).toContain('.platform-macos .sidebar { -webkit-app-region: no-drag; }')
    expect(styles).toContain('.platform-macos .sidebar-titlebar-drag-region { position: absolute; top: 0; right: 0; left: 131px;')
    expect(styles).toContain('.platform-macos .window-sidebar-control { left: 90px; }')
    expect(styles).toContain('.platform-macos .desktop-shell.sidebar-collapsed .topbar { padding-left: 142px; }')
    expect(styles).toContain('justify-content: flex-start; gap: 8px; padding: 0 var(--window-actions-inset) 0 18px;')
    expect(workbenchSource).toContain("const sidebarCollapsedStorageKey = 'fluxagent.sidebar.collapsed:v1'")
    expect(workbenchSource).toContain("event.key.toLowerCase() === 'b'")
    expect(styles).toContain('.desktop-shell.sidebar-collapsed { grid-template-columns: 0 minmax(0, 1fr); }')
    expect(styles).toContain('transition: grid-template-columns var(--motion-panel) var(--ease-panel);')
    expect(styles).toContain('.sidebar-history { position: relative; display: flex; min-height: 0; flex: 1 1 auto; flex-direction: column; padding-top: 0; border-top: 0; }')
    expect(styles).toContain('.conversation time { display: none;')
    expect(styles).toContain('.sidebar-nav-item.active { color: var(--text); background: var(--surface-selected);')
    expect(styles).not.toContain('.conversation-row.active { animation:')
    expect(workbenchSource).toContain("${icon('newConversation')}<span>${t('desktop.newTask')}</span>")

    expect(workbenchSource).not.toContain('data-view="plugins"')
    // React 接管任务行后，展开与 inert 的所有者在组件，工作台仍负责投影和刷新门禁。
    expect(workbenchSource).toContain("createWorkspaceTaskList(app.querySelector<HTMLDivElement>('#conversation-list')!, {")
    expect(workbenchSource).toContain('workspaceTaskList.render({ groups, runtimes, currentId: snapshot.conversation.id')
    expect(workspaceTaskListSource).toContain('<AnimatedTaskList expanded={expanded} className="workspace-task-group-conversations" innerClassName="workspace-task-group-conversations-inner">')
    expect(workspaceTaskListSource).toContain("className={`${className}${open ? ' expanded' : ''}`} aria-hidden={!expanded} inert={!expanded}")
    expect(workspaceTaskListSource).toContain('actions.expand(group.key, !expanded)')
    expect(workbenchSource).toContain('const listSignature = conversationListSignature()')
    expect(workbenchSource).toContain('if (listSignature === renderedConversationListSignature) return')
    expect(workbenchSource).toContain('renderedConversationListSignature = listSignature')
    expect(styles).toContain('grid-template-rows: 0fr; opacity: 0; pointer-events: none;')
    expect(styles).toContain('.workspace-task-group-conversations.expanded { grid-template-rows: 1fr;')
    expect(styles).toContain('.workspace-task-group-conversations-inner { min-height: 0; overflow: hidden; }')
    expect(workbenchSource).toContain("const workbenchSurface = app.querySelector<HTMLDivElement>('.workbench-surface')!")
    expect(workbenchSource).toContain('return workbenchSurface.clientWidth')
    expect(styles).not.toContain('.desktop-shell.inspector-open .main-panel { margin-right:')
  })

  it('keeps conversation navigation independent from the reading axis', () => {
    expect(workbenchSource).toContain('id="conversation-navigator"')
    expect(workbenchSource).not.toContain("conversationNavigator.style.setProperty('--conversation-navigator-left'")
    expect(workbenchSource).toContain('createConversationNavigatorMarkers(conversationNavigatorMarkers, {')
    expect(navigatorViewSource).toContain('conversationNavigatorMarkerVisual(index, preview)')
    expect(navigatorViewSource).toContain('key={entry.nodeId}')
    expect(workbenchSource).toContain('jumpToConversationNavigatorTarget(entry)')
    // 目录从消息事实配对输入与回答，包含尚未挂载的历史行，不能再扫描 DOM 配对。
    expect(workbenchSource).toContain('conversationNavigatorDirectory(taskFlowProjection)')
    expect(navigatorProjectionSource).toContain("if (node?.kind === 'input')")
    expect(navigatorProjectionSource).toContain("node?.kind === 'answer' && current && node.content.trim()")
    expect(navigatorProjectionSource).toContain('current.answerNodeId = node.id')
    expect(workbenchSource).toContain('directory.length >= conversationNavigatorMinimumItems')
    expect(workbenchSource).toContain('transcriptBounds.left - mainBounds.left >= 48')
    expect(workbenchSource).toContain('taskExecutionFlowRenderer.revealNode(entry.nodeId)')
    expect(workbenchSource).toContain('transcriptViewport.navigate(target)')
    expect(workbenchSource).toContain("event.key === 'ArrowUp' || event.key === 'ArrowDown'")
    expect(workbenchSource).not.toContain('minorCount / 56')
    expect(styles).toContain('.conversation-navigator { position: absolute;')
    expect(styles).toContain('left: 16px;')
    expect(styles).toContain('height: 10px; min-height: 10px; flex: 0 0 10px;')
    expect(styles).toContain('width: 26px; height: 2px;')
    expect(styles).toContain('scaleX(var(--conversation-navigator-marker-scale, .2308))')
    expect(styles).toContain('max-height: min(70vh, 640px, calc(100% - 32px));')
    expect(styles).toContain('.conversation-navigator-markers.scrubbing')
    expect(styles).toContain('.conversation-navigator-popover')
    expect(styles).not.toContain('.conversation-navigator-track::before')
    expect(styles).not.toContain('.conversation-navigator-viewport')
  })

  it('keeps the topbar focused on the current task title', () => {
    expect(workbenchSource).toContain("<div class=\"breadcrumb\" id=\"breadcrumb\"><strong id=\"breadcrumb-title\">${t('desktop.workbench')}</strong></div>")
    expect(workbenchSource).not.toContain('id="breadcrumb-workspace"')
    expect(workbenchSource).toContain("breadcrumb.setAttribute('aria-label', title)")
  })

  it('coordinates task entry and creation without a top loading line', () => {
    expect(workbenchSource).toContain("function beginConversationTransition(kind: 'switch' | 'new'")
    expect(workbenchSource).toContain('function finishConversationTransition(transitionId: number, succeeded: boolean)')
    expect(workbenchSource).toContain("beginConversationTransition('switch', id)")
    expect(workbenchSource).toContain("beginConversationTransition('new', '', newTaskButton)")
    expect(workspaceTaskListSource).toContain('action={button => actions.createConversation(group, button)}')
    expect(workbenchSource).toContain('async createConversation(group, trigger)')
    expect(workbenchSource).toContain("beginConversationTransition('new', '', trigger)")
    expect(workbenchSource).toContain("mainScroll.setAttribute('aria-busy', 'true')")
    expect(styles).toContain('.conversation-row.navigation-pending::after,')
    expect(workbenchSource).toContain('destination !== conversationBeforeTransition')
    expect(workbenchSource).toContain('currentSnapshot?.conversation.id === destination) revealConversationView()')
    expect(styles).not.toContain('@keyframes conversation-surface-enter')
    expect(workbenchSource).not.toContain('conversation-transition-indicator')
    expect(styles).not.toContain('.conversation-transition-progress')
    expect(styles).not.toContain('@keyframes conversation-loading-progress')
  })

  it('hosts the multi-session terminal inside the work drawer', () => {
    expect(workbenchSource).toContain('class="icon-button terminal-toggle" id="terminal-toggle"')
    expect(workbenchSource).toContain('class="terminal-panel" id="terminal-panel"')
    expect(workbenchSource).toContain('createTerminalPanel(')
    expect(workbenchSource).toContain("event.key.toLowerCase() === 'j'")
    expect(workbenchSource).toContain("{ tab: 'terminal', label: t('desktop.terminal'), iconName: 'terminal' }")
    expect(terminalPanelSource).toContain("bridge.terminalCreate()")
    expect(terminalPanelSource).toContain("bridge.terminalResize(client.session.id, cols, rows)")
    expect(terminalPanelSource).toContain("bridge.terminalClose(sessionId)")
    expect(terminalPanelSource).toContain("bridge.onTerminalEvent(handleTerminalEvent)")
    expect(terminalPanelSource).toContain("new Terminal({")
    expect(terminalPanelSource).toContain("new FitAddon()")
    expect(terminalPanelSource).not.toContain('terminal-shell-badge')
    expect(terminalPanelSource).not.toContain('session.shell')
    expect(terminalPanelSource).not.toContain('session.title')
    expect(terminalPanelSource).toContain("const displayTitle = t('terminal.session', { index: formatNumber(index + 1) })")
    expect(terminalPanelSource).toContain("terminalIcon.innerHTML = panelIcon('terminal')")
    expect(styles).toContain('.terminal-tab-icon { display: inline-grid;')
    expect(styles).not.toContain('.terminal-tab-status')
    expect(terminalPanelSource).toContain('resizeObserver.observe(stage)')
    expect(styles).toContain('.terminal-tab-slot.active')
    expect(styles).toContain('html[data-theme="dark"] .terminal-panel { background: var(--code-surface); }')
  })

  it('uses a quiet three-state composer action', () => {
    expect(workbenchSource).toContain('presentComposerRunButton({')
    expect(workbenchSource).toContain('submissionPauseRequested = true')
    expect(workbenchSource).toContain("app.querySelector('#run-button')?.addEventListener('click', activateRunButton)")
    expect(workbenchSource).toContain("@fluxagent/renderer/brandIcons")
    expect(brandIcon('sendUp')).not.toBe(brandIcon('pauseBlock'))
    expect(styles).toContain('.run-button { display: inline-grid; width: 28px; height: 28px;')
    expect(styles).toContain('.run-button[data-action="pause"] { color: var(--accent-contrast); background: var(--accent-solid); }')
    expect(styles).not.toContain('#5a49e6')
    expect(styles).not.toContain('rgba(25,14,48,.25)')
    expect(styles).toContain('.run-button:disabled { color: var(--faint);')
    expect(styles).not.toContain('runtime-button-breathe')
  })

  it('handles approval switching at workbench scope while preserving modal keyboard navigation', () => {
    const inputHandler = workbenchSource.slice(
      workbenchSource.indexOf("taskInput.addEventListener('keydown'"),
      workbenchSource.indexOf("taskInput.addEventListener('paste'"),
    )
    const windowHandler = workbenchSource.slice(workbenchSource.indexOf("lifetime.listen(window, 'keydown'"))
    expect(inputHandler).not.toContain('void selectApprovalPolicy(nextPolicy)')
    expect(windowHandler).toContain("event.key === 'Tab'")
    expect(windowHandler).toContain('event.shiftKey')
    expect(windowHandler).toContain('event.preventDefault()')
    expect(windowHandler).toContain('if (event.repeat) return')
    expect(windowHandler).toContain('void selectApprovalPolicy(nextPolicy)')
    expect(windowHandler).toContain('!commandPalette?.isOpen()')
    expect(windowHandler).toContain("keyboardTarget.closest('dialog[open], [aria-modal=\"true\"]')")
    expect(workbenchSource).not.toContain('keyboardTarget instanceof Node && composerCard.contains(keyboardTarget)')
  })

  it('delegates fold ownership to the renderer and preserves the viewport on toggle', () => {
    // Actual disclosure lifetime, replay and DOM interaction run in qa:desktop:folding.
    expect(workbenchSource).toContain('onDisclosureToggle: preserveTaskFoldViewport')
    expect(executionEntrySource).toContain("export { createTaskExecutionFlowRenderer } from './taskExecutionFlowReact'")
    expect(executionProjectionSource).toContain('onDisclosureToggle?(trigger: HTMLButtonElement, apply: () => void): void')
    expect(executionReactSource).toContain('options.onDisclosureToggle(trigger.current, commit)')
    expect(executionReactSource).toContain('const commit = () => flushSync(apply)')
    expect(workbenchSource).toContain('taskExecutionFlowRenderer.revealNode(entry.nodeId)')
    expect(workbenchSource).not.toContain("region.className = 'task-turn-fold-region'")
    expect(workbenchSource).toContain('transcriptViewport.preserveElement(disclosure, apply)')
    expect(executionStyles).toContain('.execution-stage-trigger')
    expect(executionStyles).toContain('.is-open > .execution-disclosure-content')
    expect(executionStyles).toContain('grid-template-rows: 1fr')
    expect(executionStyles).toContain('grid-template-rows: 0fr')
    expect(workbenchSource).toContain('onLayoutChange: scheduleConversationNavigatorSync')
    expect(styles).not.toContain('.task-turn-intermediate[hidden]')
  })

  it('opens the work drawer on a quiet browser-only landing page', () => {
    expect(workbenchSource).not.toContain("{ tab: 'activity', label: '任务', iconName: 'activity' }")
    expect(workbenchSource).toContain("{ tab: 'browser', label: t('workbench.nav.browser'), iconName: 'browser' }")
    expect(workbenchSource).not.toContain("{ tab: 'outputs', label: '产物', iconName: 'outputs' }")
    expect(workbenchSource).toContain("{ tab: 'context', label: t('workbench.nav.context'), iconName: 'context' }")
    expect(workbenchSource).toContain("{ tab: 'git', label: t('workbench.nav.git'), iconName: 'git' }")
    expect(workbenchSource).toContain('function renderInspectorLanding()')
    expect(workbenchSource).toContain('data-inspector-entry="browser"')
    expect(workbenchSource).toContain("setInspectorWidth(INSPECTOR_MINIMUM_WIDTH, false, 'regular')")
    expect(workbenchSource).toContain('else showInspectorLanding()')
    expect(styles).toContain('.inspector.inspector-landing-mode .inspector-header { display: none; }')
    expect(styles).toContain('.inspector-landing { display: flex;')
    expect(styles).toContain('.inspector-landing-actions { display: grid; width: max-content;')
    expect(styles).toContain('.inspector-landing-entry { display: flex; min-width: 132px;')
    expect(styles).toContain('justify-content: center; gap: 10px;')
    expect(styles).not.toContain('.inspector-landing-entry:hover, .inspector-landing-entry:focus-visible { color: var(--text); background: var(--surface-selected); transform: translateX')
    expect(styles).not.toContain('.desktop-shell.inspector-open .work-drawer-toggle')
    expect(workbenchSource).not.toContain('createWorkOverviewSection')
    expect(workbenchSource).not.toContain('renderWorkOverview')
    expect(workbenchSource).toContain('? { x: 0, y: 0, width: 0, height: 0 }')
    expect(workbenchSource).not.toContain('empty-agent-mark')
    expect(workbenchSource).not.toContain("glyph.textContent = '◎'")
    expect(workbenchSource).not.toContain("{ tab: 'overview', label: '概览'")
    expect(styles).toContain('.inspector-nav { display: flex;')
    expect(styles).not.toContain('.work-overview-')
    expect(styles).toContain('.empty-module-icon .icon')
    expect(styles).not.toContain('.empty-agent-mark')
    expect(workbenchSource).toContain('id="inspector-tabs" role="tablist"')
    expect(workbenchSource).toContain('id="inspector-module-menu" role="menu"')
    expect(workbenchSource).toContain('function renderInspectorChrome()')
    expect(workbenchSource).not.toContain('className = \'inspector-browser-tabbar\'')
    expect(workbenchSource).not.toContain('class="inspector-bottom"')
    expect(workbenchSource).toContain("import { artifactIconName } from '@fluxagent/renderer/brandIcons'")
    expect(workbenchSource).not.toContain('function artifactGlyph(')
    expect(workbenchSource).toContain('glyph.innerHTML = icon(artifactIconName(artifact.kind))')
    expect(styles).toContain('.inspector-tabs { display: flex;')
    expect(styles).toContain('.inspector-module-menu.visible')
    expect(styles).not.toContain('.inspector-primary-tabs')
    expect(styles).not.toContain('.inspector-utility-tabs')
    expect(styles).toContain('.context-metrics > div:first-child, .git-metrics > div:first-child')
    expect(source).toContain("<span>${t('panel.contextInput')}</span>")
    expect(source).toContain("<span>${t('panel.newOutput')}</span>")
    expect(source).toContain("<span>${t('panel.cacheHits')}</span>")
    expect(styles).toContain('.context-segment:last-child { border-bottom: 0; }')
    expect(styles).toContain('.git-branch-symbol svg')
    expect(source).toContain("unavailable: 'panel.status.unavailable'")
    expect(source).not.toContain('class="git-branch-symbol">⑂')
  })

  it('restores normal drawer width outside browser landscape mode', () => {
    expect(workbenchSource).toContain("browserLayoutMode: BrowserViewportMode = 'portrait'")
    expect(workbenchSource).toContain("'fluxagent.inspector.right-panel-width:v3'")
    expect(workbenchSource).toContain("event.type === 'layout-request'")
    expect(workbenchSource).toContain("? 'full'")
    expect(workbenchSource).toContain("persist && mode === 'regular'")
    const showInspector = workbenchSource.slice(workbenchSource.indexOf('function showInspectorPanelTab('), workbenchSource.indexOf('function openInspector('))
    expect(showInspector).toContain("if (!wasOpen) applyInspectorWidthForTab(panelTab.inspectorTab)")
    expect(showInspector.indexOf("if (!wasOpen) applyInspectorWidthForTab(panelTab.inspectorTab)")).toBeLessThan(showInspector.indexOf("shell.classList.add('inspector-open')"))
    expect(showInspector).toContain('applyInspectorWidthForCurrentTab()')
    const closeInspector = workbenchSource.slice(workbenchSource.indexOf('function closeInspector('), workbenchSource.indexOf('function updateInspectorToggleState('))
    expect(closeInspector).toContain("browserLayoutMode = 'portrait'")
    expect(styles).toContain('transition: width var(--motion-panel) var(--ease-panel)')
    expect(styles).toContain('opacity var(--motion-panel) var(--ease-panel)')
    expect(styles).toContain('.inspector-frame { position: absolute;')
    expect(styles).toContain('width: 100%; min-width: 0; min-height: 0; flex-direction: column;')
    expect(styles).not.toContain('.desktop-shell.inspector-open .inspector { transform:')
    expect(styles).toContain('.desktop-shell.inspector-full-width .inspector-edge-shadow')
    expect(styles).not.toContain('inspector-fast-closing')
  })

  it('uses top-level closable tabs for browser pages and change details', () => {
    expect(workbenchSource).toContain("kind: 'module' | 'browser' | 'artifact' | 'change'")
    expect(workbenchSource).toContain('function openArtifactInspectorTab(')
    expect(workbenchSource).toContain('function openChangeInspectorTab(')
    expect(workbenchSource).toContain("isPreview: true")
    expect(workbenchSource).toContain("tab.addEventListener('dblclick'")
    expect(workbenchSource).toContain('adjacentInspectorTabId(tabIds, tabId)')
    expect(workbenchSource).toContain('reorderInspectorTabIds(')
    expect(workbenchSource).toContain("activePanelTab?.kind === 'artifact'")
    expect(workbenchSource).toContain("activePanelTab?.kind === 'change'")
    expect(workbenchSource).not.toContain("back.className = 'inspector-back'")
    expect(styles).toContain('.inspector-tab-slot { position: relative;')
    expect(styles).toContain('width 180ms cubic-bezier(.23,1,.32,1)')
    expect(styles).toContain('.inspector-header { position: relative; z-index: 2; display: flex; min-height: var(--titlebar-height); flex: 0 0 var(--titlebar-height);')
    expect(workbenchSource).toContain('class="inspector-resize-handle" id="inspector-resize-handle" role="separator" tabindex="0"')
  })

  it('uses distinct semantic icons for every approval policy', () => {
    expect(workbenchSource).toContain("ask: icon('approvalAsk')")
    expect(workbenchSource).toContain("agent: icon('approvalAgent')")
    expect(workbenchSource).toContain("full: icon('approvalFull')")
    expect(new Set(['approvalAsk', 'approvalAgent', 'approvalFull'].map(name => brandIcon(name as 'approvalAsk' | 'approvalAgent' | 'approvalFull'))).size).toBe(3)
    expect(workbenchSource).not.toContain('id="capability-tab"')
    expect(workbenchSource).toContain('class="approval-policy-icon" id="approval-icon"')
    expect(workbenchSource).toContain('approvalIcon.innerHTML = approvalPolicyIcon(snapshot.runtime.approvalPolicy)')
    expect(workbenchSource).not.toContain('approval-status-dot')
    expect(workbenchSource).not.toContain('♢')
  })

  it('uses one semantic color for full access in the approval trigger and menu', () => {
    const approvalStyles = readFileSync(new URL('./approvalMenu.css', import.meta.url), 'utf8')
    expect(workbenchSource).toContain("full: t('settings.fullAccess')")
    expect(workbenchSource).toContain('row.dataset.policy = policy')
    expect(approvalStyles).toMatch(/\.approval-pill\[data-policy="full"\] \.approval-policy-icon \{[^}]*color: var\(--approval-full-access\)/)
    expect(approvalStyles).toMatch(/\.approval-menu \[data-policy="full"\][^}]*color: var\(--approval-full-access\)/)
  })

  it('shows semantic order, dependencies, parallel work, and historical runs', () => {
    expect(source).toContain('orderedWorkSteps(run, step.childIds)')
    expect(source).toContain("dependencyDetail.className = 'work-step-dependencies'")
    expect(source).toContain("parallel ? t('panel.parallel') : ''")
    expect(source).toContain("navigation.className = 'work-run-history'")
    expect(source).toContain('isCurrentRun &&')
  })

  it('does not repeat the full request in the task panel', () => {
    expect(source).not.toContain('run.objective')
    expect(source).toContain('const presentation = presentWorkRun(run)')
    expect(source).toContain('title.textContent = presentation.statusLabel')
    expect(source).toContain('presentation.currentStep ? presentation.currentStep.title')
  })

  it('renders skill-menu metadata as text instead of HTML', () => {
    expect(workbenchSource).toContain('title.textContent = options.title')
    expect(workbenchSource).toContain('detail.textContent = options.detail')
    expect(workbenchSource).not.toContain('title.innerHTML = options.title')
  })

  it('prefers semantic work stages and keeps tool categories as fallback details', () => {
    expect(workbenchSource).not.toContain('function createExecutionGroup(')
    expect(workbenchSource).not.toContain('function updateExecutionGroup(')
    expect(workbenchSource).toContain('createTaskExecutionFlowRenderer(transcript, {')
    expect(workbenchSource).toContain('renderCanonicalTaskFlow(true)')
    expect(workbenchSource).toContain('applyConversationViewEvent(previousView, event.event)')
  })
})

class DiffElementStub {
  id = ''
  className = ''
  title = ''
  type = ''
  value = ''
  placeholder = ''
  rows = 0
  maxLength = 0
  checked = false
  selected = false
  disabled = false
  parent: DiffElementStub | null = null
  isRoot = false
  dataset: Record<string, string> = {}
  attributes: Record<string, string> = {}
  children: DiffElementStub[] = []
  ownText = ''
  private rawHtml = ''
  private readonly listeners = new Map<string, Array<(event: { stopPropagation(): void }) => unknown>>()

  constructor(readonly tagName: string) {}

  get isConnected(): boolean {
    if (this.isRoot) return true
    return this.parent ? this.parent.isConnected : false
  }

  get innerHTML(): string {
    return this.rawHtml
  }

  set innerHTML(html: string) {
    this.rawHtml = html
    this.ownText = ''
    for (const child of this.children) child.parent = null
    this.children = []
    const tagRe = /<(strong|small|code|button)(?:\s+[^>]*)?>([\s\S]*?)<\/\1>/gi
    let match: RegExpExecArray | null
    while ((match = tagRe.exec(html)) !== null) {
      const child = new DiffElementStub(match[1]!.toLowerCase())
      const idMatch = /\bid="([^"]+)"/.exec(match[0])
      if (idMatch) child.id = idMatch[1]!
      child.ownText = match[2]!.replace(/<[^>]+>/g, '')
      child.parent = this
      this.children.push(child)
    }
  }

  get textContent(): string {
    return this.ownText + this.children.map(child => child.textContent).join('')
  }

  set textContent(value: string) {
    this.ownText = value
    for (const child of this.children) child.parent = null
    this.children = []
  }

  replaceChildren(...nodes: Array<DiffElementStub | string>): void {
    this.ownText = ''
    for (const child of this.children) child.parent = null
    this.children = nodes.map(node => {
      const el = typeof node === 'string' ? Object.assign(new DiffElementStub('#text'), { ownText: node }) : node
      el.parent = this
      return el
    })
  }

  append(...nodes: Array<DiffElementStub | string>): void {
    for (const node of nodes) {
      const el = typeof node === 'string' ? Object.assign(new DiffElementStub('#text'), { ownText: node }) : node
      el.parent = this
      this.children.push(el)
    }
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value
    if (name === 'id') this.id = value
  }

  querySelector(selector: string): DiffElementStub | null {
    const matches = selector.startsWith('#')
      ? findElements(this, el => el !== this && el.id === selector.slice(1))
      : findElements(this, el => el !== this && el.tagName === selector.toLowerCase())
    return matches[0] ?? null
  }

  focus(): void {}

  addEventListener(type: string, listener: (event: { stopPropagation(): void }) => unknown): void {
    const bucket = this.listeners.get(type) ?? []
    bucket.push(listener)
    this.listeners.set(type, bucket)
  }

  async dispatchAsync(type: string): Promise<void> {
    await Promise.all((this.listeners.get(type) ?? []).map(listener => listener({ stopPropagation() {} })))
  }

  dispatch(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ stopPropagation() {} })
    }
  }

  click(): void {
    this.dispatch('click')
  }
}

function findElements(root: DiffElementStub, predicate: (el: DiffElementStub) => boolean): DiffElementStub[] {
  const matches: DiffElementStub[] = []
  const visit = (node: DiffElementStub) => {
    if (predicate(node)) matches.push(node)
    for (const child of node.children) visit(child)
  }
  visit(root)
  return matches
}

function hasClass(el: DiffElementStub, token: string): boolean {
  return el.className.split(/\s+/).includes(token)
}

describe('renderStructuredGitDiff split and unified view modes', () => {
  const originalDocument = globalThis.document
  const originalLocalStorage = globalThis.localStorage
  let storageMap: Map<string, string>

  beforeEach(() => {
    storageMap = new Map()
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        documentElement: { lang: 'en' },
        createElement: (tag: string) => new DiffElementStub(tag),
        createTextNode: (text: string) => Object.assign(new DiffElementStub('#text'), { ownText: text }),
      },
    })
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => storageMap.get(key) ?? null,
        setItem: (key: string, value: string) => { storageMap.set(key, value) },
        removeItem: (key: string) => { storageMap.delete(key) },
      },
    })
  })

  afterEach(() => {
    Object.defineProperty(globalThis, 'document', { configurable: true, value: originalDocument })
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: originalLocalStorage })
  })

  it('defaults to unified mode and renders stats + Unified/Split toggle', () => {
    const sampleDiff = [
      'diff --git a/src/math.ts b/src/math.ts',
      'index 1111111..2222222 100644',
      '--- a/src/math.ts',
      '+++ b/src/math.ts',
      '@@ -10,3 +10,3 @@ export function compute()',
      ' const base = 1',
      '-return base + 1',
      '+return base + 2',
    ].join('\n')

    const rendered = renderStructuredGitDiff(sampleDiff, 'src/math.ts') as unknown as DiffElementStub
    expect(hasClass(rendered, 'split-mode')).toBe(false)
    expect(findElements(rendered, el => hasClass(el, 'git-diff-lines') && hasClass(el, 'unified'))).toHaveLength(1)
    expect(findElements(rendered, el => hasClass(el, 'git-diff-row') && hasClass(el, 'hunk'))[0]?.textContent)
      .toBe('@@ -10,3 +10,3 @@ export function compute()')
    expect(findElements(rendered, el => hasClass(el, 'git-diff-stat-add'))[0]?.textContent).toBe('+1')
    expect(findElements(rendered, el => hasClass(el, 'git-diff-stat-del'))[0]?.textContent).toBe('-1')
    expect(findElements(rendered, el => hasClass(el, 'git-diff-file-path'))[0]?.textContent).toBe('src/math.ts')

    const modeButtons = findElements(rendered, el => hasClass(el, 'git-diff-mode-btn'))
    expect(modeButtons.map(btn => btn.textContent)).toEqual(['Unified', 'Split'])
    expect(modeButtons[0]?.attributes['aria-pressed']).toBe('true')
    expect(modeButtons[1]?.attributes['aria-pressed']).toBe('false')
  })

  it('pairs consecutive removals and additions side-by-side in split mode with independent line numbers and syntax tokens', () => {
    const sampleDiff = [
      'diff --git a/src/config.ts b/src/config.ts',
      '--- a/src/config.ts',
      '+++ b/src/config.ts',
      '@@ -4,4 +4,5 @@',
      ' const header = "v1"',
      '-const timeout = 100',
      '-const retries = 1',
      '+const timeout = 250 // bumped',
      '+const retries = 3',
      '+const jitter = true',
      ' export default timeout',
    ].join('\n')

    const rendered = renderStructuredGitDiff(sampleDiff, 'src/config.ts', 'split') as unknown as DiffElementStub
    expect(hasClass(rendered, 'split-mode')).toBe(true)

    const hunkRows = findElements(rendered, el => hasClass(el, 'git-diff-row') && hasClass(el, 'hunk'))
    expect(hunkRows).toHaveLength(1)
    expect(hunkRows[0]?.textContent).toBe('@@ -4,4 +4,5 @@')

    const splitRows = findElements(rendered, el => hasClass(el, 'git-diff-split-row'))
    // 1 leading ctx + 2 paired del/add + 1 trailing add-only + 1 trailing ctx = 5 rows
    expect(splitRows).toHaveLength(5)

    // Leading context row: line 4 on both left and right
    const ctxRow = splitRows[0]!
    expect(hasClass(ctxRow, 'ctx')).toBe(true)
    expect(ctxRow.children[0]?.children[0]?.textContent).toBe('4')
    expect(ctxRow.children[1]?.children[0]?.textContent).toBe('4')

    // First paired change row: left del line 5 vs right add line 5
    const pairRow1 = splitRows[1]!
    expect(hasClass(pairRow1, 'pair')).toBe(true)
    const left1 = pairRow1.children[0]!
    const right1 = pairRow1.children[1]!
    expect(hasClass(left1, 'del')).toBe(true)
    expect(hasClass(right1, 'add')).toBe(true)
    expect(left1.children[0]?.textContent).toBe('5')
    expect(left1.children[1]?.textContent).toBe('-')
    expect(left1.children[2]?.textContent).toBe('const timeout = 100')
    expect(right1.children[0]?.textContent).toBe('5')
    expect(right1.children[1]?.textContent).toBe('+')
    expect(right1.children[2]?.textContent).toBe('const timeout = 250 // bumped')
    // Verify syntax token highlighting spans inside split columns
    expect(findElements(right1, el => hasClass(el, 'diff-tok-keyword')).map(el => el.textContent)).toContain('const')
    expect(findElements(right1, el => hasClass(el, 'diff-tok-number')).map(el => el.textContent)).toContain('250')
    expect(findElements(right1, el => hasClass(el, 'diff-tok-comment'))[0]?.textContent).toBe('// bumped')

    // Unpaired 3rd addition row: left is empty placeholder, right is line 7
    const extraAddRow = splitRows[3]!
    expect(hasClass(extraAddRow, 'add-only')).toBe(true)
    expect(hasClass(extraAddRow.children[0]!, 'empty')).toBe(true)
    expect(extraAddRow.children[0]?.children[0]?.textContent).toBe('')
    expect(hasClass(extraAddRow.children[1]!, 'add')).toBe(true)
    expect(extraAddRow.children[1]?.children[0]?.textContent).toBe('7')
    expect(extraAddRow.children[1]?.children[2]?.textContent).toBe('const jitter = true')

    // Trailing context row reflects independent oldLine (7) vs newLine (8)
    const endCtxRow = splitRows[4]!
    expect(endCtxRow.children[0]?.children[0]?.textContent).toBe('7')
    expect(endCtxRow.children[1]?.children[0]?.textContent).toBe('8')
  })

  it('handles pure additions, pure deletions, multiple hunks, and persists mode toggle in localStorage', () => {
    const multiHunkDiff = [
      '@@ -1,2 +1,4 @@',
      ' line-a',
      '+added-1',
      '+added-2',
      ' line-b',
      '@@ -20,3 +22,1 @@',
      '-removed-1',
      '-removed-2',
      ' kept-tail',
    ].join('\n')

    const container = new DiffElementStub('div')
    container.className = 'git-inline-diff'
    renderStructuredGitDiff(container as unknown as HTMLElement, multiHunkDiff, 'src/pure.ts', 'unified')

    const splitButton = findElements(container, el => el.dataset.diffMode === 'split')[0]!
    splitButton.click()

    expect(storageMap.get(GIT_DIFF_VIEW_MODE_STORAGE_KEY)).toBe('split')
    expect(hasClass(container, 'split-mode')).toBe(true)

    const hunkHeaders = findElements(container, el => hasClass(el, 'git-diff-row') && hasClass(el, 'hunk'))
    expect(hunkHeaders.map(h => h.textContent)).toEqual([
      '@@ -1,2 +1,4 @@',
      '@@ -20,3 +22,1 @@',
    ])

    const pureAdds = findElements(container, el => hasClass(el, 'git-diff-split-row') && hasClass(el, 'add-only'))
    expect(pureAdds).toHaveLength(2)
    expect(hasClass(pureAdds[0]!.children[0]!, 'empty')).toBe(true)
    expect(pureAdds[0]!.children[1]!.children[0]!.textContent).toBe('2')
    expect(pureAdds[1]!.children[1]!.children[0]!.textContent).toBe('3')

    const pureDels = findElements(container, el => hasClass(el, 'git-diff-split-row') && hasClass(el, 'del-only'))
    expect(pureDels).toHaveLength(2)
    expect(pureDels[0]!.children[0]!.children[0]!.textContent).toBe('20')
    expect(hasClass(pureDels[0]!.children[1]!, 'empty')).toBe(true)
    expect(pureDels[1]!.children[0]!.children[0]!.textContent).toBe('21')
    expect(hasClass(pureDels[1]!.children[1]!, 'empty')).toBe(true)
  })

  it('localizes empty/binary diff fallback message in both en and zh-CN', () => {
    setLocalePreference('en')
    expect((renderStructuredGitDiff('   ', 'logo.png') as unknown as DiffElementStub).textContent)
      .toBe(translateForLocale('en', 'panel.git.noTextualDiff'))

    setLocalePreference('zh-CN')
    expect((renderStructuredGitDiff('', 'logo.png') as unknown as DiffElementStub).textContent)
      .toBe(translateForLocale('zh-CN', 'panel.git.noTextualDiff'))
    setLocalePreference('en')
  })

  it('preserves commit message draft across file checkbox toggles and diff expansion, clears only on successful commit, and invalidates gitDiffCache on file changes', async () => {
    resetGitPanelState()
    const container = new DiffElementStub('div')
    container.isRoot = true

    const makeSnapshot = (overrides: {
      workspacePath?: string
      updatedAt?: number
      appWorktreeStatus?: string
      head?: string
    } = {}): WorkbenchSnapshot => ({
      workspace: { path: overrides.workspacePath ?? '/workspace/alpha', name: 'alpha' },
      git: {
        enabled: true,
        phase: 'ready',
        updatedAt: overrides.updatedAt ?? 100,
        snapshot: {
          branch: 'main',
          head: overrides.head ?? 'abcdef123456',
          upstream: 'origin/main',
          ahead: 0,
          behind: 0,
          detached: false,
          clean: false,
          stagedCount: 1,
          unstagedCount: 1,
          untrackedCount: 0,
          conflictedCount: 0,
          branches: ['main'],
          recentCommits: [],
          files: [
            {
              path: 'src/app.ts',
              indexStatus: ' ',
              worktreeStatus: overrides.appWorktreeStatus ?? 'M',
              staged: false,
              unstaged: true,
              untracked: false,
              conflicted: false,
            },
            {
              path: 'src/staged.ts',
              indexStatus: 'M',
              worktreeStatus: ' ',
              staged: true,
              unstaged: false,
              untracked: false,
              conflicted: false,
            },
          ],
        },
      },
    } as unknown as WorkbenchSnapshot)

    let currentDiffOutput = [
      '@@ -1,2 +1,2 @@',
      ' const version = 1',
      '-export default 1',
      '+export default 2',
    ].join('\n')

    const readGitDiff = vi.fn(async () => currentDiffOutput)
    let shouldFailCommit = true
    const commitGit = vi.fn(async () => {
      if (shouldFailCommit) throw new Error('pre-commit hook failed')
    })

    const actions: WorkbenchPanelActions = {
      compactContext: async () => {},
      refreshGit: async () => {},
      acknowledgeNotification: async () => {},
      controlWorkStep: async () => {},
      pauseRun: async () => {},
      resumeRun: async () => {},
      stopRun: async () => {},
      selectWorkRun: () => {},
      stageGit: async () => {},
      unstageGit: async () => {},
      commitGit,
      createGitBranch: async () => {},
      switchGitBranch: async () => {},
      restoreGit: async () => {},
      pushGit: async () => {},
      readGitDiff,
      confirm: async () => true,
      prompt: async () => null,
    }

    const snap1 = makeSnapshot({ updatedAt: 100 })
    renderGitPanel(container as unknown as HTMLElement, snap1, actions)

    // 1. User types a commit message draft
    const getTextarea = () => findElements(container, el => el.tagName === 'textarea')[0]!
    getTextarea().value = 'feat(git): preserve commit draft and refresh stale diff'
    getTextarea().dispatch('input')

    // 2. User checks a file checkbox -> triggers renderGitPanel DOM rebuild -> commit message 100% preserved
    const getFirstCheckbox = () => findElements(container, el => el.tagName === 'input' && el.type === 'checkbox')[0]!
    getFirstCheckbox().checked = true
    getFirstCheckbox().dispatch('change')
    expect(getTextarea().value).toBe('feat(git): preserve commit draft and refresh stale diff')

    // 3. User clicks file row to expand inline diff -> triggers renderGitPanel DOM rebuild -> commit message 100% preserved
    const getFirstFileToggle = () => findElements(container, el => hasClass(el, 'git-file-copy'))[0]!
    getFirstFileToggle().click()
    await Promise.resolve()
    await Promise.resolve()
    expect(getTextarea().value).toBe('feat(git): preserve commit draft and refresh stale diff')
    expect(readGitDiff).toHaveBeenCalledTimes(1)
    expect(findElements(container, el => hasClass(el, 'git-inline-diff'))[0]?.textContent).toContain('export default 2')

    // Toggling checkbox on the same snapshot reuses cached diff without redundant RPC
    const secondCheckbox = findElements(container, el => el.tagName === 'input' && el.type === 'checkbox')[1]!
    secondCheckbox.checked = true
    secondCheckbox.dispatch('change')
    expect(readGitDiff).toHaveBeenCalledTimes(1)
    expect(getTextarea().value).toBe('feat(git): preserve commit draft and refresh stale diff')

    // 4. File changes on disk -> new snapshot fingerprint invalidates gitDiffCache and pulls fresh diff!
    currentDiffOutput = [
      '@@ -1,2 +1,2 @@',
      ' const version = 1',
      '-export default 1',
      '+export default 999',
    ].join('\n')
    const snap2 = makeSnapshot({ updatedAt: 200 })
    renderGitPanel(container as unknown as HTMLElement, snap2, actions)
    await Promise.resolve()
    await Promise.resolve()
    expect(readGitDiff).toHaveBeenCalledTimes(2)
    expect(findElements(container, el => hasClass(el, 'git-inline-diff'))[0]?.textContent).toContain('export default 999')
    expect(getTextarea().value).toBe('feat(git): preserve commit draft and refresh stale diff')

    // 5. Folding and re-expanding the file also invalidates cache and fetches latest diff
    currentDiffOutput = [
      '@@ -1,2 +1,2 @@',
      ' const version = 1',
      '-export default 1',
      '+export default 1000',
    ].join('\n')
    getFirstFileToggle().click() // collapse
    getFirstFileToggle().click() // re-expand
    await Promise.resolve()
    await Promise.resolve()
    expect(readGitDiff).toHaveBeenCalledTimes(3)
    expect(findElements(container, el => hasClass(el, 'git-inline-diff'))[0]?.textContent).toContain('export default 1000')

    // 6. Workspace-scoped draft isolation: another workspace does not leak or overwrite alpha's draft
    renderGitPanel(container as unknown as HTMLElement, makeSnapshot({ workspacePath: '/workspace/beta', updatedAt: 300 }), actions)
    expect(getTextarea().value).toBe('')
    renderGitPanel(container as unknown as HTMLElement, snap2, actions)
    expect(getTextarea().value).toBe('feat(git): preserve commit draft and refresh stale diff')

    // 7. Failed commit preserves the draft; successful commit clears it
    const getCommitButton = () => findElements(findElements(container, el => hasClass(el, 'git-commit-card'))[0]!, el => el.tagName === 'button')[0]!
    await expect(getCommitButton().dispatchAsync('click')).rejects.toThrow('pre-commit hook failed')
    renderGitPanel(container as unknown as HTMLElement, snap2, actions)
    expect(getTextarea().value).toBe('feat(git): preserve commit draft and refresh stale diff')

    shouldFailCommit = false
    await getCommitButton().dispatchAsync('click')
    expect(commitGit).toHaveBeenLastCalledWith('feat(git): preserve commit draft and refresh stale diff')
    expect(getTextarea().value).toBe('')
    renderGitPanel(container as unknown as HTMLElement, snap2, actions)
    expect(getTextarea().value).toBe('')
  })
})
