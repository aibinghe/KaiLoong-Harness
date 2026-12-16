import { icon, approvalPolicyIcon } from './workbenchIcons'
import './workbenchHome.css'
import './approvalMenu.css'
import './conversationTools.css'
import { t } from '@fluxagent/i18n'
import { settingsIcon } from './settingsUi'

type DrawerTool = { tab: string; label: string; iconName: string }

export function workbenchShellMarkup(primaryTools: readonly DrawerTool[], utilityTools: readonly DrawerTool[], hasAccount = false): string {
  return `
    <div class="desktop-shell">
      <div class="window-sidebar-control">
        <button class="icon-button window-sidebar-toggle" id="sidebar-toggle" type="button" title="${t('desktop.collapseSidebar')}" aria-label="${t('desktop.collapseSidebar')}" aria-pressed="false">${icon('sidebarCollapse')}</button>
      </div>
      <aside class="sidebar">
        <div class="sidebar-titlebar-drag-region" aria-hidden="true"></div>
        <button class="new-task" id="new-task">${icon('newConversation')}<span>${t('desktop.newTask')}</span></button>

        <div class="sidebar-section sidebar-history">
          <div class="workspace-task-header">
            <span>${t('desktop.workspace')}</span>
            <span class="workspace-task-actions">
              <button class="tiny-button" id="workspace-task-add" title="${t('desktop.addWorkspace')}" aria-label="${t('desktop.addWorkspace')}">${icon('plus')}</button>
            </span>
          </div>
          <div id="conversation-list"></div>
        </div>

        <div class="sidebar-footer">
          ${hasAccount ? `<button class="sidebar-profile-identity" id="profile-center-button" type="button" title="${t('desktop.account')}" aria-label="${t('desktop.openAccount')}" aria-haspopup="dialog" aria-expanded="false">
            <span class="sidebar-profile-avatar" id="sidebar-profile-avatar" aria-hidden="true">${t('desktop.avatarFallback')}</span>
            <span class="sidebar-profile-copy"><strong id="sidebar-profile-name">${t('desktop.signIn')}</strong><small id="sidebar-profile-state">${t('desktop.readingAccount')}</small></span>
            <span class="sidebar-profile-chevron" aria-hidden="true">${icon('chevron')}</span>
          </button>` : `<button class="sidebar-profile-identity" id="profile-center-button" type="button" aria-haspopup="dialog">
            <span class="sidebar-profile-avatar" aria-hidden="true">${settingsIcon('settings')}</span>
            <span class="sidebar-profile-copy"><strong>${t('settings.title')}</strong></span>
          </button>`}
        </div>
      </aside>

      <div class="workbench-surface">
        <main class="main-panel" id="main-panel">
        <header class="topbar">
          <div class="breadcrumb" id="breadcrumb"><strong id="breadcrumb-title">${t('desktop.workbench')}</strong></div>
        </header>

        <div class="workbench-body">
        <div class="main-scroll" id="main-scroll">
          <section class="recovery-banner" id="recovery-banner"></section>
          <section class="welcome-block" id="welcome-block">
            <div class="welcome-brand-mark" aria-hidden="true">
              <svg viewBox="0 0 512 512" focusable="false"><path fill="currentColor" d="M56.0 73.0L179.2 73.0L179.2 185.0L56.0 323.4Z M314.4 73.0L446.4 73.0L105.6 439.0L56.0 439.0L56.0 357.8Z M252.8 311.8L344.4 407.4L344.4 439.0L216.0 439.0L177.6 399.0Z M362.4 407.4L456.0 407.4L456.0 439.0L362.4 439.0Z"/></svg>
            </div>
            <h1 class="welcome-product-name" aria-label="KaiLoong Harness">
              <span class="welcome-name-letters" aria-hidden="true">${Array.from('KaiLoong Harness', (letter, index) => `<span class="welcome-name-letter" style="--letter-index: ${index}">${letter === ' ' ? '&nbsp;' : letter}</span>`).join('')}</span>
              <span class="welcome-name-flow" aria-hidden="true">KaiLoong Harness</span>
            </h1>
            <p class="welcome-description">${t('desktop.welcome')}</p>
            <div class="workbench-startup-status" id="workbench-startup-status" hidden>
              <p role="status" id="workbench-startup-message"></p>
              <button class="ui-button" id="workbench-startup-retry" type="button" hidden>${t('common.retry')}</button>
            </div>
          </section>
          <nav class="conversation-navigator" id="conversation-navigator" aria-label="${t('desktop.conversationNavigation')}" aria-hidden="true">
            <div class="conversation-navigator-markers" id="conversation-navigator-markers"></div>
            <div class="conversation-navigator-popover" id="conversation-navigator-popover" aria-hidden="true">
              <strong id="conversation-navigator-popover-title"></strong>
              <small id="conversation-navigator-popover-summary"></small>
            </div>
          </nav>
          <section class="transcript" id="transcript" aria-live="polite"></section>

          <div class="composer-stack">
            <section class="composer-card" id="composer-card">
              <div class="draft-tray" id="draft-tray"></div>
              <div class="composer-capability-tray" id="composer-capability-tray"></div>
              <textarea id="task-input" placeholder="${t('desktop.taskPlaceholder')}" rows="1"></textarea>
              <div class="composer-bottom">
                <div class="composer-tools">
                  <span class="composer-tooltip-anchor"><button class="composer-add-button" id="composer-add" aria-label="${t('desktop.addFileOrSkill')}" aria-describedby="composer-add-tooltip" aria-haspopup="menu" aria-expanded="false">${icon('plus')}</button><span class="composer-tooltip" id="composer-add-tooltip" role="tooltip">${t('desktop.addFileOrSkill')}</span></span>
                  <span class="composer-tooltip-anchor"><button class="approval-pill" id="approval-pill" aria-label="${t('desktop.changeApprovalMode')}" aria-describedby="approval-tooltip" aria-controls="approval-menu" aria-keyshortcuts="Shift+Tab" aria-haspopup="menu" aria-expanded="false"><span class="approval-policy-icon" id="approval-icon" aria-hidden="true">${approvalPolicyIcon('ask')}</span><span id="approval-name">${t('desktop.approvalPolicy')}</span></button><span class="composer-tooltip" id="approval-tooltip" role="tooltip"><span>${t('desktop.changeApprovalMode')}</span><kbd>⇧ Tab</kbd></span></span>
                </div>
                <div class="composer-submit"><button class="composer-context" id="composer-context" type="button" aria-label="${t('desktop.contextUsage')}"><span class="composer-context-ring" aria-hidden="true"></span></button><button class="composer-slant-tab reasoning-tab" id="reasoning-tab" title="${t('desktop.reasoningStrength')}" aria-haspopup="menu" aria-expanded="false"><span>${t('desktop.reasoning')}</span><strong id="reasoning-name">${t('common.loading')}</strong>${icon('chevronDown')}</button><button class="model-pill" id="model-pill" aria-haspopup="menu" aria-expanded="false"><span class="model-pill-icon" id="model-icon" aria-hidden="true"></span><span id="model-name">${t('desktop.loadingModel')}</span>${icon('chevronDown')}</button><button class="run-button" id="run-button" type="button" data-action="send" title="${t('desktop.sendTask')}" aria-label="${t('desktop.sendTask')}" disabled>${icon('sendUp')}</button></div>
              </div>
            </section>
            <div class="composer-start-context" id="composer-start-context">
              <button class="ui-button composer-start-runtime" id="composer-start-runtime" type="button" aria-haspopup="menu" aria-controls="vps-execution-menu" aria-expanded="false" title="${t('desktop.vps.executionLocation')}"><span data-execution-icon="false">${icon('computer')}</span><span data-execution-label>${t('desktop.localExecution')}</span>${icon('chevronDown')}</button>
              <div class="vps-execution-menu" id="vps-execution-menu" popover="auto" role="menu" aria-label="${t('desktop.vps.executionLocation')}"></div>
              <button class="composer-start-workspace" id="composer-start-workspace" title="${t('desktop.chooseWorkspace')}">${icon('folder')}<span id="composer-start-workspace-name">${t('desktop.chooseWorkspace')}</span><small id="composer-start-workspace-action">${t('desktop.choose')}</small>${icon('chevronDown')}</button>
            </div>
            <div class="composer-menu" id="composer-menu" aria-hidden="true"></div>
            <div class="capability-menu" id="capability-menu" aria-hidden="true"></div>
            <div class="approval-menu" id="approval-menu" role="menu" aria-label="${t('workbench.approval.label')}" aria-hidden="true"></div>
          </div>

        </div>

        <nav class="conversation-tools" id="conversation-tools" aria-label="${t('desktop.workDrawer')}" hidden>
          <p class="conversation-tools-title" aria-hidden="true">${t('desktop.workDrawer')}</p>
          ${[...primaryTools, ...utilityTools].map(tool => `<button class="ui-button conversation-tool" type="button" data-drawer-tab="${tool.tab}" aria-label="${tool.label}" title="${tool.label}" aria-controls="inspector-panel">${icon(tool.iconName)}<span class="conversation-tool-label">${tool.label}</span></button>`).join('')}
        </nav>
        </div>
        </main>
        <div class="workbench-window-actions">
          <button class="icon-button terminal-toggle" id="terminal-toggle" title="${t('desktop.openTerminal')}" aria-label="${t('desktop.openTerminal')}" aria-controls="inspector-panel" aria-pressed="false">${icon('terminal')}</button>
          <button class="icon-button work-drawer-toggle" id="inspector-toggle" title="${t('desktop.openWorkDrawer')}" aria-label="${t('desktop.openWorkDrawer')}" aria-controls="inspector-panel" aria-pressed="false">${icon('panel')}</button>
        </div>
        <button class="inspector-scrim" id="inspector-scrim" aria-label="${t('desktop.closeSidebar')}"></button>
        <aside class="inspector" id="inspector-panel" aria-hidden="true">
          <span class="inspector-edge-shadow" aria-hidden="true"></span>
          <div class="inspector-resize-handle" id="inspector-resize-handle" role="separator" tabindex="0" aria-orientation="vertical" aria-label="${t('desktop.resizePanel')}" aria-describedby="inspector-resize-help" aria-keyshortcuts="ArrowLeft ArrowRight Home End" title="${t('desktop.resizePanelTitle')}"></div>
          <span class="visually-hidden" id="inspector-resize-help">${t('desktop.resizePanelHelp')}</span>
          <div class="inspector-viewport">
            <div class="inspector-frame">
              <div class="inspector-header">
                <nav class="inspector-nav" aria-label="${t('desktop.workDrawer')} ">
                  <div class="inspector-tabs" id="inspector-tabs" role="tablist"></div>
                  <span class="browser-activity-pill compact inspector-browser-activity" id="inspector-browser-activity" hidden>${icon('spark')}<span>${t('desktop.browserRunning')}</span></span>
                  <button class="inspector-header-action" id="inspector-module-menu-toggle" type="button" title="${t('desktop.addTab')}" aria-label="${t('desktop.addTab')}" aria-haspopup="menu" aria-expanded="false">${icon('plus')}</button>
                </nav>
                <div class="inspector-module-menu" id="inspector-module-menu" role="menu" aria-hidden="true"><button class="inspector-module-option" id="inspector-browser-new-tab" type="button" role="menuitem">${icon('browser')}<span>${t('desktop.newBrowserTab')}</span></button>${utilityTools.map(item => `<button class="inspector-module-option" type="button" role="menuitemradio" aria-checked="false" data-tab="${item.tab}">${icon(item.iconName)}<span>${item.label}</span><span class="inspector-module-check" aria-hidden="true">${icon('check')}</span></button>`).join('')}</div>
              </div>
              <div class="inspector-content" id="inspector-content"></div>
              <section class="terminal-panel" id="terminal-panel" aria-label="${t('desktop.terminal')}" hidden></section>
              <span class="visually-hidden" id="runtime-policy">${t('desktop.preparing')}</span>
            </div>
          </div>
        </aside>
      </div>
    </div>
    <div class="toast" id="toast" role="status"></div>
  `

}
