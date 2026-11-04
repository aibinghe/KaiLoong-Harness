import '../../apps/desktop/renderer/ui/tokens.css'
import '../../apps/desktop/renderer/ui/base.css'
import { createWorkbenchDialog } from '../../apps/desktop/renderer/workbenchDialog'
import { setLocalePreference } from '@fluxagent/i18n'

setLocalePreference('zh-CN')
const host = document.querySelector<HTMLElement>('#app')!
host.innerHTML = '<main class="dialog-qa-background"><h1>FluxAgent 工作区</h1><p>对话框打开时，背景工作区保持原位。</p><button id="launch" class="ui-button" type="button">重命名任务</button><button id="background-action" class="ui-button" type="button">背景操作</button><p id="background-status" role="status">尚未操作</p></main>'
const dialogs = createWorkbenchDialog(host)
const outcomes: Array<string | boolean | null> = []
let backgroundClicks = 0
const launch = document.querySelector<HTMLButtonElement>('#launch')!
const open = (kind = 'rename') => {
  const options = kind === 'rename'
    ? { title: '重命名任务', message: '为任务设置一个容易识别的名称。', confirmLabel: '保存名称', inputValue: '前端设计改进' }
    : { title: '删除任务“前端设计改进”', message: '任务及其对话记录将被永久删除，此操作无法撤销。', confirmLabel: '删除任务', danger: true }
  void dialogs.open(options).then(value => outcomes.push(value))
}
launch.addEventListener('click', () => open())
document.querySelector('#background-action')!.addEventListener('click', () => {
  backgroundClicks++
  document.querySelector('#background-status')!.textContent = String(backgroundClicks)
})
Object.assign(window, { dialogQa: {
  open, outcomes, backgroundClicks: () => backgroundClicks,
  setAppearance(theme: string, corners: string) {
    document.documentElement.dataset.theme = theme
    document.documentElement.dataset.cornerStyle = corners
  },
  dispose: dialogs.dispose,
} })
