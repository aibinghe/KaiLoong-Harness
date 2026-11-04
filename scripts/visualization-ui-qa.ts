import '../apps/desktop/renderer/styles.css'
import { workbenchShellMarkup } from '../apps/desktop/renderer/workbenchShell'
import { renderMarkdown } from '../packages/renderer/src/richContent'
document.documentElement.dataset.theme = 'dark'
document.documentElement.dataset.cornerStyle = 'rounded'
document.body.innerHTML = '<div id="app"></div>'
const app = document.querySelector<HTMLElement>('#app')!
app.innerHTML = workbenchShellMarkup([])
app.querySelector('#main-scroll')!.classList.add('conversation-mode')
;(app.querySelector('#welcome-block') as HTMLElement).hidden = true
;(app.querySelector('#home-task-starters') as HTMLElement).hidden = true
app.querySelector('#breadcrumb-title')!.textContent = '一切可视化 · 放大回归验证'
const transcript = app.querySelector<HTMLElement>('#transcript')!
transcript.classList.add('linear-task-flow')
transcript.innerHTML = '<div class="linear-flow-item" style="height:240px;flex-shrink:0">较早的任务记录</div><div class="task-turn-fold-region expanded"><div class="task-turn-fold-content"><div class="linear-flow-item"><article class="message-row assistant"><div class="message-content" id="answer"></div></article></div></div></div><div class="linear-flow-item"><button id="after-visualization" class="ui-button">后续对话</button></div>'

const visual = `<style>h2{margin:0 0 8px}label{display:block;margin:18px 0}input{width:min(100%,380px)}.bar{height:38px;background:#4263eb;border-radius:5px;width:60%}small{color:#666}</style><h2>投入与产出 · 交互示例</h2><small>演示数据，单位：小时；假设每小时完成 2 项。</small><label for="hours">投入时间：<output id="value">6</output> 小时</label><input id="hours" type="range" min="1" max="10" value="6"><p>预计完成 <strong id="result">12</strong> 项</p><div class="bar" id="bar"></div><script>document.querySelector('#hours').addEventListener('input', e=>{const n=Number(e.target.value);document.querySelector('#value').textContent=n;document.querySelector('#result').textContent=n*2;document.querySelector('#bar').style.width=n*10+'%'})</script>`
const source = '拖动滑块，观察投入变化如何影响结果。\n\n```visualization\n' + visual + '\n```\n\n```svg\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 700 110"><title>从问题到可视化</title><g fill="#eef2ff" stroke="#4263eb"><rect x="10" y="20" width="170" height="64" rx="8"/><rect x="260" y="20" width="170" height="64" rx="8"/><rect x="510" y="20" width="170" height="64" rx="8"/></g><path d="M185 52H250M435 52H500" stroke="#4263eb" stroke-width="2"/><g fill="#242421" font-size="18" text-anchor="middle"><text x="95" y="59">提出问题</text><text x="345" y="59">组织信息</text><text x="595" y="59">交互探索</text></g></svg>\n```'
const target = document.querySelector<HTMLElement>('#answer')!
renderMarkdown(target, source, true)
;(window as any).finishVisualization = () => renderMarkdown(target, source)
;(window as any).streamVisualization = () => renderMarkdown(target, source, true)
;(window as any).finishVisualization()

;(window as any).visualizationTranscript = transcript
