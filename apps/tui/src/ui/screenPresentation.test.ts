import { describe, expect, it, vi } from 'vitest'
import { Lexer } from 'marked'
import chalk from 'chalk'
import stripAnsi from 'strip-ansi'
import type { ToolCall, ToolResult } from '@fluxos/contracts/agentTypes'
import { displayWidth } from '../terminal/index.js'
import { createTranscriptPresentation, renderTranscript } from './screenPresentation.js'
import { renderMarkdown } from './markdown.js'
import { shimmerLabel, spinnerFrames } from './motion.js'
import { glyphs } from './theme.js'
import { appendBlock, createTranscript, reduceAgentEvent, type Block } from './transcript.js'

const tool: ToolCall = { id: 'a', name: 'run_command', arguments: { command: 'printf hello' } }
const result: ToolResult = {
  toolCallId: 'a',
  name: tool.name,
  output: 'hello',
  isError: false,
  data: {
    kind: 'command',
    command: 'printf hello',
    stdout: 'hello',
    stderr: '',
    process: { state: 'exited', exitCode: 0 },
    expectedExitCodes: [0],
  },
}

const text = (rows: ReturnType<typeof renderTranscript>) => rows.map(row => stripAnsi(row.text)).join('\n')
const transcript = (blocks: Block[]) => ({ ...createTranscript(), blocks })

describe('rebuilt transcript typography, tables, diffs & animations', () => {
  it('places 1 blank row only at semantic boundaries and aligns user/assistant/tool rails', () => {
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
    expect(stripAnsi(rows[0]!.text).trimEnd()).toBe('❯ hello')
    expect(text(rows)).toContain(`${glyphs.bullet} first\n  continued`)
  })

  it('uses the 5-column `  ⎿  ` connector and smart 4-line preview rule', () => {
    const fourLines = { ...result, output: 'l1\nl2\nl3\nl4', data: undefined }
    const r4 = renderTranscript(transcript([{ id: 't4', kind: 'tool', call: tool, result: fourLines, status: 'completed' }]), { width: 80 })
    expect(stripAnsi(r4[1]!.text)).toBe('  ⎿  l1')
    expect(stripAnsi(r4[2]!.text)).toBe('     l2')
    expect(stripAnsi(r4[4]!.text)).toBe('     l4')
    expect(r4).toHaveLength(5) // Header + all 4 lines without wasting row 4 on "... +1 line"

    const sixLines = { ...result, output: 'l1\nl2\nl3\nl4\nl5\nl6', data: undefined }
    const r6 = renderTranscript(transcript([{ id: 't6', kind: 'tool', call: tool, result: sixLines, status: 'completed' }]), { width: 80 })
    expect(r6).toHaveLength(4) // Header + 2 lines + omission hint
    expect(stripAnsi(r6[3]!.text)).toContain('4')
    expect(stripAnsi(r6[3]!.text)).toMatch(/ctrl\+o/i)
  })

  it('renders box-drawing tables on wide viewports and clean vertical records on narrow viewports', () => {
    const md = '| 文件 | 状态 | 说明 |\n|---|---|---|\n| src/ui/terminalApp.ts | 完成 | 宽屏方框与窄屏卡片自适应 |\n'
    const wide = stripAnsi(renderMarkdown(md, { width: 90 }))
    expect(wide).toContain('┌')
    expect(wide).toContain('│ 文件')
    expect(wide).toContain('├')
    expect(wide).toContain('└')

    const narrow = stripAnsi(renderMarkdown(md, { width: 32 }))
    expect(narrow).not.toContain('┌')
    expect(narrow).toContain('文件:')
    expect(narrow).toContain('状态: 完成')
  })

  it('renders code blocks with `▎` gutter rail and preserves source indent across wraps', () => {
    const source = '```ts\n  const x = "0123456789abcdefghijklmnopqrstuvwxyz";\n```'
    const rows = renderTranscript(transcript([{ id: 'code', kind: 'assistant', text: source, continuation: false }]), { width: 28 })
    const codeRows = rows.filter(row => stripAnsi(row.text).includes('▎') && !stripAnsi(row.text).endsWith('ts'))
    expect(codeRows.length).toBeGreaterThan(1)
    expect(codeRows.every(row => stripAnsi(row.text).includes('▎   '))).toBe(true)
  })

  it('highlights inline word-level diff changes and seamless user prompt surfaces in truecolor', () => {
    const previousLevel = chalk.level
    const previousTermProgram = process.env.TERM_PROGRAM
    chalk.level = 3
    process.env.TERM_PROGRAM = 'Ghostty'
    try {
      const editCall: ToolCall = { id: 'e1', name: 'edit_file', arguments: { path: 'a.ts' } }
      const editRes: ToolResult = {
        toolCallId: 'e1',
        name: 'edit_file',
        output: 'Updated',
        isError: false,
        changeSummary: {
          path: 'a.ts',
          operation: 'edit',
          addedLines: 1,
          removedLines: 1,
          before: 'const enabled = false;\n',
          after: 'const enabled = true;\n',
        },
      }
      const rows = renderTranscript(transcript([
        { id: 'u1', kind: 'user', text: 'flip flag' },
        { id: 'tool:e1', kind: 'tool', call: editCall, result: editRes, status: 'completed' },
      ]), { width: 70 })
      // User prompt row carries 24-bit surface background.
      expect(rows[0]!.text).toContain('\x1b[48;2;')
      // Diff rows carry both row background and word-highlight background.
      const diffJoined = rows.slice(2).map(r => r.text).join('\n')
      expect(diffJoined).toContain('false')
      expect(diffJoined).toContain('true')
      expect(diffJoined).toContain('\x1b[48;2;')
    } finally {
      chalk.level = previousLevel
      if (previousTermProgram === undefined) delete process.env.TERM_PROGRAM
      else process.env.TERM_PROGRAM = previousTermProgram
    }
  })

  it('drives 12-frame ping-pong starburst and directional glimmer sweep', () => {
    const frames = spinnerFrames({ TERM: 'xterm-256color' })
    expect(frames).toHaveLength(12)
    expect(frames[0]).toBe('·')
    expect(frames[11]).toBe('·')

    const previousLevel = chalk.level
    const previousTermProgram = process.env.TERM_PROGRAM
    chalk.level = 3
    process.env.TERM_PROGRAM = 'Ghostty'
    try {
      const frameA = shimmerLabel('Thinking…', 'thinking', 0)
      const frameB = shimmerLabel('Thinking…', 'thinking', 440)
      expect(stripAnsi(frameA)).toBe('Thinking…')
      expect(frameA).not.toBe(frameB)
    } finally {
      chalk.level = previousLevel
      if (previousTermProgram === undefined) delete process.env.TERM_PROGRAM
      else process.env.TERM_PROGRAM = previousTermProgram
    }
  })

  it('retains WeakMap cache across 650+ blocks during animation ticks', () => {
    const surface = createTranscriptPresentation()
    const blocks: Block[] = Array.from({ length: 650 }, (_, index) => ({
      id: `history-${index}`,
      kind: 'assistant',
      text: `History **${index}**.`,
      continuation: false,
    }))
    blocks.push({ id: 'tool:a', kind: 'tool', call: tool, status: 'running' })
    const state = transcript(blocks)
    const lex = vi.spyOn(Lexer.prototype, 'lex')
    try {
      surface.render(state, { width: 80, spinnerFrame: 0 })
      const count = lex.mock.calls.length
      surface.render(state, { width: 80, spinnerFrame: 15 })
      expect(lex.mock.calls.length).toBe(count)
    } finally {
      lex.mockRestore()
    }
  })

  it('rolls up consecutive read-only exploration tools into one collapsible summary block', () => {
    const readA: ToolCall = { id: 'r1', name: 'read_file', arguments: { path: 'src/alpha.ts' } }
    const readB: ToolCall = { id: 'r2', name: 'read_file', arguments: { path: 'src/beta.ts' } }
    const searchC: ToolCall = { id: 's1', name: 'search_content', arguments: { pattern: 'renderTable' } }
    const blocks: Block[] = [
      { id: 'tool:r1', kind: 'tool', call: readA, result: { toolCallId: 'r1', name: 'read_file', output: 'a\nb\n', isError: false }, status: 'completed' },
      { id: 'tool:r2', kind: 'tool', call: readB, result: { toolCallId: 'r2', name: 'read_file', output: 'c\n', isError: false }, status: 'completed' },
      { id: 'tool:s1', kind: 'tool', call: searchC, result: { toolCallId: 's1', name: 'search_content', output: 'm1\nm2\n', isError: false }, status: 'completed' },
    ]
    const collapsed = renderTranscript(transcript(blocks), { width: 84 })
    expect(collapsed).toHaveLength(2)
    expect(stripAnsi(collapsed[0]!.text)).toContain('已探索 · 读取 2 个文件，搜索 1 处')
    expect(stripAnsi(collapsed[1]!.text)).toContain('alpha.ts · beta.ts · "renderTable"')
    expect(collapsed[1]!.toggleable).toBe(true)

    const expanded = renderTranscript(transcript(blocks), { width: 84, expanded: new Set(['tool:r1']) })
    expect(expanded).toHaveLength(4)
    expect(expanded.map(r => stripAnsi(r.text)).join('\n')).toContain('读取 src/alpha.ts · 读取了 2 行')
    expect(expanded.map(r => stripAnsi(r.text)).join('\n')).toContain('搜索 "renderTable" · 找到了 2 处匹配')
  })

  it('applies lexical syntax coloring in code blocks and OSC 8 file links on supported terminals', () => {
    const previousLevel = chalk.level
    const previousTermProgram = process.env.TERM_PROGRAM
    const previousHyperlink = process.env.FORCE_HYPERLINK
    chalk.level = 3
    process.env.TERM_PROGRAM = 'Ghostty'
    process.env.FORCE_HYPERLINK = '1'
    try {
      const codeMd = renderMarkdown('```ts\n// comment\nexport const count: number = 42;\n```', { width: 80 })
      expect(stripAnsi(codeMd)).toContain('export const count: number = 42;')
      // Distinct syntax foreground SGR sequences applied to comment, keyword, type, and number
      expect(codeMd).toContain('\x1b[38;2;')
      expect(codeMd).toContain('\x1b[3m')

      const readCall: ToolCall = { id: 'f1', name: 'read_file', arguments: { path: 'src/index.ts' } }
      const readRes: ToolResult = { toolCallId: 'f1', name: 'read_file', output: 'line1\n', isError: false }
      const rows = renderTranscript(
        transcript([{ id: 'tool:f1', kind: 'tool', call: readCall, result: readRes, status: 'completed' }]),
        { width: 80, workspacePath: '/workspace/demo' },
      )
      expect(rows[0]!.text).toContain('\x1b]8;;file:///workspace/demo/src/index.ts\x07')
      expect(stripAnsi(rows[0]!.text)).toBe('⏺ 读取 src/index.ts')
    } finally {
      chalk.level = previousLevel
      if (previousTermProgram === undefined) delete process.env.TERM_PROGRAM
      else process.env.TERM_PROGRAM = previousTermProgram
      if (previousHyperlink === undefined) delete process.env.FORCE_HYPERLINK
      else process.env.FORCE_HYPERLINK = previousHyperlink
    }
  })
})
