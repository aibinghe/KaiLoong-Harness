import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ChildAgentList, ChildAgentTranscript, createChildTranscriptUiState } from './childAgentPanelReact'
import type { ChildConversationItem } from '@fluxos/presentation/childTranscriptProjection'

describe('child agent React views', () => {
  it('escapes agent names and preserves distinct identities in running and finished groups', () => {
    const html = renderToStaticMarkup(createElement(ChildAgentList, { rows: [
      { agentId: 'a', name: '<script>A</script>', roleLabel: 'Engineer', color: 'blue', status: 'Running', running: true },
      { agentId: 'b', name: 'B', roleLabel: 'Reviewer', color: 'rose', status: 'Completed', running: false },
    ], onSelect: () => undefined }))
    expect(html).toContain('data-agent-id="a"')
    expect(html).toContain('data-agent-id="b"')
    expect(html).toContain('&lt;script&gt;A&lt;/script&gt;')
    expect(html).not.toContain('<script>')
    expect((html.match(/<h3>/g) || []).length).toBe(2)
  })
  it('keeps collapsed thinking and native tool bodies outside the render work', () => {
    const unread = { toString() { throw new Error('Collapsed reasoning was normalized') } } as unknown as string
    const items = [
      { id: 'message', kind: 'message', turn: { id: 'turn', role: 'assistant', content: '', timestamp: 0, metadata: { thinking: { content: unread, status: 'completed' } } } },
      { id: 'tools', kind: 'tools', tools: [{ call: { id: 'call', name: 'run_command', arguments: { command: 'echo test' } } }] },
    ] as ChildConversationItem[]
    const html = renderToStaticMarkup(createElement(ChildAgentTranscript, { items, resultText: '', summarize: () => 'Command', ui: createChildTranscriptUiState() }))
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('Command')
    expect(html).not.toContain('child-tool-native')
    expect(html).not.toContain('thinking-paragraph')
  })
  it('restores reasoning and tool disclosure state independently for each inspected view', () => {
    const first = createChildTranscriptUiState(), second = createChildTranscriptUiState()
    first.reasoning.add('message'); first.tools.add('tools')
    expect(second.reasoning.size).toBe(0)
    expect(second.tools.size).toBe(0)
    const items: ChildConversationItem[] = [{ id: 'message', kind: 'message', turn: { id: 'turn', role: 'assistant', content: '', timestamp: 0, metadata: { thinking: { content: '**plain**', status: 'completed' } } } }]
    const html = renderToStaticMarkup(createElement(ChildAgentTranscript, { items, resultText: '', summarize: () => '', ui: first }))
    expect(html).toContain('aria-expanded="true"')
    expect(html).toContain('**plain**')
    expect(html).not.toContain('<strong>plain</strong>')
  })
})
