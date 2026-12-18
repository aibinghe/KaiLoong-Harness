import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  canHighlightCode,
  MAX_HIGHLIGHT_CHARACTERS,
  parseInlineFileReference,
  ReactDiffPreview,
  ReactThinkingContent,
  resolveHighlightLanguage,
} from './richContentReact'
import { translateForLocale } from '@fluxagent/i18n'
import type { ChangeSummary } from '@kailoongos/contracts/agentTypes'

function change(before: string, after: string): ChangeSummary {
  return { path: 'a.ts', before, after } as ChangeSummary
}
describe('bounded rich content work', () => {
  it('keeps large code and dense diff inputs off the expensive path', () => {
    expect(canHighlightCode('const ready = true')).toBe(true)
    expect(canHighlightCode('x'.repeat(MAX_HIGHLIGHT_CHARACTERS + 1))).toBe(false)
    expect(canHighlightCode('x\n'.repeat(801))).toBe(false)
  })
  it('normalizes common language aliases and detects inline file references without false positives', () => {
    expect(resolveHighlightLanguage('tsx')).toBe('typescript')
    expect(resolveHighlightLanguage('mjs')).toBe('javascript')
    expect(resolveHighlightLanguage('zsh')).toBe('bash')
    expect(parseInlineFileReference('apps/desktop/main.mjs:70')).toEqual({ path: 'apps/desktop/main.mjs', line: 70, column: undefined })
    expect(parseInlineFileReference('packages/renderer/src/richContentReact.ts#L42C5')).toEqual({ path: 'packages/renderer/src/richContentReact.ts', line: 42, column: 5 })
    expect(parseInlineFileReference('tokens.css')).toEqual({ path: 'tokens.css', line: undefined, column: undefined })
    expect(parseInlineFileReference('Node.js')).toBeNull()
    expect(parseInlineFileReference('highlight.js')).toBeNull()
    expect(parseInlineFileReference('https://example.com/a.ts')).toBeNull()
  })
  it('lets the kernel diff bound decide, so a 759-line new file is not downgraded to a plain preview', () => {
    const source = Array.from({ length: 759 }, (_, index) => `const value${index} = ${index}`).join('\n')
    const html = renderToStaticMarkup(createElement(ReactDiffPreview, { change: { ...change('', source), addedLines: 759, removedLines: 0 } as ChangeSummary }))
    // Hunks are computed after mount, so the first static paint is the header; it must not claim the file is too large.
    expect(html).toContain('+759')
    expect(html).not.toContain(translateForLocale('en', 'rich.diff.largeFile'))
    expect(html).not.toContain(translateForLocale('zh-CN', 'rich.diff.largeFile'))
  })
  it('renders expanded thinking as escaped plaintext and no Markdown tree', () => {
    const source = 'Reason **plain**\n\n<script>unsafe()</script>'
    const html = renderToStaticMarkup(createElement(ReactThinkingContent, { source, expanded: true }))
    expect(html).toContain('Reason **plain**')
    expect(html).toContain('&lt;script&gt;')
    expect(html).not.toContain('<strong>')
  })
  it('does not normalize or render collapsed thinking', () => {
    const unread = { toString() { throw new Error('Collapsed content was normalized') } } as unknown as string
    expect(renderToStaticMarkup(createElement(ReactThinkingContent, { source: unread, expanded: false }))).toBe('')
  })
})
