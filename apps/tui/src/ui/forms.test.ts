import type { ConversationMeta } from '@fluxos/conversations/conversations/types'
import type { ModelPreset } from '@fluxos/models/config'
import stripAnsi from 'strip-ansi'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TerminalHost } from '../host/terminalHost'
import { setLocale } from '../i18n'
import { displayWidth } from '../terminal/index.js'
import { emptyEditor } from './editorModel.js'
import { cleanModelName, cleanPreviewSnippet, describeFileEntry, formatByteSize, formatContextCell, formatShortDuration } from './format.js'
import { BashesForm, ModelForm, ResumeForm, RewindForm, SetupForm, validBaseUrl } from './forms.js'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

async function settle(): Promise<void> { for (let i = 0; i < 8; i++) await Promise.resolve() }

function setup(discovery = vi.fn().mockResolvedValue({ models: [] })) {
  const saveModelConnection = vi.fn()
  const callbacks = { onChange: vi.fn(), onClose: vi.fn() }
  const host = { discoverModels: discovery, saveModelConnection } as unknown as TerminalHost
  const form = new SetupForm(host, callbacks)
  const enter = (value: string) => { form.editor = emptyEditor(value); form.handle({ name: 'enter' }) }
  const connect = () => {
    form.handle({ name: 'text', text: '7' })
    enter('https://example.test/v1/')
    enter('private-key-123')
  }
  return { form, callbacks, saveModelConnection, enter, connect }
}

function conversation(index: number): ConversationMeta {
  return {
    id: `c${index}`,
    title: `Conversation ${index}`,
    workspacePath: '/workspace',
    createdAt: 100,
    updatedAt: Date.now() - index * 60_000,
    mode: 'vibe',
    model: 'model',
    provider: 'custom',
    turnCount: index + 1,
  }
}

function resume(items = Array.from({ length: 25 }, (_, index) => conversation(index))) {
  const callbacks = { onChange: vi.fn(), onClose: vi.fn() }
  const listConversations = vi.fn().mockImplementation(async () => [...items])
  const switchConversation = vi.fn().mockResolvedValue(undefined)
  const renameConversation = vi.fn().mockImplementation(async (id: string, title: string) => {
    const item = items.find(entry => entry.id === id)
    if (!item) return false
    item.title = title
    return true
  })
  const deleteConversation = vi.fn().mockImplementation(async (id: string) => {
    const index = items.findIndex(entry => entry.id === id)
    if (index < 0) return false
    items.splice(index, 1)
    return true
  })
  const host = {
    conversationId: 'current',
    listConversations,
    switchConversation,
    renameConversation,
    deleteConversation,
    status: () => ({ busy: false }),
  } as unknown as TerminalHost
  const form = new ResumeForm(host, callbacks)
  return { form, host, callbacks, listConversations, switchConversation, renameConversation, deleteConversation }
}

beforeEach(() => setLocale('en'))

describe('rebuilt interactive panes (Setup & Resume)', () => {
  it('validates endpoints, masks keys, and redacts secrets in error messages', async () => {
    expect(validBaseUrl('https://example.test/v1')).toBe(true)
    for (const value of ['file:///tmp/model', 'https://user:pass@example.test/v1', 'https://example.test?v=1']) {
      expect(validBaseUrl(value)).toBe(false)
    }
    const { form, saveModelConnection, enter, connect } = setup(vi.fn().mockRejectedValue(new Error('Denied private-key-123\x1b[2J')))
    connect()
    await settle()
    const rows = stripAnsi(form.rows(80, 8).join('\n'))
    expect(rows).toContain('Denied ••••')
    expect(rows).not.toContain('private-key-123')
    saveModelConnection.mockImplementation(() => { throw new Error('Failed private-key-123') })
    enter('manual-id')
    expect(stripAnsi(form.rows(80, 8).join('\n'))).toContain('Failed ••••')
  })

  it('keeps active provider visible in 1-row viewport and ignores pasted numbers', () => {
    const { form } = setup()
    form.handle({ name: 'text', text: '7', paste: true })
    expect(form.editor).toBe(null)
    for (let i = 0; i < 6; i++) form.handle({ name: 'down' })
    const rows = form.rows(36, 1)
    expect(rows).toHaveLength(1)
    expect(stripAnsi(rows[0]!)).toContain('❯ 7.')
    expect(displayWidth(rows[0]!)).toBeLessThanOrEqual(36)
  })

  it('discovers models and saves exact preset', async () => {
    const models = [{ id: 'one', model: 'provider-exact-id' }] as ModelPreset[]
    const discovery = vi.fn().mockResolvedValue({ models })
    const { form, callbacks, saveModelConnection, connect } = setup(discovery)
    connect()
    await settle()
    expect(stripAnsi(form.rows(80, 8).join('\n'))).toContain('provider-exact-id')
    form.handle({ name: 'enter' })
    expect(saveModelConnection).toHaveBeenCalledWith(
      { provider: 'custom', baseUrl: 'https://example.test/v1', apiKey: 'private-key-123', model: 'provider-exact-id' },
      models[0],
    )
    expect(callbacks.onClose).toHaveBeenCalledTimes(1)
  })

  it('searches, renames, and safely confirms deletion in history pane', async () => {
    const { form, deleteConversation, renameConversation, switchConversation } = resume()
    const opening = deferred<void>()
    switchConversation.mockReturnValue(opening.promise)
    await settle()

    form.handle({ name: 'down' })
    form.handle({ name: 'text', text: 'r' })
    form.editor = emptyEditor('  新标题👩‍💻  ')
    form.handle({ name: 'enter' })
    await settle()
    expect(renameConversation).toHaveBeenCalledWith('c1', '新标题👩‍💻')
    expect(stripAnsi(form.rows(80, 8).join('\n'))).toContain('❯ 新标题👩‍💻')

    // Paste 'y' never deletes
    form.handle({ name: 'text', text: 'd' })
    form.handle({ name: 'text', text: 'y', paste: true })
    await settle()
    expect(deleteConversation).not.toHaveBeenCalled()

    form.handle({ name: 'text', text: 'd' })
    form.handle({ name: 'text', text: 'y' })
    await settle()
    expect(deleteConversation).toHaveBeenCalledWith('c1')
  })

  it('renders aligned tabular columns, strips thinking/error noise, and caps width cleanly across pickers', async () => {
    expect(formatByteSize(512)).toBe('512 B')
    expect(formatByteSize(25_600)).toBe('25 KB')
    expect(formatByteSize(1_887_436)).toBe('1.8 MB')
    expect(cleanModelName('anthropic/claude-opus-5-5')).toBe('claude-opus-5-5')
    expect(cleanModelName('custom/deepseek-v4.1-flash')).toBe('deepseek-v4.1-flash')
    expect(formatContextCell(14_200, 200_000, false)).toBe('14k (7%)')
    expect(formatContextCell(341_000, 200_000, false)).toBe('341k')
    expect(formatContextCell(473, 200_000, true)).toBe('—')
    expect(formatContextCell(3_800, 128_000, true)).toBe('~3.8k')
    expect(formatShortDuration(3_250)).toBe('3.3s')
    expect(describeFileEntry('apps/tui/src/ui/forms.ts', 35_840)).toBe('apps/tui/src/ui/ · TS · 35 KB')
    expect(cleanPreviewSnippet('<think>内部推理冲突 Kiro</think>**安全评估**：已完成检查。')).toBe('安全评估：已完成检查。')
    expect(cleanPreviewSnippet('Request Error** All compatible model protocols failed: HTTP 403')).toBe('')

    const richItems = [
      {
        id: 'conv-rich-1',
        title: '你好',
        topicHint: '重构终端选择器排版',
        workspacePath: '/workspace',
        createdAt: Date.now() - 3_600_000,
        updatedAt: Date.now() - 120_000,
        mode: 'plan' as const,
        model: 'anthropic/claude-sonnet-4-5',
        provider: 'anthropic',
        turnCount: 18,
        sizeBytes: 49_152,
        contextTokens: 28_400,
        contextWindow: 200_000,
        toolCount: 6,
        gitBranch: 'feat/tui-wave4',
        lastPreview: '已完成对齐分栏表格与单行安静预览。',
      },
    ]
    const { form: resumeForm } = resume(richItems)
    await settle()
    const resumeRows = resumeForm.rows(210, 18)
    // Header, table divider, and tabular rows span the full 210-column viewport width edge-to-edge
    expect(displayWidth(resumeRows[0]!)).toBe(210)
    expect(displayWidth(resumeRows[3]!)).toBe(210)
    expect(displayWidth(resumeRows[4]!)).toBe(210)
    const resumeOut = stripAnsi(resumeRows.join('\n'))
    expect(resumeOut).toContain('Session')
    expect(resumeOut).toContain('Model')
    expect(resumeOut).toContain('Context')
    expect(resumeOut).toContain('你好 · 重构终端选择器排版')
    expect(resumeOut).toContain('claude-sonnet-4-5')
    expect(resumeOut).not.toContain('anthropic/claude-sonnet-4-5')
    expect(resumeOut).toContain('28k (14%)')
    expect(resumeOut).toContain('48 KB')
    expect(resumeOut).toContain('18 msgs')
    expect(resumeOut).toContain('⎇ feat/tui-wave4')
    expect(resumeOut).toContain('已完成对齐分栏表格与单行安静预览。')

    // Search filters by model name, topicHint, and preview snippet, not just title
    resumeForm.handle({ name: 'text', text: '/' })
    resumeForm.editor = emptyEditor('sonnet-4-5')
    resumeForm.handle({ name: 'enter' })
    expect(stripAnsi(resumeForm.rows(110, 14).join('\n'))).toContain('你好 · 重构终端选择器排版')

    // ModelForm displays context window, max output, reasoning & vision badges within clean measure
    const modelHost = {
      config: { model: 'claude-sonnet-4-5', provider: 'anthropic', contextWindow: 200_000 },
      status: () => ({ busy: false }),
      modelChoices: vi.fn().mockResolvedValue({
        models: [
          {
            id: 'm1',
            name: 'Claude Sonnet 4.5',
            model: 'claude-sonnet-4-5',
            provider: 'anthropic',
            baseUrl: 'https://api.anthropic.com/v1',
            contextWindow: 200_000,
            maxTokens: 64_000,
            maxOutputTokens: 64_000,
            description: 'High-throughput coding & agentic model',
            capabilities: { reasoning: true, vision: true, tools: true },
          },
        ],
        connections: [],
      }),
    } as unknown as TerminalHost
    const modelForm = new ModelForm(modelHost, { onChange: vi.fn(), onClose: vi.fn() })
    await settle()
    const modelOut = stripAnsi(modelForm.rows(100, 14).join('\n'))
    expect(modelOut).toContain('ctx 200k')
    expect(modelOut).toContain('out 64k')
    expect(modelOut).toContain('◐ reasoning')
    expect(modelOut).toContain('vision')
    expect(modelOut).toContain('High-throughput coding & agentic model')

    // RewindForm renders chronological timeline (#1 -> #2 -> (current)), diff stats, and two-step confirm
    const now = Date.now()
    const rewindHost = {
      turns: () => [
        { id: 'u1', role: 'user', content: '先读取配置', timestamp: now - 180_000 },
        { id: 'a1', role: 'assistant', content: '配置读取完毕。', timestamp: now - 170_000, toolCalls: [{ id: 'tc1', name: 'read_file', arguments: {} }] },
        { id: 'u2', role: 'user', content: '修改 forms.ts 并补齐测试', timestamp: now - 60_000 },
        {
          id: 'a2',
          role: 'assistant',
          content: '已完成 forms.ts 升级并通过单测。',
          timestamp: now - 40_000,
          toolCalls: [{ id: 'tc2', name: 'edit_file', arguments: { path: 'forms.ts' } }],
          toolResults: [{
            toolCallId: 'tc2',
            name: 'edit_file',
            output: 'File edited: forms.ts',
            isError: false,
            changeSummary: {
              path: 'forms.ts',
              operation: 'edit',
              diffStatus: 'complete',
              before: 'old\n',
              after: 'new1\nnew2\n',
              addedLines: 4,
              removedLines: 1,
            },
          }],
        },
      ],
    } as unknown as TerminalHost
    const rewindForm = new RewindForm(rewindHost, { onChange: vi.fn(), onClose: vi.fn() })
    const rewindOut = stripAnsi(rewindForm.rows(100, 18).join('\n'))
    expect(rewindOut).toMatch(/#1\s+先读取配置[\s\S]*❯\s+#2\s+修改 forms\.ts 并补齐测试[\s\S]*○\s+\(current\)/)
    expect(rewindOut).toContain('forms.ts +4 -1')
    expect(rewindOut).toContain('已完成 forms.ts 升级并通过单测。')
    rewindForm.handle({ name: 'enter' })
    const confirmOut = stripAnsi(rewindForm.rows(100, 18).join('\n'))
    expect(confirmOut).toContain('1. Restore code and conversation')
    expect(confirmOut).toContain('2. Restore conversation')
    expect(confirmOut).toContain('3. Restore code')
    expect(confirmOut).toContain('4. Never mind')
    rewindForm.handle({ name: 'escape' })
    expect(stripAnsi(rewindForm.rows(100, 18).join('\n'))).toContain('(current)')

    // BashesForm renders aligned tabular columns + single quiet bottom preview
    const bashHost = {
      backgroundTasks: () => [
        {
          id: 't1',
          kind: 'terminal',
          status: 'running',
          command: 'npm run watch',
          cwd: '/workspace/apps/tui',
          pid: 48210,
          startedAt: now - 15_000,
          updatedAt: now,
          outputBytes: 12_800,
          interactive: false,
          restartPolicy: 'never',
        },
      ],
      taskOutput: () => 'Compiling...\nWatching for file changes.',
    } as unknown as TerminalHost
    const bashesForm = new BashesForm(bashHost, { onChange: vi.fn(), onClose: vi.fn() })
    const bashesOut = stripAnsi(bashesForm.rows(100, 12).join('\n'))
    expect(bashesOut).toContain('PID 48210')
    expect(bashesOut).toContain('12.5 KB')
    expect(bashesOut).toContain('Watching for file changes.')
  })
})
