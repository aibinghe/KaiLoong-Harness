import { disposeRichContent, renderMarkdown, renderThinkingContent } from '../../packages/renderer/src/richContent'

export async function runRichContentChecks(): Promise<string[]> {
  const checks: string[] = []
  const assert = (value: unknown, name: string) => { if (!value) throw new Error(name); checks.push(name) }
  const host = document.createElement('div')
  document.body.append(host)
  const release = async () => { disposeRichContent(host); await Promise.resolve(); host.replaceChildren() }
  const settle = async () => { await new Promise(resolve => setTimeout(resolve, 40)); await new Promise(resolve => requestAnimationFrame(resolve)) }
  const semantics = (element: HTMLElement) => {
    const clone = element.cloneNode(true) as HTMLElement
    for (const code of clone.querySelectorAll('pre code')) { const text = code.textContent || ''; code.replaceChildren(document.createTextNode(text)); code.classList.remove('hljs') }
    return clone.innerHTML
  }
  renderMarkdown(host, '# 标题\n\n保留这一段。\n\n正在', true)
  const heading = host.querySelector('h1'), paragraph = host.querySelector('p')
  renderMarkdown(host, '# 标题\n\n保留这一段。\n\n正在输出。\n\n```ts\nconst value = 1\n', true)
  assert(host.querySelector('h1') === heading && host.querySelector('p') === paragraph, 'stream retains completed block identity')
  assert(!host.querySelector('.code-block'), 'stream defers syntax decorations')
  const final = '# 标题\n\n保留这一段。\n\n正在输出。\n\n```ts\nconst value = 1\n```'
  renderMarkdown(host, final, false)
  const toolbar = host.querySelector('.code-toolbar')
  assert(host.querySelector('h1') === heading && host.querySelectorAll('.code-toolbar').length === 1, 'settlement retains prefix and decorates code once')
  renderMarkdown(host, final + '\n\n补充。', false)
  assert(host.querySelector('.code-toolbar') === toolbar, 'append retains decorated code and controls')
  renderMarkdown(host, '参见 [资料][ref]。\n\n尾部', true)
  assert(!host.querySelector('a'), 'unresolved reference remains text')
  renderMarkdown(host, '参见 [资料][ref]。\n\n尾部\n\n[ref]: https://example.com/paper', true)
  assert(host.querySelector('a')?.href === 'https://example.com/paper', 'late reference definitions invalidate earlier inline content')
  for (const source of [
    '- first\n- second\n\n  continued\n\n| 列 | 值 |\n| --- | --- |\n| A | B |',
    '```js\nconst x = "<script>"\n```\n\n**done**',
    '<table><tbody><tr><td>safe</td></tr></tbody></table>\n\n尾部',
    '> quoted\n>\n> - nested\n> - list\n\n## Heading',
  ]) {
    for (let length = 1; length < source.length; length += 7) renderMarkdown(host, source.slice(0, length), true)
    renderMarkdown(host, source, false)
    const fresh = document.createElement('div')
    renderMarkdown(fresh, source, false)
    await settle()
    assert(semantics(host) === semantics(fresh), 'stream completion equals fresh render: ' + source.slice(0, 18))
    disposeRichContent(fresh)
  }
  renderMarkdown(host, '<script>alert(1)</script>\n\n[bad](javascript:alert(1))\n\n<img src="https://example.com/x" onerror="alert(1)">', true)
  assert(!host.querySelector('script, [onerror], [href^="javascript:"]'), 'incremental blocks retain HTML and URL sanitization')
  renderMarkdown(host, '', true)
  assert(host.childNodes.length === 0, 'empty correction clears old blocks')
  renderThinkingContent(host, '第一段。\n\n第二段', true)
  const first = host.querySelector('p'), lastText = host.lastElementChild?.firstChild
  renderThinkingContent(host, '第一段。\n\n第二段继续', true)
  assert(host.querySelector('p') === first && host.lastElementChild?.firstChild === lastText, 'reasoning append retains paragraphs and trailing text node')
  renderThinkingContent(host, '改正', false)
  assert(host.children.length === 1 && host.textContent === '改正', 'reasoning corrections remove stale paragraphs and separators')
  await release()
  renderThinkingContent(host, '改正', false)
  assert(host.children.length === 1 && host.textContent === '改正', 'settled reasoning remounts after lazy content release')
  const live = '第一段。\n\n正在分析'
  renderThinkingContent(host, live, true)
  await release()
  renderThinkingContent(host, live, true)
  assert(host.children.length === 2 && host.textContent === live, 'streaming reasoning remounts unchanged content after lazy release')
  const remountedFirst = host.firstElementChild, remountedTail = host.lastElementChild?.firstChild
  renderThinkingContent(host, live + '继续', true)
  assert(host.firstElementChild === remountedFirst && host.lastElementChild?.firstChild === remountedTail && host.textContent === live + '继续', 'remounted reasoning preserves append-only paragraph and text identity')
  const released = '保留思考。\n\n<runtime_context>内部上下文</runtime_context>\n第二段。'
  for (let cycle = 0; cycle < 8; cycle++) {
    renderThinkingContent(host, released, false)
    await release()
    renderThinkingContent(host, released, false)
    assert(host.children.length === 2 && host.textContent === '保留思考。\n\n第二段。', `reasoning release cycle ${cycle + 1} restores normalized paragraphs once`)
  }
  disposeRichContent(host)
  await Promise.resolve()
  host.remove()
  return checks
}
