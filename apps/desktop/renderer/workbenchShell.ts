import { icon, approvalPolicyIcon } from './workbenchIcons'
import { homeTaskStartersMarkup, fluxBotToggleMarkup } from './workbenchHome'
import { t } from '@fluxagent/i18n'

export function workbenchShellMarkup(INSPECTOR_UTILITY_NAVIGATION: ReadonlyArray<{ tab: string; label: string; iconName: string }>): string {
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
          <button class="sidebar-profile-identity" id="profile-center-button" type="button" title="${t('desktop.account')}" aria-label="${t('desktop.openAccount')}" aria-haspopup="dialog" aria-expanded="false">
            <span class="sidebar-profile-avatar" id="sidebar-profile-avatar" aria-hidden="true">${t('desktop.avatarFallback')}</span>
            <span class="sidebar-profile-copy"><strong id="sidebar-profile-name">${t('desktop.signIn')}</strong><small id="sidebar-profile-state">${t('desktop.readingAccount')}</small></span>
            <span class="sidebar-profile-chevron" aria-hidden="true">${icon('chevron')}</span>
          </button>
        </div>
      </aside>

      <div class="workbench-surface">
        <main class="main-panel" id="main-panel">
        <header class="topbar">
          <div class="breadcrumb" id="breadcrumb"><strong id="breadcrumb-title">${t('desktop.workbench')}</strong></div>
        </header>

        <div class="main-scroll" id="main-scroll">
          <section class="recovery-banner" id="recovery-banner"></section>
          <section class="welcome-block" id="welcome-block">
            <h1 class="welcome-product-name" aria-label="FluxAgent">
              <span class="welcome-name-letters" aria-hidden="true">${Array.from('FluxAgent', (letter, index) => `<span class="welcome-name-letter" style="--letter-index: ${index}">${letter}</span>`).join('')}</span>
              <span class="welcome-name-flow" aria-hidden="true">FluxAgent</span>
            </h1>
            <p class="welcome-description">${t('desktop.welcome')}</p>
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
                  ${fluxBotToggleMarkup()}
                  <span class="composer-tooltip-anchor"><button class="approval-pill" id="approval-pill" aria-label="${t('desktop.changeApprovalMode')}" aria-describedby="approval-tooltip" aria-keyshortcuts="Shift+Tab" aria-haspopup="menu" aria-expanded="false"><span class="approval-policy-icon" id="approval-icon" aria-hidden="true">${approvalPolicyIcon('ask')}</span><span id="approval-name">${t('desktop.approvalPolicy')}</span>${icon('chevronDown')}</button><span class="composer-tooltip" id="approval-tooltip" role="tooltip"><span>${t('desktop.changeApprovalMode')}</span><kbd>⇧ Tab</kbd></span></span>
                </div>
                <div class="composer-submit"><button class="composer-context" id="composer-context" type="button" aria-label="${t('desktop.contextUsage')}"><span class="composer-context-ring" aria-hidden="true"></span></button><button class="composer-slant-tab reasoning-tab" id="reasoning-tab" title="${t('desktop.reasoningStrength')}" aria-haspopup="menu" aria-expanded="false"><span>${t('desktop.reasoning')}</span><strong id="reasoning-name">${t('common.loading')}</strong>${icon('chevronDown')}</button><button class="model-pill" id="model-pill" aria-haspopup="menu" aria-expanded="false"><span class="model-pill-icon" id="model-icon" aria-hidden="true"></span><span id="model-name">${t('desktop.loadingModel')}</span>${icon('chevronDown')}</button><button class="run-button" id="run-button" type="button" data-action="send" title="${t('desktop.sendTask')}" aria-label="${t('desktop.sendTask')}" disabled>${icon('sendUp')}</button></div>
              </div>
              <div class="composer-start-context" id="composer-start-context" aria-hidden="false">
                <span class="composer-start-runtime">${icon('computer')}<span>${t('desktop.localExecution')}</span></span>
                <button class="composer-start-workspace" id="composer-start-workspace" title="${t('desktop.chooseWorkspace')}">${icon('folder')}<span id="composer-start-workspace-name">${t('desktop.chooseWorkspace')}</span><small id="composer-start-workspace-action">${t('desktop.choose')}</small>${icon('chevronDown')}</button>
              </div>
            </section>
            ${homeTaskStartersMarkup()}
            <div class="composer-menu" id="composer-menu" aria-hidden="true"></div>
            <div class="capability-menu" id="capability-menu" aria-hidden="true"></div>
            <div class="approval-menu" id="approval-menu" aria-hidden="true"></div>
          </div>

        </div>

        <section class="terminal-panel" id="terminal-panel" aria-label="${t('desktop.terminal')}" aria-hidden="true"></section>

        </main>

        <div class="workbench-window-actions">
          <button class="icon-button terminal-toggle" id="terminal-toggle" title="${t('desktop.openTerminal')}" aria-label="${t('desktop.openTerminal')}" aria-controls="terminal-panel" aria-pressed="false">${icon('terminal')}</button>
          <button class="icon-button work-drawer-toggle" id="inspector-toggle" title="${t('desktop.openWorkDrawer')}" aria-label="${t('desktop.openWorkDrawer')}" aria-pressed="false">${icon('panel')}</button>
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
                <div class="inspector-module-menu" id="inspector-module-menu" role="menu" aria-hidden="true"><button class="inspector-module-option" id="inspector-browser-new-tab" type="button" role="menuitem">${icon('browser')}<span>${t('desktop.newBrowserTab')}</span></button>${INSPECTOR_UTILITY_NAVIGATION.map(item => `<button class="inspector-module-option" type="button" role="menuitemradio" aria-checked="false" data-tab="${item.tab}">${icon(item.iconName)}<span>${item.label}</span><span class="inspector-module-check" aria-hidden="true">${icon('check')}</span></button>`).join('')}</div>
              </div>
              <div class="inspector-content" id="inspector-content"></div>
              <span class="visually-hidden" id="runtime-policy">${t('desktop.preparing')}</span>
            </div>
          </div>
        </aside>
      </div>
    </div>
    <div class="toast" id="toast" role="status"></div>
  `

}
