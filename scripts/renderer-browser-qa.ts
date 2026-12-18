import { disposeRichContent, renderMarkdown } from '@fluxagent/renderer/richContent'
import { runExecutionFlowChecks } from './fixtures/execution-flow-dom'

function assert(value: unknown, message: string): asserts value { if (!value) throw new Error(message) }
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))

async function run() {
  const flow = await runExecutionFlowChecks()
  assert(!flow.failures.length, flow.failures.join('\n'))
  const results = [...flow.checks]
  const markdown = document.createElement('section'); document.body.append(markdown)
  renderMarkdown(markdown, '<script>window.compromised=true</script><img src="x" onerror="window.compromised=true"><a href="javascript:alert(1)">unsafe</a>')
  assert(Object.keys(markdown).some(key => key.startsWith('__reactContainer$')), 'Production rich content did not mount a React root')
  assert(!markdown.querySelector('script, [onerror], [href^="javascript:"]'), 'Sanitize unsafe Markdown')
  results.push('Markdown sanitization')
  const chain = [
    'renderer/main.ts → mountWorkbench() → workbench.ts (5,750 行，宿主 UI 装配)',
    '        ↕ preload.cjs (179 行) / IPC',
    'main.mjs (2,440 行，Electron、原生浏览器/电脑/终端驱动)',
    '        → runtimeHost.ts (1,403 行，DesktopRuntimeHost)',
    '        → @fluxagent/workbench WorkbenchRuntime',
    '        → @kailoongos/agent-runtime createAgentRuntime / AgentEngine',
  ].join('\n')
  const plainFence = '```\n' + chain + '\n```'
  renderMarkdown(markdown, plainFence, true)
  assert(!markdown.querySelector('.code-toolbar'), 'Defer code decoration while streaming')
  renderMarkdown(markdown, plainFence)
  assert(markdown.querySelector('.code-toolbar span')?.textContent === 'text', 'Do not guess a language for an unlabelled runtime diagram')
  assert(markdown.querySelector('pre code')?.textContent === chain + '\n', 'Preserve the exact runtime diagram text')
  assert(!markdown.querySelector('[class*=language-swift], .hljs-keyword'), 'Plain text has no inferred syntax highlighting')
  const sameBlock = markdown.firstElementChild
  renderMarkdown(markdown, plainFence)
  assert(markdown.firstElementChild === sameBlock, 'Retain unchanged Markdown DOM')
  for (const language of ['text', 'plaintext', 'unknown-language']) {
    renderMarkdown(markdown, '```' + language + '\n' + chain + '\n```')
    assert(markdown.querySelector('.code-toolbar span')?.textContent === language, 'Preserve the declared language label')
    assert(markdown.querySelector('pre code')?.textContent === chain + '\n', 'Preserve literal text in non-code fences')
  }
  renderMarkdown(markdown, '```js\nconst ready = true;\n```')
  assert(markdown.querySelector('.code-toolbar span')?.textContent === 'js', 'Keep the author language alias')
  const highlightDeadline = performance.now() + 2000
  while (!markdown.querySelector('.hljs-keyword') && performance.now() < highlightDeadline) { await new Promise(resolve => setTimeout(resolve, 20)); await frame() }
  assert(markdown.querySelector('.hljs-keyword')?.textContent === 'const', 'Highlight an explicitly declared programming language')
  results.push('plain-text fences, explicit code languages and streaming settlement')
  renderMarkdown(markdown, '```js\nconst queuedHighlight = true;\n```')
  disposeRichContent(markdown); await Promise.resolve(); await frame()
  assert(markdown.childNodes.length === 0, 'React disposal retained content or an idle highlight repainted it')
  renderMarkdown(markdown, 'A clean React remount.', true)
  assert(markdown.textContent?.trim() === 'A clean React remount.', 'Rich content failed to remount after disposal')
  disposeRichContent(markdown); await Promise.resolve(); markdown.remove()
  results.push('actual React root, deferred-work cleanup and remount lifecycle')
  return { ok: true, checks: results, actualReactRoot: true }
}

;(window as unknown as { qaResult: Promise<unknown> }).qaResult = run()
