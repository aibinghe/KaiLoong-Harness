import { createFallbackLinearMessage, createTaskExecutionFlowRenderer } from '@fluxagent/renderer/taskExecutionFlow'
import { renderMarkdown } from '../../packages/renderer/src/richContent'
import { workbenchShellMarkup } from '../../apps/desktop/renderer/workbenchShell'
import type { TaskFlowNode, TaskFlowProjectionState } from '@fluxagent/presentation'
import type { WorkRun } from '@kailoongos/contracts/workExecutionTypes'

export function createWelcomeReview() {
  document.body.innerHTML = workbenchShellMarkup([], [])
}

// Fixed content separates layout changes from differences in generated answers.
export const denseReadingSample = `### 核心项目关系

- **KaiLoongOs** 提供可复用的代理执行内核，主要分为 \`agent-runtime\`、\`tools\`、\`models\`、\`platform\`、\`conversations\`、\`contracts\`、\`profiles\` 等包。
- **FluxAgent** 是桌面产品，按职责分层：
  - \`apps/desktop\`：桌面应用
  - \`packages/workbench\`、\`packages/renderer\`：工作台与渲染
  - \`apps/remote-mobile\`、\`packages/remote-protocol\`：远程移动功能与协议
  - \`apps/model-proxy\`：模型代理服务
  - 通过 \`file:../KaiLoongOs/packages/*\` 引用同级内核包。
- **mobile** 是 Expo / React Native 应用；从目录可见 UI 源码在 \`src/\`，服务端在 \`server/\`，另有 \`tests/\`、\`plugins/\`。
- **mobile-native-android** 是独立 Kotlin / Compose 客户端，复用 Eonarc 云端服务；不是 React Native 工程，README 将其描述为迁移中的原生预览版。

### 常用入口

- 桌面开发和构建：在 \`FluxAgent/\` 执行 \`npm run dev:desktop\`、\`npm run build:packages\`。
- 内核构建与检查：在 \`KaiLoongOs/\` 执行 \`npm run build\`、\`npm run type-check\`、\`npm test\`。
- Expo 移动端：在 \`mobile/\` 执行 \`npm start\`、\`npm run check\` 覆盖格式、类型与测试。
- 原生 Android：在 \`mobile-native-android/\` 使用 Gradle Wrapper 构建与测试，具体命令见该项目 README。

以上梳理基于顶层 README、项目说明和各目录入口配置；没有运行构建或测试。`

export const structuredReadingSample = `工作区由独立内核、桌面产品和移动端组成，各项目在自己的目录内开发和构建。

\`\`\`text
TurboFlux/
├── KaiLoongOs/                  可复用的代理执行内核
├── FluxAgent/               Apache-2.0 开源桌面产品
├── mobile/                  Expo 移动端与云端服务
└── mobile-native-android/    原生 Android 预览版
\`\`\`

### 内核与桌面产品

KaiLoongOs 维护执行能力，FluxAgent 通过 \`file:../KaiLoongOs/packages/*\` 引用同级内核包。

| 模块 | 职责 |
| --- | --- |
| \`agent-runtime\`、\`tools\` | 代理执行与工具调用 |
| \`models\`、\`platform\` | 模型适配与平台能力 |
| \`conversations\`、\`contracts\`、\`profiles\` | 会话、协议与用户配置 |
| \`apps/desktop\` | 桌面应用 |
| \`packages/workbench\`、\`packages/renderer\` | 工作台与渲染 |
| \`apps/remote-mobile\`、\`packages/remote-protocol\` | 远程移动功能与协议 |
| \`apps/model-proxy\` | 模型代理服务 |

### 移动端

mobile 使用 Expo / React Native，包含客户端 src、云端 server，以及 tests 和 plugins。mobile-native-android 使用 Kotlin / Compose，复用 Eonarc 云端服务，当前为迁移中的原生预览版。

### 开发入口

| 目录 | 命令或说明 |
| --- | --- |
| \`FluxAgent/\` | \`npm run dev:desktop\`、\`npm run build:packages\` |
| \`KaiLoongOs/\` | \`npm run build\`、\`npm run type-check\`、\`npm test\` |
| \`mobile/\` | \`npm start\`、\`npm run check\` |
| \`mobile-native-android/\` | 使用 Gradle Wrapper，详见项目 README |

以上基于项目说明和入口配置，未运行构建或测试。`

export function createReadingReview(sample: 'dense' | 'structured') {
  document.body.innerHTML = `<div class="desktop-shell">
    <aside class="sidebar"><button class="new-task">新建任务</button><div class="sidebar-nav"><button class="sidebar-nav-item">插件</button></div><section class="sidebar-history"><div class="section-label">工作区</div><div class="workspace-task-group-header"><button class="workspace-task-group-toggle">TurboFlux</button></div><button class="conversation active"><span class="conversation-copy"><strong>梳理项目结构</strong></span></button><button class="conversation"><span class="conversation-copy"><strong>开发写实 Web 游戏</strong></span></button></section><footer class="sidebar-footer">设置</footer></aside>
    <section class="workbench-surface"><main class="main-panel"><header class="topbar"><div class="breadcrumb"><strong>梳理项目结构</strong></div></header><div class="main-scroll conversation-mode"><div class="transcript"></div><div class="composer-stack"><div class="composer-card"><textarea aria-label="任务输入" placeholder="交代一项工作，或粘贴需要处理的内容"></textarea><div class="composer-bottom"><div class="composer-tools"><button class="composer-add-button">+</button><button class="approval-pill">完全访问</button></div><div class="composer-submit"><button class="model-pill">GPT-6.1 Sol</button><button class="run-button" disabled>↑</button></div></div></div></div></div></main></section></div>`
  const host = document.querySelector<HTMLElement>('.transcript')!
  const node = (id: string, kind: TaskFlowNode['kind'], content: string): TaskFlowNode => ({
    id, kind, content, runId: 'review-run', ordinal: 1, phase: 'execution',
    status: 'completed', settled: true, createdAt: 1, updatedAt: 2,
  })
  const run: WorkRun = { id: 'review-run', conversationId: 'review', objective: '梳理项目结构',
    presentation: 'work', responseMode: 'task', status: 'completed', phase: 'completed',
    rootStepIds: [], steps: {}, activities: {}, startedAt: 1, updatedAt: 2, completedAt: 2 }
  const nodes = [node('input', 'input', '梳理项目结构'), node('progress', 'answer', '已确认项目边界，接下来整理模块职责与开发入口。'),
    node('read', 'tool', 'read_file'), node('cmd', 'tool', 'run_command'),
    node('thinking', 'thinking', '保留独立思考入口与原有滚动效果。'),
    node('final', 'answer', sample === 'dense' ? denseReadingSample : structuredReadingSample)]
  const state: TaskFlowProjectionState = { conversationId: 'review', source: 'work', revision: 1, lastSeq: nodes.length,
    sequenceGaps: [], order: nodes.map(n => n.id), nodes: Object.fromEntries(nodes.map(n => [n.id, n])) }
  const renderer = createTaskExecutionFlowRenderer(host, {
    createInput: n => createFallbackLinearMessage(n, 'user'), createAnswer: n => createFallbackLinearMessage(n, 'assistant'),
    resolveRun: () => run,
    resolveTool: n => ({ call: { id: n.id, name: n.content, arguments: n.id === 'read' ? { path: 'README.md' } : { command: 'ls -la' } },
      result: { toolCallId: n.id, name: n.content, output: 'review fixture', isError: false } }),
  })
  renderer.render(state)
  return { sample, finalText: host.querySelector('[data-task-flow-node-id="final"][data-final-delivery="true"] .message-content')?.textContent }
}

export function runReadingContentChecks() {
  const checks: string[] = []
  const assert = (condition: unknown, message: string) => { if (!condition) throw Error(message); checks.push(message) }
  const host = document.createElement('div')
  const source = '段落含有 `apps/desktop`。\n\n| 模块 | 职责 |\n| --- | --- |\n| `renderer` | 渲染 |\n\n```text\nroot/\n├── src/\n└── README.md\n```\n\n```ts\nconst answer = 42\n```'
  renderMarkdown(host, source, true)
  const tableText = host.querySelector('table')!.textContent
  assert(host.querySelectorAll('.markdown-table > table').length === 1, 'streaming table has one scroll viewport')
  renderMarkdown(host, source, false)
  renderMarkdown(host, source, false)
  assert(host.querySelectorAll('.markdown-table').length === 1 && host.querySelector('table')!.textContent === tableText, 'settling and repeated render preserve table data without nested wrappers')
  assert(host.querySelector('.code-block-plaintext pre code')?.textContent === 'root/\n├── src/\n└── README.md\n', 'plain-text diagrams keep exact whitespace and content')
  assert(host.querySelectorAll('.code-block:not(.code-block-plaintext) .hljs-keyword').length > 0, 'declared source code retains syntax highlighting')
  assert(host.querySelectorAll('button[aria-label="复制内容"]').length === 2, 'both plain text and source code retain accessible copy actions')
  const viewport = host.querySelector<HTMLElement>('.markdown-table')!
  assert(viewport.tabIndex === 0 && viewport.getAttribute('aria-label') === '表格', 'wide table is keyboard accessible')
  return checks
}
