import '../apps/desktop/renderer/styles.css'
import { workbenchShellMarkup } from '../apps/desktop/renderer/workbenchShell'
import { mountHomeTaskStarters } from '../apps/desktop/renderer/workbenchHome'
import { type HomeTaskTemplates } from '../apps/desktop/homeTaskTypes'
import { initializeTheme, setThemePreference } from '../apps/desktop/renderer/theme'

initializeTheme()
const app = document.querySelector<HTMLDivElement>('#app')!
app.innerHTML = workbenchShellMarkup([])
const input = app.querySelector<HTMLTextAreaElement>('#task-input')!
const host = app.querySelector<HTMLElement>('#home-task-starters')!
app.querySelector('#composer-start-workspace-name')!.textContent = 'FluxAgent'
app.querySelector('#composer-start-workspace-action')!.textContent = '更改'
app.querySelector('#model-name')!.textContent = '项目模板模型'
app.querySelector('#reasoning-name')!.textContent = '高'
app.querySelector('#approval-name')!.textContent = '自动执行'
let context = { workspacePath: '/qa/FluxAgent', specified: true, model: 'fixture', revision: '1', visible: true }
let failing = false, delay = 0, requests = 0
const pending: Array<() => void> = []
const titles = ['继续完善模型接入', '验证首页任务模板', '整理项目开发记忆']
const result = (path: string, model: string): HomeTaskTemplates => ({ workspacePath: path, model, generatedAt: Date.now(),
  sources: [{ id: 'task:1', label: '近期模型配置任务' }, { id: 'memory:1', label: '项目开发约定' }],
  templates: titles.map((title, index) => ({ title: path.endsWith('other') ? `另一个项目${index + 1}` : title,
    description: ['检查模型选择与调用的完整路径', '覆盖项目切换、生成和编辑流程', '核对近期决策与尚待推进的工作'][index],
    icon: (['plug', 'test', 'book'] as const)[index], sources: ['task:1', 'memory:1'],
    prompt: `在当前项目${path}中完成${title}。\n\n[填写需要补充的要求]\n\n先核实近期任务与记忆，完成必要修改并检查相关交互。` })) })
const enabledProjects = new Set<string>()
const controller = mountHomeTaskStarters(host, input, { toggle: app.querySelector<HTMLButtonElement>('#fluxbot-toggle')!, debounceMs: 0, minRefreshMs: 0,
  bridge: {
    getFluxBotPreference: async () => ({ workspacePath: context.workspacePath, enabled: enabledProjects.has(context.workspacePath) }),
    setFluxBotEnabled: async (path, enabled) => { if (enabled) enabledProjects.add(path); else enabledProjects.delete(path); return { workspacePath: path, enabled } },
    getHomeTaskTemplates: async () => {
  requests++
  const { workspacePath, model } = context
  if (delay < 0) await new Promise<void>(resolve => pending.push(resolve))
  else if (delay) await new Promise(resolve => setTimeout(resolve, delay))
  if (failing) throw new Error('模型暂时不可用（测试情景），请重试')
  return result(workspacePath, model)
} } })
input.addEventListener('input', () => { app.querySelector<HTMLButtonElement>('#run-button')!.disabled = !input.value.trim() })
const update = (next: Partial<typeof context>) => { context = { ...context, ...next }; controller.update(context) }
Object.assign(window, { homeQa: { update, setFailure(value: boolean) { failing = value }, setDelay(value: number) { delay = value },
  release() { pending.shift()?.() }, requests: () => requests, setTheme: setThemePreference, dispose: controller.dispose,

} })
update({})
