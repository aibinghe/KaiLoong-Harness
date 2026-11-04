import { describe, expect, it } from 'vitest'
import { marked } from 'marked'
import { markdownBlockHtml, parseStreamingMarkdown, type MarkdownSnapshot } from './streamingMarkdown'

const canonical = (source: string): string => marked.parse(source, { async: false, breaks: true, gfm: true }) as string
const html = (snapshot: MarkdownSnapshot): string => snapshot.blocks.map(markdownBlockHtml).join('')
function appendChunks(source: string, size = 13): MarkdownSnapshot {
  let state: MarkdownSnapshot | undefined
  for (let end = 1; end <= source.length; end += size) {
    const partial = source.slice(0, end)
    state = parseStreamingMarkdown(partial, true, state)
    expect(html(state)).toBe(canonical(partial))
  }
  // The last content chunk may arrive with settlement instead of a separate delta.
  state = parseStreamingMarkdown(source, false, state)
  expect(html(state)).toBe(canonical(source))
  return state
}

describe('incremental Markdown semantic boundaries', () => {
  it('does not lex the immutable history when ordinary text appends', () => {
    const history = Array.from({ length: 500 }, (_, index) => `Paragraph ${index} with **bold** text.\n\n`).join('')
    const first = parseStreamingMarkdown(history + 'Tail one\n\nTail two', true)
    const next = parseStreamingMarkdown(first.source + ' continued', true, first)
    expect(next.parsedCharacters).toBeLessThan(100)
    expect(next.referenceScanBlocks).toBeLessThan(6)
    expect(next.stableLinks).toBe(first.stableLinks)
    expect(next.blocks[0]).toBe(first.blocks[0])
    expect(html(next)).toBe(canonical(next.source))
  })
  it('keeps a long unclosed fence mutable and receives its final closing chunk', () => {
    appendChunks('Intro\n\nStable paragraph\n\n```typescript\n' + 'const value = 1\n'.repeat(700) + '```\n\nFinal **answer**.', 307)
  })
  it('allows a previous paragraph to become a table or setext heading', () => {
    appendChunks('First\n\nSecond\n\nName | Value\n--- | ---\nFlux | 42\n\nA heading\n===\n\nDone.')
  })
  it('invalidates earlier inline references when a later definition arrives', () => {
    const first = parseStreamingMarkdown('See [docs][ref].\n\nSecond\n\nThird\n\nFourth', true)
    const next = parseStreamingMarkdown(first.source + '\n\n[ref]: https://example.com "Docs"\n', true, first)
    expect(next.blocks[0]).not.toBe(first.blocks[0])
    expect(html(next)).toContain('href="https://example.com"')
    expect(html(next)).toBe(canonical(next.source))
    appendChunks('[first]: https://a.example\n\n[first] and [last].\n\n[last]: https://b.example\n\nDone.', 7)
  })
  it('retains HTML nesting across Markdown blocks without freezing an open tag', () => {
    appendChunks('Intro\n\nStable\n\n<div>\n<section>\nhello\n\n**nested paragraph**\n</section>\n</div>\n\nLast.', 5)
  })
  it('handles nested lists, block quotes, CRLF and replacements', () => {
    appendChunks('One\r\n\r\n> **Quote**\r\n> - Item\r\n>   - Child\r\n\r\n- First\r\n  continuation\r\n- Second\r\n\r\nEnd', 11)
    const first = parseStreamingMarkdown('Old content\n\nOld tail', true)
    const replacement = parseStreamingMarkdown('New **answer**\n\nTail', true, first)
    expect(html(replacement)).toBe(canonical(replacement.source))
  })
  it('marks only code-bearing blocks for settlement decoration', () => {
    const state = parseStreamingMarkdown('**Plain** paragraph\n\n- List\n\n  ```js\n  const nested = true\n  ```\n\n<div>\n<pre><code>raw</code></pre>\n</div>', true)
    expect(state.blocks[0].decorationSensitive).toBe(false)
    expect(state.blocks.some(block => block.tokens[0]?.type === 'list' && block.decorationSensitive)).toBe(true)
    expect(state.blocks.some(block => block.html && block.decorationSensitive)).toBe(true)
    const settled = parseStreamingMarkdown(state.source, false, state)
    expect(settled.blocks[0]).toBe(state.blocks[0])
  })
  it('carries stable reference definitions without scanning history again', () => {
    const source = '[ref]: https://example.com\n\n' + Array.from({ length: 400 }, (_, index) => `Paragraph ${index} [ref].\n\n`).join('')
    const first = parseStreamingMarkdown(source + 'Tail one\n\nTail two', true)
    const next = parseStreamingMarkdown(first.source + ' continued', true, first)
    expect(next.referenceScanBlocks).toBeLessThan(6)
    expect(next.stableLinks).toBe(first.stableLinks)
    expect(html(next)).toBe(canonical(next.source))
  })
  it('preserves the completed final state for an unchanged last source', () => {
    const first = parseStreamingMarkdown('```js\nconst result = 1', true)
    const done = parseStreamingMarkdown(first.source, false, first)
    expect(done.streaming).toBe(false)
    expect(done.parsedCharacters).toBe(first.source.length)
    expect(html(done)).toBe(canonical(first.source))
    expect(parseStreamingMarkdown(done.source, false, done)).toBe(done)
  })
})
