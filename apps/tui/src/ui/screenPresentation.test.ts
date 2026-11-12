import { describe, expect, it, vi } from 'vitest'
import { Lexer } from 'marked'
import chalk from 'chalk'
import stripAnsi from 'strip-ansi'
import type { ToolCall, ToolResult } from '@fluxos/contracts/agentTypes'
import { displayWidth } from '../terminal/index.js'
import { createTranscriptPresentation, renderTranscript } from './screenPresentation'
import { renderMarkdown } from './markdown'
import { appendBlock, createTranscript, reduceAgentEvent, type Block } from './transcript'

const tool: ToolCall = { id: 'a', name: 'run_command', arguments: { command: 'printf hello' } }
const result: ToolResult = { toolCallId: 'a', name: tool.name, output: 'hello', isError: false, data: { kind: 'command', command: 'printf hello', stdout: 'hello', stderr: '', process: { state: 'exited', exitCode: 0 }, expectedExitCodes: [0] } }
const text = (rows: ReturnType<typeof renderTranscript>) => rows.map(row => stripAnsi(row.text)).join('\n')
const transcript = (blocks: Block[]) => ({ ...createTranscript(), blocks })

describe('native transcript presentation', () => {
  it('uses one blank only at semantic boundaries, with none for hidden content or adjacent tools', () => {
    const rows = renderTranscript(transcript([
      { id: 'empty', kind: 'assistant', text: '', continuation: false },
      { id: 'u', kind: 'user', text: 'hello' },
      { id: 'a', kind: 'assistant', text: 'first', continuation: false },
      { id: 'b', kind: 'assistant', text: 'continued', continuation: true },
      { id: 't1', kind: 'tool', call: tool, status: 'running' },
      { id: 't2', kind: 'tool', call: { ...tool, id: 'b' }, status: 'completed', result: { ...result, output: '', data: undefined } },
      { id: 'c', kind: 'assistant', text: 'final', continuation: false },
    ]), { width: 80, previewLines: 0 })
    expect(rows[0]?.blockId).toBe('u')
    expect(rows.filter(row => row.kind === 'gap').map(row => row.id)).toEqual(['gap:u:a', 'gap:b:t1', 'gap:t2:c'])
    expect(text(rows)).toContain('› hello\n\n● first\n  continued')
    expect(rows.at(-1)?.text.trim()).not.toBe('')
  })

  it('expands and collapses a tool in place with complete output beyond old line limits', () => {
    const output = Array.from({ length: 1200 }, (_, index) => `evidence line ${index}`).join('\n')
    let state = reduceAgentEvent(createTranscript(), { type: 'tool:call', toolCall: tool })
    state = reduceAgentEvent(state, { type: 'tool:result', toolResult: { ...result, output, data: { ...result.data as Extract<NonNullable<ToolResult['data']>, { kind: 'command' }>, stdout: output } } })
    const id = state.blocks[0]!.id
    const collapsed = renderTranscript(state, { width: 80 })
    const expanded = renderTranscript(state, { width: 80, expanded: new Set([id]) })
    const again = renderTranscript(state, { width: 80 })
    expect(collapsed[0]!.id).toBe(expanded[0]!.id)
    expect(text(collapsed)).toContain('evidence line 0')
    expect(text(collapsed)).not.toContain('$ printf hello')
    expect(text(expanded)).toContain('evidence line 1199')
    expect(expanded.length).toBeGreaterThan(1200)
    expect(text(again)).toBe(text(collapsed))
    expect(new Set(expanded.map(row => row.id)).size).toBe(expanded.length)
  })

  it.each([40, 60])('reserves command exit/failure evidence before truncating the target at %i columns', width => {
    const longCall = { ...tool, arguments: { command: 'run-a-very-long-command ' + 'argument '.repeat(30) } }
    const ok = transcript([{ id: 'tool:a', kind: 'tool', call: longCall, result, status: 'completed' }])
    const done = renderTranscript(ok, { width })[0]!
    expect(stripAnsi(done.text)).not.toMatch(/(?:exit|退出码) 0/)
    expect(stripAnsi(done.text)).toContain('run-a-very-long-command')
    expect(displayWidth(done.text)).toBeLessThanOrEqual(width)
    const failed = transcript([{ id: 'tool:a', kind: 'tool', call: longCall, result: { ...result, output: 'Permission denied while running a long command', isError: true }, status: 'failed' }])
    const error = renderTranscript(failed, { width })[0]!
    expect(stripAnsi(error.text)).toMatch(/failed|失败/)
    expect(displayWidth(error.text)).toBeLessThanOrEqual(width)
    expect(error.toggleable).toBe(true)
    const expanded = renderTranscript(failed, { width, expanded: new Set(['tool:a']) })
    expect(text(expanded).replace(/^(?:  ⎿ |    )/gm, '').replace(/\n/g, '')).toContain('Permission denied while running a long command')
  })

  it('summarizes successful reads while retaining raw source only in their original disclosure', () => {
    const read = { id: 'read', name: 'read_file', arguments: { path: 'src/a.ts' } }
    const short = transcript([{ id: 'tool:read', kind: 'tool', call: read, result: { toolCallId: read.id, name: read.name, output: '     1→one\n     2→two', isError: false }, status: 'completed' }])
    const plainRows = renderTranscript(short, { width: 80 })
    const opened = renderTranscript(short, { width: 80, expanded: new Set(['tool:read']) })
    expect(plainRows[0]).toMatchObject({ toggleable: true, expanded: false })
    expect(stripAnsi(plainRows[0]!.text)).not.toMatch(/[▸▾]/)
    expect(plainRows).toHaveLength(2)
    expect(text(plainRows)).toMatch(/Read 2 lines|读取了 2 行/)
    expect(text(plainRows)).not.toContain('1→')
    expect(text(opened)).toContain('1→one')
    expect(text(opened)).toContain('2→two')
    const empty = transcript([{ id: 'tool:read', kind: 'tool', call: read, result: { toolCallId: read.id, name: read.name, output: '', isError: false }, status: 'completed' }])
    const emptyRows = renderTranscript(empty, { width: 80 })
    expect(emptyRows).toHaveLength(2)
    expect(emptyRows[0]?.toggleable).toBe(false)
    expect(text(emptyRows)).toMatch(/No output|无输出/)
    const command = renderTranscript(transcript([{ id: 'tool:a', kind: 'tool', call: tool, result, status: 'completed' }]), { width: 80 })
    expect(command[0]?.toggleable).toBe(false)
    expect(text(command)).toContain('  ⎿ hello')
    expect(text(command)).not.toContain('stdout:')
    expect(text(command)).not.toContain('$ printf hello')
  })

  it('uses one result gutter, aligned continuation, and no decorative tree ladder', () => {
    const value = { ...result, output: 'first\nsecond\nthird', data: undefined }
    const rows = renderTranscript(transcript([{ id: 'tool:a', kind: 'tool', call: tool, result: value, status: 'completed' }]), { width: 80 })
    expect(stripAnsi(rows[1]!.text)).toBe('  ⎿ first')
    expect(stripAnsi(rows[2]!.text)).toBe('    second')
    expect(stripAnsi(rows[3]!.text)).toBe('    third')
    expect(text(rows)).not.toMatch(/[│└]/)
    expect(text(rows)).not.toMatch(/[▸▾]/)
  })

  it('keeps ordinary messages and successful tools in the terminal foreground', () => {
    const level = chalk.level
    chalk.level = 1
    try {
      const state = transcript([
        { id: 'u', kind: 'user', text: 'plain prompt' },
        { id: 'a', kind: 'assistant', text: 'plain answer', continuation: false },
        { id: 'tool:a', kind: 'tool', call: tool, result, status: 'completed' },
      ])
      const rows = createTranscriptPresentation().render(state, { width: 80 })
      // Only the tool's status bullet is coloured; message text and the tool header text stay in the foreground.
      const output = rows.map(row => row.text.replace('\x1b[32m●\x1b[39m', '●')).join('\n')
      expect(rows.find(row => row.id === 'tool:a:header')?.text.startsWith('\x1b[32m●\x1b[39m')).toBe(true)
      expect(output).not.toContain('\x1b[32m')
      expect(output).not.toContain('\x1b[36m')
      expect(rows.find(row => row.blockId === 'u')?.text).not.toContain('\x1b[1m')
      const long = { ...state, blocks: [...state.blocks, { id: 'long', kind: 'tool' as const, call: tool, result: { ...result, output: 'x'.repeat(500), data: undefined }, status: 'completed' as const }] }
      const focused = createTranscriptPresentation().render(long, { width: 80, selectedBlockId: 'long' })
      expect(focused.find(row => row.id === 'long:header')?.text).toContain('\x1b[36m')
    } finally { chalk.level = level }
  })

  it('uses Markdown relationships for space and constrains long table cells to their columns', () => {
    const source = '# Result\n\nSteps:\n\n- first\n- second\n\nNext paragraph.\n\nAnother paragraph.'
    const output = stripAnsi(renderMarkdown(source))
    expect(output).toBe('Result\nSteps:\n• first\n• second\n\nNext paragraph.\n\nAnother paragraph.')
    const table = '| Name | Value |\n|---|---|\n| ' + '中'.repeat(50) + ' | ' + 'v'.repeat(60) + ' |\n'
    for (const width of [12, 20, 42, 80]) {
      const rows = renderTranscript(transcript([{ id: 'table', kind: 'assistant', text: table, continuation: false }]), { width })
      expect(rows.every(row => displayWidth(row.text) <= width)).toBe(true)
      const plain = text(rows)
      expect(plain.match(/中/g)?.length).toBe(50)
      expect(plain.match(/v/g)?.length).toBe(60)
      expect(plain).not.toContain('|---|')
    }
  })

  it('adds a full command only when its actually drawn header target is shortened', () => {
    let focusBoundary = false
    for (let length = 30; length < 76; length++) {
      const target = 'x'.repeat(length), call = { ...tool, arguments: { command: target } }
      const value = { ...result, data: { ...result.data as Extract<NonNullable<ToolResult['data']>, { kind: 'command' }>, command: target, cwd: '/workspace' } }
      const state = transcript([{ id: 'tool:a', kind: 'tool', call, result: value, status: 'completed' }])
      const expanded = renderTranscript(state, { width: 80, expanded: new Set(['tool:a']) })
      const focused = renderTranscript(state, { width: 80, expanded: new Set(['tool:a']), selectedBlockId: 'tool:a' })
      const fullyShown = stripAnsi(expanded[0]!.text).includes(target)
      const focusShown = stripAnsi(focused[0]!.text).includes(target)
      if (fullyShown) expect(text(expanded)).not.toContain('$ ')
      if (fullyShown && !focusShown) {
        focusBoundary = true
        const body = focused.slice(1).map(row => stripAnsi(row.text).replace(/^(?:  ⎿ |    )/, '')).join('')
        expect(body).toContain('$ ' + target)
      }
    }
    expect(focusBoundary).toBe(true)
  })

  it('counts returned read ranges rather than receipt lines and includes blank source lines', () => {
    const call = { id: 'read', name: 'read_file', arguments: { path: 'file.txt' } }
    const value = { toolCallId: call.id, name: call.name, output: '[bounded receipt]\none\n\ntwo', isError: false,
      retrieval: { operation: 'read_file' as const, scope: 'file.txt', resources: [{ path: 'file.txt', kind: 'file' as const, state: 'read' as const, line: 10, endLine: 12 }], totalIsExact: true, truncated: false } }
    const rows = renderTranscript(transcript([{ id: 'tool:read', kind: 'tool', call, result: value, status: 'completed' }]), { width: 80 })
    expect(text(rows)).toMatch(/Read 3 lines|读取了 3 行/)
    expect(text(rows)).not.toContain('bounded receipt')
    const fallback = renderTranscript(transcript([{ id: 'tool:fallback', kind: 'tool', call, result: { ...value, output: 'one\n\ntwo', retrieval: undefined }, status: 'completed' }]), { width: 80 })
    expect(text(fallback)).toMatch(/Read 3 lines|读取了 3 行/)
  })

  it.each([
    '```ts\n  const x = "0123456789abcdefghijklmnopqrstuvwxyz";\n```',
    '- item\n\n  ```ts\n    const x = "0123456789abcdefghijklmnopqrstuvwxyz";\n  ```',
  ])('retains the code base and source indent on every soft-wrapped continuation: %s', source => {
    const rows = renderTranscript(transcript([{ id: 'code', kind: 'assistant', text: source, continuation: false }]), { width: 26 })
    const start = rows.findIndex(row => stripAnsi(row.text).includes('const x'))
    expect(start).toBeGreaterThanOrEqual(0)
    const codeRows = rows.slice(start).filter(row => stripAnsi(row.text).trim())
    const indent = /^ */.exec(stripAnsi(codeRows[0]!.text))![0].length
    expect(indent).toBeGreaterThanOrEqual(6)
    expect(codeRows.length).toBeGreaterThan(1)
    expect(codeRows.every(row => /^ */.exec(stripAnsi(row.text))![0].length === indent)).toBe(true)
    expect(codeRows.map(row => stripAnsi(row.text).slice(indent)).join('')).toBe('const x = "0123456789abcdefghijklmnopqrstuvwxyz";')
  })

  it('keeps status columns compact and uses labeled records in a narrow three-column table', () => {
    const path = 'src/components/ConversationRenderer.tsx'
    const source = '| 文件 | 状态 | 说明 |\n|---|---|---|\n| ' + path + ' | 完成 | 详细说明 |\n'
    const wide = stripAnsi(renderMarkdown(source, { width: 110 }))
    expect(wide).toContain(path)
    const head = wide.split('\n')[0]!
    const statusAt = displayWidth(head.slice(0, head.indexOf('状态')))
    const descriptionAt = displayWidth(head.slice(0, head.indexOf('说明')))
    expect(descriptionAt - statusAt).toBe(10)
    const narrow = stripAnsi(renderMarkdown(source, { width: 35 }))
    expect(narrow).toContain('文件:')
    expect(narrow).toContain('状态: 完成')
    expect(narrow).toContain('说明: 详细说明')
  })

  it('presents a declined permission quietly while retaining its exact policy receipt in details', () => {
    const raw = 'Error: User denied permission. Request approval mode: confirm file changes, commands, and external actions'
    const value = { ...result, output: raw, isError: true, errorKind: 'permission' as const, data: undefined }
    const state = transcript([{ id: 'denied', kind: 'tool', call: tool, result: value, status: 'failed' }])
    const level = chalk.level
    chalk.level = 1
    try {
      const surface = createTranscriptPresentation()
      const collapsed = surface.render(state, { width: 80 })
      expect(text(collapsed)).toMatch(/Denied|已拒绝/)
      expect(text(collapsed)).toMatch(/You declined this operation\.|你拒绝了这次操作。/)
      expect(text(collapsed)).not.toContain('Request approval mode:')
      expect(text(collapsed)).not.toMatch(/failed|失败/)
      expect(collapsed.map(row => row.text).join('')).not.toContain('\x1b[31m')
      expect(collapsed[0]).toMatchObject({ toggleable: true, expanded: false })
      const expanded = surface.render(state, { width: 80, expanded: new Set(['denied']) })
      const evidence = expanded.slice(1).map(row => stripAnsi(row.text).replace(/^(?:  ⎿ |    )/, '')).join('')
      expect(evidence).toContain(raw)
      expect(expanded[0]!.id).toBe(collapsed[0]!.id)
    } finally { chalk.level = level }
  })

  it('localizes only the exact kernel guidance notice without changing its source', () => {
    const source = 'Guidance added to the current run.'
    const state = transcript([{ id: 'guidance', kind: 'notice', tone: 'info', text: source }, { id: 'other', kind: 'notice', tone: 'info', text: source + ' Additional detail.' }])
    const rows = renderTranscript(state, { width: 120 })
    expect(text(rows)).toMatch(/Guidance added to the current task\.|说明已加入当前任务。/)
    expect(text(rows)).toContain(source + ' Additional detail.')
    expect(state.blocks[0]).toMatchObject({ text: source })
  })

  it('keeps thinking at its own original row when toggled after completion', () => {
    let state = reduceAgentEvent(createTranscript(), { type: 'stream:start' }, 0)
    state = reduceAgentEvent(state, { type: 'stream:thinking_delta', text: 'inspect the source' }, 0)
    state = reduceAgentEvent(state, { type: 'stream:delta', text: 'The result.' }, 3000)
    state = reduceAgentEvent(state, { type: 'stream:end' }, 4000)
    const id = state.blocks[0]!.id
    const collapsed = renderTranscript(state, { width: 80 })
    const open = renderTranscript(state, { width: 80, expanded: new Set([id]) })
    expect(collapsed[0]!.id).toBe(open[0]!.id)
    expect(open[0]).toMatchObject({ blockId: id, expanded: true, toggleable: true })
    expect(text(open)).toContain('inspect the source')
    expect(text(open).indexOf('inspect the source')).toBeLessThan(text(open).indexOf('The result.'))
    expect(text(collapsed)).not.toContain('inspect the source')
  })

  it('wraps Chinese and emoji graphemes without a physical row exceeding usable columns', () => {
    const source = '中文布局精确对齐 👩‍💻 中文正文与标点，结束。'.repeat(4)
    const state = appendBlock(createTranscript(), { kind: 'assistant', text: source, continuation: false })
    for (const width of [8, 17, 40]) {
      const rows = renderTranscript(state, { width })
      expect(rows.every(row => displayWidth(row.text) <= width)).toBe(true)
      expect(text(rows).replace(/^[● ]+/gm, '').replace(/\n/g, '')).toContain('中文布局精确对齐')
      expect(new Set(rows.map(row => row.id)).size).toBe(rows.length)
    }
    const narrow = renderTranscript(state, { width: 17 })
    const wide = renderTranscript(state, { width: 40 })
    expect(narrow[0]!.id).toBe(wide[0]!.id)
    expect(narrow.filter(row => row.kind !== 'gap').map(row => row.sourceOffset)).toEqual([...narrow.filter(row => row.kind !== 'gap').map(row => row.sourceOffset)].sort((a, b) => a - b))
  })

  it('does not re-render unchanged blocks on spinner ticks', () => {
    const surface = createTranscriptPresentation()
    let state = appendBlock(createTranscript(), { kind: 'assistant', text: 'Stable **source**.\n\nSecond paragraph.', continuation: false })
    state = reduceAgentEvent(state, { type: 'tool:call', toolCall: tool })
    const first = surface.render(state, { width: 80, spinnerFrame: 0 })
    const next = surface.render(state, { width: 80, spinnerFrame: 1 })
    expect(next[0]).toBe(first[0])
    expect(next.find(row => row.blockId === 'tool:a' && row.kind === 'tool')?.text).not.toBe(first.find(row => row.blockId === 'tool:a' && row.kind === 'tool')?.text)
  })

  it('retains every immutable history cache past the old 512-block threshold', () => {
    const surface = createTranscriptPresentation()
    const blocks: Block[] = Array.from({ length: 650 }, (_, index) => ({ id: `history-${index}`, kind: 'assistant', text: `History **${index}**.`, continuation: false }))
    blocks.push({ id: 'tool:a', kind: 'tool', call: tool, status: 'running' })
    const state = transcript(blocks)
    const lex = vi.spyOn(Lexer.prototype, 'lex')
    try {
      const first = surface.render(state, { width: 80, spinnerFrame: 0 })
      const count = lex.mock.calls.length
      const next = surface.render(state, { width: 80, spinnerFrame: 1 })
      expect(count).toBeGreaterThan(650)
      expect(lex.mock.calls.length).toBe(count)
      expect(next[0]).toBe(first[0])
      expect(next.find(row => row.blockId === 'history-649' && row.kind !== 'gap')).toBe(first.find(row => row.blockId === 'history-649' && row.kind !== 'gap'))
    } finally { lex.mockRestore() }
  })

  it('budgets collapsed output after visual wrapping, including its omission hint', () => {
    const hugeLine = '中文'.repeat(2000)
    const state = transcript([{ id: 'tool:a', kind: 'tool', call: tool, status: 'completed', result: { ...result, output: hugeLine, data: undefined } }])
    const collapsed = renderTranscript(state, { width: 24, previewLines: 3 })
    expect(collapsed).toHaveLength(4)
    expect(collapsed.at(-1)?.id).toBe('tool:a:preview-more')
    expect(text(collapsed)).toContain('…')
    const expanded = renderTranscript(state, { width: 24, expanded: new Set(['tool:a']) })
    expect(expanded.length).toBeGreaterThan(300)
    expect(expanded.every(row => displayWidth(row.text) <= 24)).toBe(true)
  })

  it('holds streaming table alignment in its mutable tail and preserves all rows on completion', () => {
    const surface = createTranscriptPresentation()
    let state = reduceAgentEvent(createTranscript(), { type: 'stream:start' })
    state = reduceAgentEvent(state, { type: 'stream:delta', text: 'Stable opening.\n\nSecond paragraph.\n\n| Item | Value |\n|---|---|\n| a | 1 |\n' })
    const first = surface.render(state, { width: 60 })
    state = reduceAgentEvent(state, { type: 'stream:delta', text: '| substantially longer label | 222 |\n' })
    const next = surface.render(state, { width: 60 })
    expect(next[0]?.text).toBe(first[0]?.text)
    expect(text(next)).toContain('substantially longer label')
    expect(text(next)).not.toContain('|---|---|')
    const tableStart = next.findIndex(row => stripAnsi(row.text).trimStart().startsWith('Item'))
    expect(next[tableStart]?.text).toBe(first[tableStart]?.text)
    expect(next[tableStart + 1]?.text).toBe(first[tableStart + 1]?.text)
    state = reduceAgentEvent(state, { type: 'stream:end' })
    const done = surface.render(state, { width: 60 })
    expect(text(done)).toContain('substantially longer label')
    expect(text(done)).toContain('222')
    expect(text(done)).not.toContain('|---|---|')
  })

  it.each([
    '[label][target]\n\nMiddle paragraph.\n\n[target]: https://example.test/path "Reference title"\n',
    '[label][target]\n\n```text\n[target]: https://not-a-reference.test\n```\n',
    '[label][target]\n\n[target]:\n  https://example.test/path\n  "Multiline title"\n',
    '- first **item**\n- second item\n\n  continuation\n\n1. ordered\n2. next\n',
    'Introduction.\n\n```ts\nconst a = 1\n\nconst b = 2\n```\n\nEnding.\n',
    '| 标题 | Value |\n|---|---|\n| 中文 | 10 |\n| Longer item | 20 |\n',
  ])('matches canonical one-shot Markdown after streamed settlement: %s', source => {
    const surface = createTranscriptPresentation()
    let state = reduceAgentEvent(createTranscript(), { type: 'stream:start' })
    for (const chunk of source.match(/.{1,7}/gsu) ?? []) {
      state = reduceAgentEvent(state, { type: 'stream:delta', text: chunk })
      surface.render(state, { width: 500 })
    }
    state = reduceAgentEvent(state, { type: 'stream:end' })
    const output = surface.render(state, { width: 500 }).map(row => stripAnsi(row.text)).map(line => /^(?:● |  )/.test(line) ? line.slice(2) : line).join('\n')
    expect(output).toBe(stripAnsi(renderMarkdown(source, { width: 498 })))
    if (source.includes('not-a-reference')) expect(output).toContain('[label][target]')
    if (source.includes('https://example.test')) expect(output).not.toContain('[target]:')
  })

  it('removes untrusted terminal controls before adding generated styles', () => {
    const state = appendBlock(createTranscript(), { kind: 'assistant', text: 'safe\x1b[2J\x1b]0;hijack\x07 **text**', continuation: false })
    const output = renderTranscript(state, { width: 80 }).map(row => row.text).join('\n')
    expect(output).not.toContain('\x1b[2J')
    expect(output).not.toContain('hijack')
    expect(stripAnsi(output)).toBe('● safe text')
  })
})
