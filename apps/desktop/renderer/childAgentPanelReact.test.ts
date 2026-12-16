import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { ChildAgentList, ChildAgentTranscript, createChildTranscriptUiState } from './childAgentPanelReact'
import { ChildAgentReceiptBanner } from './childAgentPanel'
import { SUBAGENT_ROUTING_SLOTS, applySubAgentSlotSelection, renderSubAgentSlotOptions } from './customApiConnections'
import { createSettingsUpdate } from './desktopSettingsUpdate'
import type { ChildConversationItem } from '@fluxagent/presentation'
import type { WorkbenchModelOption, WorkbenchSettingsSnapshot } from '@fluxagent/workbench'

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

  it('renders structured SubAgentHandoffReceipt worktree branch badges and escaped changed file lists', () => {
    expect(renderToStaticMarkup(createElement(ChildAgentReceiptBanner, {}))).toBe('')

    const receiptHtml = renderToStaticMarkup(createElement(ChildAgentReceiptBanner, {
      receipt: {
        changedFiles: ['src/auth/<guard>.ts', 'src/auth/guard.test.ts', 'a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts'],
        worktree: {
          branchName: 'flux-wt/worker-auth',
          worktreePath: '/tmp/wt/worker-auth',
          baseSha: '1111111aaaa',
          headSha: '9f8e7d6c5b4a',
          clean: true,
        },
      },
    }))
    expect(receiptHtml).toContain('data-worktree-branch="flux-wt/worker-auth"')
    expect(receiptHtml).toContain('9f8e7d6')
    expect(receiptHtml).toContain('data-worktree-clean="true"')
    expect(receiptHtml).toContain('data-changed-files-count="7"')
    expect(receiptHtml).toContain('src/auth/&lt;guard&gt;.ts')
    expect(receiptHtml).not.toContain('<guard>')
    expect(receiptHtml).toContain('child-receipt-more')

    const emptyReceiptHtml = renderToStaticMarkup(createElement(ChildAgentReceiptBanner, {
      receipt: {
        changedFiles: [],
      },
    }))
    expect(emptyReceiptHtml).toContain('data-changed-files-count="0"')
  })

  it('preserves unlisted custom subagent models in routing options and clones subAgentModels in createSettingsUpdate', () => {
    const discovered: WorkbenchModelOption[] = [
      {
        id: 'deepseek-chat',
        model: 'deepseek-chat',
        name: 'DeepSeek V3',
        description: '',
        provider: 'deepseek',
        baseUrl: 'https://api.deepseek.com',
        contextWindow: 128_000,
        maxTokens: 8_192,
        reasoningCapabilities: null,
      },
    ]
    const defaultOptions = renderSubAgentSlotOptions(discovered, undefined)
    expect(defaultOptions).toContain('<option value="" selected>')
    expect(defaultOptions).toContain('value="deepseek-chat"')

    const offlineCustomOptions = renderSubAgentSlotOptions(discovered, 'private-fast-<v2>')
    expect(offlineCustomOptions).toContain('<option value="private-fast-&lt;v2&gt;" selected>')
    expect(offlineCustomOptions).not.toContain('<v2>')

    const updatedSlots = applySubAgentSlotSelection({ fast: 'deepseek-chat', reviewer: 'keep-me' }, 'worker', 'codex-worker')
    expect(updatedSlots).toEqual({ fast: 'deepseek-chat', reviewer: 'keep-me', worker: 'codex-worker' })
    expect(applySubAgentSlotSelection(updatedSlots, 'fast', '')).toEqual({ reviewer: 'keep-me', worker: 'codex-worker' })

    const snapshot = {
      schemaVersion: 1,
      activeApiConfigId: 'p1',
      approvalPolicy: 'ask',
      capabilityProfile: 'workspace-write',
      gitEnabled: true,
      apiProfiles: [{
        id: 'p1',
        name: 'Profile 1',
        provider: 'custom',
        baseUrl: 'https://example.test/v1',
        model: 'main-model',
        contextWindow: 200_000,
        maxTokens: 16_384,
        hasApiKey: true,
        subAgentModels: { fast: 'fast-model', worker: 'worker-model' },
        createdAt: 1,
        updatedAt: 1,
      }],
      models: [],
      modelDiscovery: { source: 'cache', stale: false, fetchedAt: 1 },
      profile: {} as WorkbenchSettingsSnapshot['profile'],
      skills: [],
      mcpServers: [],
      projectMcp: { untrusted: [], digest: null, errors: [] },
      plugins: { plugins: [], warnings: [] },
    } satisfies WorkbenchSettingsSnapshot

    const settingsUpdate = createSettingsUpdate(snapshot)
    expect(settingsUpdate.apiProfiles[0]?.subAgentModels).toEqual({ fast: 'fast-model', worker: 'worker-model' })
    settingsUpdate.apiProfiles[0]!.subAgentModels!.fast = 'mutated'
    expect(snapshot.apiProfiles[0]?.subAgentModels?.fast).toBe('fast-model')

    expect(SUBAGENT_ROUTING_SLOTS.map(([slot]) => slot)).toEqual(['fast', 'balanced', 'deep', 'worker'])
    expect(applySubAgentSlotSelection({ fast: 'f' }, 'deep', 'deepseek-reasoner')).toEqual({
      fast: 'f',
      deep: 'deepseek-reasoner',
    })
  })

  it('shows real thinking duration when durationMs > 0 and omits fake 1s duration when unmeasured', () => {
    const unmeasuredItems: ChildConversationItem[] = [{
      id: 'm-unmeasured',
      kind: 'message',
      turn: {
        id: 't-1',
        role: 'assistant',
        content: '',
        timestamp: 1,
        metadata: { thinking: { content: 'Inspecting module boundaries', status: 'complete' } },
      },
    }]
    const unmeasuredHtml = renderToStaticMarkup(createElement(ChildAgentTranscript, {
      items: unmeasuredItems,
      resultText: '',
      summarize: () => '',
      ui: createChildTranscriptUiState(),
    }))
    expect(unmeasuredHtml).toContain('linear-disclosure-title')
    expect(unmeasuredHtml).not.toContain('linear-reasoning-duration')
    expect(unmeasuredHtml).not.toContain('1 sec')
    expect(unmeasuredHtml).not.toContain('1 秒')

    const measuredItems: ChildConversationItem[] = [{
      id: 'm-measured',
      kind: 'message',
      turn: {
        id: 't-2',
        role: 'assistant',
        content: '',
        timestamp: 2,
        metadata: { thinking: { content: 'Deep architecture analysis', status: 'complete', durationMs: 4_600 } },
      },
    }]
    const measuredHtml = renderToStaticMarkup(createElement(ChildAgentTranscript, {
      items: measuredItems,
      resultText: '',
      summarize: () => '',
      ui: createChildTranscriptUiState(),
    }))
    expect(measuredHtml).toContain('linear-reasoning-duration')
    expect(measuredHtml).toMatch(/5\s*(?:sec|秒)/)
  })

  it('renders interactive file pills in ChildAgentReceiptBanner when onOpenFile is provided', () => {
    const onOpenFile = vi.fn()
    const banner = ChildAgentReceiptBanner({
      receipt: {
        changedFiles: ['src/editor/target.ts', 'src/editor/helper.ts'],
      },
      onOpenFile,
    })
    expect(banner).not.toBeNull()
    const html = renderToStaticMarkup(banner!)
    expect(html).toContain('<button type="button" class="child-receipt-file is-interactive" data-file-path="src/editor/target.ts"')

    // Traverse React element tree to invoke the first file button's onClick handler
    const findButtons = (node: unknown, acc: ReactElement[] = []): ReactElement[] => {
      if (!node || typeof node !== 'object') return acc
      if (Array.isArray(node)) {
        for (const child of node) findButtons(child, acc)
        return acc
      }
      const el = node as ReactElement<{ children?: unknown; onClick?: () => void }>
      if (el.type === 'button') acc.push(el)
      if (el.props?.children) findButtons(el.props.children, acc)
      return acc
    }
    const buttons = findButtons(banner)
    expect(buttons).toHaveLength(2)
    ;(buttons[0]!.props as { onClick: () => void }).onClick()
    expect(onOpenFile).toHaveBeenCalledWith('src/editor/target.ts')
  })
})
