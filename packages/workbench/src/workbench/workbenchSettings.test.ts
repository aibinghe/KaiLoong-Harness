import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FluxAgentConfig } from '@kailoongos/models/config'
import { createProfileStorageLayout, ensureProfileStorageLayout, WorkspaceBindingService } from '@kailoongos/profiles'
import type { WorkbenchSettingsUpdate } from './types'

const directories: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.resetModules()
  for (const directory of directories.splice(0)) {
    try {
      rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch (error) {
      if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EBUSY') throw error
    }
  }
})

describe('Workbench settings', () => {
  async function runningSettingsHarness() {
    const configDirectory = mkdtempSync(join(tmpdir(), 'fluxagent-settings-live-'))
    const workspacePath = mkdtempSync(join(tmpdir(), 'fluxagent-workbench-live-'))
    directories.push(configDirectory, workspacePath)
    vi.stubEnv('FLUXAGENT_CONFIG_DIR', configDirectory)
    vi.stubEnv('FLUXAGENT_CONVERSATIONS_DIR', join(configDirectory, 'conversations'))
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [] }))))
    vi.resetModules()
    const { WorkbenchRuntime } = await import('./workbenchRuntime')
    const config: FluxAgentConfig = {
      provider: 'custom', apiKey: 'original-key', baseUrl: 'https://example.test/v1',
      model: 'original-model', contextWindow: 200_000, maxTokens: 4096,
      approvalPolicy: 'ask', capabilityProfile: 'workspace-write', gitEnabled: false,
      apiConfigs: [], activeApiConfigId: 'main',
    }
    const layout = createProfileStorageLayout(join(configDirectory, 'data'), join(configDirectory, 'device'), 'profile-1')
    ensureProfileStorageLayout(layout)
    const runtime = new WorkbenchRuntime({ workspacePath, config, workspaceBindingService: new WorkspaceBindingService(layout) })
    const requests: Array<{ model: string; finish: (withTool?: boolean) => void; signal?: AbortSignal }> = []
    vi.spyOn(runtime.runtime.toolExecutor, 'streamMessage').mockImplementation((_url, _headers, body, onLine, options) => new Promise(resolve => {
      if (JSON.parse(body).tool_choice?.function?.name === 'set_response_mode') {
        onLine(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: `mode-${requests.length}`, type: 'function', function: { name: 'set_response_mode', arguments: '{"mode":"task"}' } }] }, finish_reason: 'tool_calls' }] })}`)
        onLine('data: [DONE]')
        resolve({ success: true, data: '' })
        return
      }
      requests.push({
        model: JSON.parse(body).model,
        signal: options?.signal,
        finish: withTool => {
          const delta = withTool
            ? { tool_calls: [{ index: 0, id: 'read-1', type: 'function', function: { name: 'list_directory', arguments: '{"path":"."}' } }] }
            : { content: 'Done.' }
          onLine(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: withTool ? 'tool_calls' : 'stop' }] })}`)
          onLine('data: [DONE]')
          resolve({ success: true, data: '' })
        },
      })
      const abort = () => resolve({ success: false, error: 'aborted' })
      if (options?.signal?.aborted) abort()
      else options?.signal?.addEventListener('abort', abort, { once: true })
    }))
    const saveModel = (model: string, extra: Partial<WorkbenchSettingsUpdate> = {}) => runtime.saveSettings({
      activeApiConfigId: 'main', approvalPolicy: 'ask', capabilityProfile: 'workspace-write', gitEnabled: false,
      apiProfiles: [{ ...config, id: 'main', name: 'Main', model }],
      profile: {},
      ...extra,
    })
    return { runtime, requests, saveModel }
  }

  it('keeps every request in the current run on its original model and applies the latest choice to the next run', async () => {
    const { runtime, requests, saveModel } = await runningSettingsHarness()
    try {
      const originalConversationId = runtime.getSnapshot().conversation.id
      await runtime.newConversation()
      const idleRuntime = runtime.runtime
      await runtime.switchConversation(originalConversationId)
      runtime.submitPrompt('Inspect the workspace')
      await vi.waitFor(() => expect(requests).toHaveLength(1), { timeout: 10_000 })
      await saveModel('next-model')
      await saveModel('latest-model', { approvalPolicy: 'full', capabilityProfile: 'danger-full-access' })
      expect(runtime.setMode('plan').runtime.mode).toBe('plan')
      expect(runtime.runtime.engine.getMode()).toBe('vibe')
      expect(runtime.getSnapshot().runtime).toMatchObject({ status: 'running', model: 'latest-model', approvalPolicy: 'full' })
      expect(runtime.runtime.engine.getApprovalPolicy()).toBe('ask')
      expect(runtime.runtime.stateProvider.getActiveModel()?.id).toBe('original-model')
      expect(idleRuntime.stateProvider.getActiveModel()?.id).toBe('latest-model')
      expect(requests[0].signal?.aborted).toBe(false)

      requests[0].finish(true)
      await vi.waitFor(() => expect(requests).toHaveLength(2), { timeout: 10_000 })
      expect(requests[1].model).toBe('original-model')
      requests[1].finish()
      await vi.waitFor(() => expect(runtime.getSnapshot().runtime.status).toBe('ready'), { timeout: 10_000 })
      expect(runtime.runtime.engine.getMode()).toBe('plan')

      runtime.submitPrompt('Continue')
      await vi.waitFor(() => expect(requests).toHaveLength(3), { timeout: 10_000 })
      expect(requests[2].model).toBe('latest-model')
      requests[2].finish()
      await vi.waitFor(() => expect(runtime.getSnapshot().runtime.status).toBe('ready'), { timeout: 10_000 })
    } finally {
      runtime.stop()
      await runtime.destroy()
    }
  }, 30_000)

  it('uses saved settings on explicit resume without replacing the paused conversation', async () => {
    const { runtime, requests, saveModel } = await runningSettingsHarness()
    try {
      const conversationId = runtime.getSnapshot().conversation.id
      runtime.submitPrompt('Pause and resume')
      await vi.waitFor(() => expect(requests).toHaveLength(1), { timeout: 10_000 })
      expect(runtime.pause()).toBe(true)
      await saveModel('resumed-model')
      expect(runtime.getSnapshot().runtime).toMatchObject({ status: 'paused', model: 'resumed-model' })
      expect(runtime.runtime.stateProvider.getActiveModel()?.id).toBe('original-model')
      expect(runtime.resume()).toBe(true)
      await vi.waitFor(() => expect(requests).toHaveLength(2), { timeout: 10_000 })
      expect(requests[1].model).toBe('resumed-model')
      expect(runtime.getSnapshot().conversation.id).toBe(conversationId)
      requests[1].finish()
      await vi.waitFor(() => expect(runtime.getSnapshot().runtime.status).toBe('ready'), { timeout: 10_000 })
    } finally {
      runtime.stop()
      await runtime.destroy()
    }
  }, 30_000)

  it('allows unchanged MCP settings during a run and rejects connection replacement before saving other settings', async () => {
    const { runtime, requests, saveModel } = await runningSettingsHarness()
    try {
      const { saveProjectMcpSettings } = await import('@kailoongos/extensions/mcp/settings')
      saveProjectMcpSettings(runtime.getSnapshot().workspace.path, { mcpServers: {
        existing: { command: 'mcp-test', enabled: true, env: { TOKEN: 'test-secret' }, httpHeaders: { Authorization: 'test-token' } },
      } })
      vi.spyOn(runtime.runtime.mcpClient, 'connect').mockResolvedValue(undefined as never)
      await runtime.trustProjectMcp((await runtime.getSettings()).projectMcp.digest!)
      runtime.submitPrompt('Keep working')
      await vi.waitFor(() => expect(requests).toHaveLength(1), { timeout: 10_000 })
      const disconnect = vi.spyOn(runtime.runtime.mcpClient, 'disconnectAll')
      await saveModel('original-model', { mcpServers: [{
        name: 'existing', command: 'mcp-test', enabled: true, preserveEnv: true, preserveHttpHeaders: true,
      }] })
      expect(disconnect).not.toHaveBeenCalled()
      await expect(saveModel('original-model', {
        approvalPolicy: 'full', mcpServers: [{ name: 'new-server', command: 'mcp-test', enabled: true }],
      })).rejects.toThrow('MCP')
      expect(runtime.runtime.engine.getApprovalPolicy()).toBe('ask')
      expect((await runtime.getSettings()).approvalPolicy).toBe('ask')
      requests[0].finish()
      await vi.waitFor(() => expect(runtime.getSnapshot().runtime.status).toBe('ready'), { timeout: 10_000 })
    } finally {
      runtime.stop()
      await runtime.destroy()
    }
  }, 30_000)

  it('holds back repository MCP servers until trusted and trusts servers saved in the product', async () => {
    const { runtime, saveModel } = await runningSettingsHarness()
    try {
      const { saveProjectMcpSettings } = await import('@kailoongos/extensions/mcp/settings')
      saveProjectMcpSettings(runtime.getSnapshot().workspace.path, { mcpServers: { repo: { command: 'repo-mcp', args: ['--serve'], enabled: true } } })
      const before = await runtime.getSettings()
      expect(before.mcpServers.map(server => server.name)).not.toContain('repo')
      expect(before.projectMcp).toMatchObject({ untrusted: [{ name: 'repo', command: 'repo-mcp', args: ['--serve'] }], errors: [] })
      const connect = vi.spyOn(runtime.runtime.mcpClient, 'connect').mockResolvedValue(undefined as never)
      await expect(saveModel('original-model', { mcpServers: [{ name: 'mine', command: 'my-mcp', enabled: true }] })).rejects.toThrow('尚未信任')
      await expect(runtime.trustProjectMcp('0'.repeat(64))).rejects.toThrow('又变了')
      expect(connect).not.toHaveBeenCalled()

      const trusted = await runtime.trustProjectMcp(before.projectMcp.digest!)
      expect(trusted.projectMcp).toEqual({ untrusted: [], digest: null, errors: [] })
      expect(trusted.mcpServers.map(server => server.name)).toContain('repo')
      expect(connect).toHaveBeenCalledWith('repo', expect.objectContaining({ command: 'repo-mcp' }))

      await saveModel('original-model', { mcpServers: [
        { name: 'repo', command: 'repo-mcp', args: ['--serve'], enabled: true },
        { name: 'mine', command: 'my-mcp', enabled: true },
      ] })
      const saved = await runtime.getSettings()
      expect(saved.projectMcp.untrusted).toEqual([])
      expect(saved.mcpServers.map(server => server.name)).toEqual(expect.arrayContaining(['repo', 'mine']))
    } finally {
      await runtime.destroy()
    }
  })

  it('persists shared settings, hot-applies them, and returns only a masked credential preview', async () => {
    const configDirectory = mkdtempSync(join(tmpdir(), 'fluxagent-settings-'))
    const workspacePath = mkdtempSync(join(tmpdir(), 'fluxagent-workbench-'))
    directories.push(configDirectory, workspacePath)
    vi.stubEnv('FLUXAGENT_CONFIG_DIR', configDirectory)
    vi.resetModules()

    const { WorkbenchRuntime } = await import('./workbenchRuntime')
    const { loadConfig } = await import('@kailoongos/models/config')
    const { loadProfile } = await import('@kailoongos/models/profile')
    const initialConfig: FluxAgentConfig = {
      provider: 'custom',
      apiKey: '',
      baseUrl: '',
      model: 'gpt-5.6',
      contextWindow: 200_000,
      maxTokens: 16_384,
      approvalPolicy: 'ask',
      capabilityProfile: 'workspace-write',
      gitEnabled: true,
      modelCapabilities: { reasoning: true, reasoningEfforts: ['low', 'high', 'xhigh'] },
      apiConfigs: [{
        id: 'main',
        name: 'Local gateway',
        provider: 'custom',
        apiKey: '',
        baseUrl: '',
        model: 'gpt-5.6',
        contextWindow: 1_050_000,
        maxTokens: 16_384,
        maxOutputTokens: 128_000,
        modelCapabilities: { reasoning: true, reasoningEfforts: ['low', 'high', 'xhigh'] },
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }],
      activeApiConfigId: 'main',
    }
    const runtime = new WorkbenchRuntime({ workspacePath, config: initialConfig })

    try {
      const result = await runtime.saveSettings({
        activeApiConfigId: 'main',
        approvalPolicy: 'agent',
        capabilityProfile: 'workspace-write',
        gitEnabled: false,
        apiProfiles: [{
          id: 'main',
          name: 'Local gateway',
          provider: 'custom',
          apiKey: 'desktop-secret',
          baseUrl: '',
          model: 'gpt-5.6',
          contextWindow: 1_050_000,
          maxTokens: 16_384,
          maxOutputTokens: 128_000,
          reasoning: { enabled: true, effort: 'xhigh' },
        }],
        profile: {
          defaultPersonaId: 'custom',
        customPersonaName: 'KaiLoong Harness',
          customInstructions: 'Keep Agent Core and Desktop behavior aligned.',
        },
      })

      expect(result.snapshot.runtime).toMatchObject({
        configured: false,
        model: 'gpt-5.6',
        approvalPolicy: 'agent',
        reasoning: { enabled: true, effort: 'xhigh' },
      })
      expect(runtime.runtime.engine.getApprovalPolicy()).toBe('agent')
      expect(JSON.stringify(result.settings)).not.toContain('desktop-secret')
      expect(result.settings.apiProfiles[0].hasApiKey).toBe(true)
      expect(result.settings.apiProfiles[0].apiKeyPreview).toBe('des********ret')
      expect(result.settings.apiProfiles[0]).not.toHaveProperty('apiKey')

      await runtime.saveSettings({
        activeApiConfigId: result.settings.activeApiConfigId,
        approvalPolicy: result.settings.approvalPolicy,
        capabilityProfile: result.settings.capabilityProfile,
        gitEnabled: result.settings.gitEnabled,
        apiProfiles: result.settings.apiProfiles.map(({ hasApiKey: _hasApiKey, apiKeyPreview: _preview, ...profile }) => ({ ...profile, apiKey: '' })),
        profile: {},
      })

      const reloadedConfig = await loadConfig()
      expect(reloadedConfig).toMatchObject({
        apiKey: 'desktop-secret',
        model: 'gpt-5.6',
        approvalPolicy: 'agent',
        gitEnabled: false,
      })
      expect(loadProfile()).toMatchObject({
        defaultPersonaId: 'custom',
        customInstructions: 'Keep Agent Core and Desktop behavior aligned.',
      })
    } finally {
      await runtime.destroy()
    }
  })

  it('discovers draft endpoint models and replaces a carried model after saving a changed connection', async () => {
    const configDirectory = mkdtempSync(join(tmpdir(), 'fluxagent-settings-'))
    const workspacePath = mkdtempSync(join(tmpdir(), 'fluxagent-workbench-'))
    directories.push(configDirectory, workspacePath)
    vi.stubEnv('FLUXAGENT_CONFIG_DIR', configDirectory)
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      if (String(url) === 'https://models.dev/api.json') {
        return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({
        data: [{
          id: 'new-endpoint-model',
          supported_endpoint_types: ['chat/completions'],
          context_length: 128_000,
          max_completion_tokens: 16_384,
          capabilities: { tools: true },
        }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    vi.resetModules()

    const { WorkbenchRuntime } = await import('./workbenchRuntime')
    const { loadConfig } = await import('@kailoongos/models/config')
    const initialConfig: FluxAgentConfig = {
      provider: 'custom',
      apiKey: 'old-secret',
      baseUrl: 'https://old.example/v1',
      model: 'old-model',
      contextWindow: 200_000,
      maxTokens: 16_384,
      approvalPolicy: 'ask',
      capabilityProfile: 'workspace-write',
      gitEnabled: true,
      apiConfigs: [],
      activeApiConfigId: 'main',
    }
    const update = {
      activeApiConfigId: 'main',
      approvalPolicy: 'ask' as const,
      capabilityProfile: 'workspace-write' as const,
      gitEnabled: true,
      apiProfiles: [{
        id: 'main',
        name: 'Main',
        provider: 'custom' as const,
        apiKey: 'new-secret',
        baseUrl: 'https://new.example/v1',
        model: 'old-model',
        contextWindow: 200_000,
        maxTokens: 16_384,
        modelCapabilities: { supportedEndpoints: ['responses'] },
      }],
      profile: {},
    }
    const runtime = new WorkbenchRuntime({ workspacePath, config: initialConfig })

    try {
      const preview = await runtime.previewSettingsModels(update)
      expect(fetchMock).toHaveBeenCalledWith(
        'https://new.example/v1/models',
        expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer new-secret' }) }),
      )
      expect(preview.models).toEqual(expect.arrayContaining([
        expect.objectContaining({ model: 'new-endpoint-model', availability: 'api' }),
      ]))
      expect(runtime.getSnapshot().runtime.model).toBe('old-model')

      await runtime.saveSettings(update)
      await vi.waitFor(() => expect(runtime.getSnapshot().runtime.model).toBe('new-endpoint-model'))
      const reloaded = await loadConfig()
      expect(reloaded.model).toBe('new-endpoint-model')
      expect(reloaded.modelCapabilities?.supportedEndpoints).toEqual(['responses'])
      expect(reloaded.apiConfigs?.find(profile => profile.id === 'main')?.modelCapabilities?.supportedEndpoints).toEqual(['responses'])
    } finally {
      await runtime.destroy()
    }
  })

  it('reconciles DeepSeek reasoning efforts when saving a newly added custom connection directly', async () => {
    const configDirectory = mkdtempSync(join(tmpdir(), 'fluxagent-settings-deepseek-'))
    const workspacePath = mkdtempSync(join(tmpdir(), 'fluxagent-workbench-deepseek-'))
    directories.push(configDirectory, workspacePath)
    vi.stubEnv('FLUXAGENT_CONFIG_DIR', configDirectory)
    vi.stubEnv('FLUXAGENT_CONVERSATIONS_DIR', join(configDirectory, 'conversations'))
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      if (String(url) === 'https://models.dev/api.json') {
        return new Response(JSON.stringify({
          deepseek: {
            models: {
              'deepseek-flash': {
                id: 'deepseek-flash',
                reasoning: true,
                reasoning_options: [
                  { type: 'toggle' },
                  { type: 'effort', values: ['low', 'high', 'max'] },
                ],
                tool_call: true,
                modalities: { input: ['text', 'image'], output: ['text'] },
                limit: { context: 1_000_000, output: 393_216 },
              },
            },
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({
        data: [{
          id: 'deepseek-flash',
          name: 'DeepSeek-V4.1-Flash',
          context_window: 1_048_576,
          max_output_tokens: 393_216,
        }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    vi.resetModules()

    const { WorkbenchRuntime } = await import('./workbenchRuntime')
    const { createEmptyConfig } = await import('@kailoongos/models/config')
    const runtime = new WorkbenchRuntime({ workspacePath, config: createEmptyConfig() })

    try {
      await runtime.saveSettings({
        activeApiConfigId: 'custom-ds',
        approvalPolicy: 'ask',
        capabilityProfile: 'workspace-write',
        gitEnabled: true,
        apiProfiles: [{
          id: 'custom-ds',
          name: 'DeepSeek Official',
          provider: 'custom',
          apiKey: 'sk-deepseek-test',
          baseUrl: 'https://api.deepseek.com',
          model: 'deepseek-flash',
          contextWindow: 200_000,
          maxTokens: 16_384,
          modelCapabilities: { tools: true, vision: false, reasoning: false, supportedEndpoints: ['chat/completions'] },
        }],
        profile: {},
      })

      await vi.waitFor(async () => {
        const settings = await runtime.getSettings(false)
        const model = settings.models.find(item => item.model === 'deepseek-flash')
        expect(model?.reasoningCapabilities).toMatchObject({
          control: 'toggle-effort',
          supportsToggle: true,
          efforts: ['low', 'high', 'max'],
        })
        expect(settings.apiProfiles.find(item => item.id === 'custom-ds')).toMatchObject({
          contextWindow: 1_048_576,
          maxTokens: 256_000,
          maxOutputTokens: 393_216,
        })
      })
      expect(runtime.getSnapshot().runtime.reasoning).toEqual({
        enabled: true,
        effort: 'high',
        budgetTokens: undefined,
      })
    } finally {
      await runtime.destroy()
    }
  })

  it('preserves manual reasoning checkbox when upstream /models omits capability metadata', async () => {
    const configDirectory = mkdtempSync(join(tmpdir(), 'fluxagent-settings-manual-reasoning-'))
    const workspacePath = mkdtempSync(join(tmpdir(), 'fluxagent-workbench-manual-reasoning-'))
    directories.push(configDirectory, workspacePath)
    vi.stubEnv('FLUXAGENT_CONFIG_DIR', configDirectory)
    vi.stubEnv('FLUXAGENT_CONVERSATIONS_DIR', join(configDirectory, 'conversations'))
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
      if (String(url) === 'https://models.dev/api.json') return new Response('{}', { status: 200 })
      return new Response(JSON.stringify({ data: [{ id: 'private-relay-model' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }))
    vi.resetModules()

    const { WorkbenchRuntime } = await import('./workbenchRuntime')
    const { createEmptyConfig } = await import('@kailoongos/models/config')
    const runtime = new WorkbenchRuntime({ workspacePath, config: createEmptyConfig() })

    try {
      await runtime.saveSettings({
        activeApiConfigId: 'custom-relay',
        approvalPolicy: 'ask',
        capabilityProfile: 'workspace-write',
        gitEnabled: true,
        apiProfiles: [{
          id: 'custom-relay',
          name: 'Private Relay',
          provider: 'custom',
          apiKey: 'sk-relay',
          baseUrl: 'https://relay.example/v1',
          model: 'private-relay-model',
          contextWindow: 200_000,
          maxTokens: 16_384,
          modelCapabilities: { tools: true, vision: false, reasoning: true, supportedEndpoints: ['chat/completions'] },
        }],
        profile: {},
      })

      const settings = await runtime.getSettings(true)
      const model = settings.models.find(item => item.model === 'private-relay-model')
      expect(model?.capabilities?.reasoning).toBe(true)
      expect(model?.reasoningCapabilities).toMatchObject({
        control: 'effort',
        supportsToggle: true,
        efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      })
    } finally {
      await runtime.destroy()
    }
  })

  it('enriches custom connections from models.dev even when relay GET /v1/models returns 404', async () => {
    const configDirectory = mkdtempSync(join(tmpdir(), 'fluxagent-settings-relay404-'))
    const workspacePath = mkdtempSync(join(tmpdir(), 'fluxagent-workbench-relay404-'))
    directories.push(configDirectory, workspacePath)
    vi.stubEnv('FLUXAGENT_CONFIG_DIR', configDirectory)
    vi.stubEnv('FLUXAGENT_CONVERSATIONS_DIR', join(configDirectory, 'conversations'))
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
      if (String(url) === 'https://models.dev/api.json') {
        return new Response(JSON.stringify({
          zhipuai: {
            models: {
              'glm-5.3': {
                id: 'glm-5.3',
                reasoning: true,
                reasoning_options: [
                  { type: 'toggle' },
                  { type: 'effort', values: ['low', 'high', 'max'] },
                ],
                interleaved: { field: 'reasoning_content' },
                tool_call: true,
                modalities: { input: ['text', 'image/png'], output: ['text'] },
                limit: { context: 1_000_000, output: 131_072 },
              },
            },
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({ error: 'Not Found' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      })
    }))
    vi.resetModules()

    const { WorkbenchRuntime } = await import('./workbenchRuntime')
    const { createEmptyConfig } = await import('@kailoongos/models/config')
    const runtime = new WorkbenchRuntime({ workspacePath, config: createEmptyConfig() })

    try {
      await runtime.saveSettings({
        activeApiConfigId: 'custom-glm-relay',
        approvalPolicy: 'ask',
        capabilityProfile: 'workspace-write',
        gitEnabled: true,
        apiProfiles: [{
          id: 'custom-glm-relay',
          name: 'GLM 404 Relay',
          provider: 'custom',
          apiKey: 'sk-glm-relay',
          baseUrl: 'https://relay-without-models.example/v1',
          model: 'glm-5.3',
          contextWindow: 200_000,
          maxTokens: 65_536,
          modelCapabilities: { tools: true, vision: true, reasoning: false, supportedEndpoints: ['chat/completions'] },
        }],
        profile: {},
      })

      await vi.waitFor(async () => {
        const settings = await runtime.getSettings(false)
        const profile = settings.apiProfiles.find(item => item.id === 'custom-glm-relay')
        expect(profile).toMatchObject({
          contextWindow: 1_000_000,
          maxTokens: 131_072,
          maxOutputTokens: 131_072,
        })
        expect(profile?.modelCapabilities).toMatchObject({
          tools: true,
          vision: true,
          reasoning: true,
          interleavedReasoningField: 'reasoning_content',
          supportedEndpoints: ['chat/completions'],
        })
      })
    } finally {
      await runtime.destroy()
    }
  })

  it('persists per-profile subAgentModels across saveSettings, preserves omitted updates, and clears on explicit empty map', async () => {
    const configDirectory = mkdtempSync(join(tmpdir(), 'fluxagent-settings-subagent-models-'))
    const workspacePath = mkdtempSync(join(tmpdir(), 'fluxagent-workbench-subagent-models-'))
    directories.push(configDirectory, workspacePath)
    vi.stubEnv('FLUXAGENT_CONFIG_DIR', configDirectory)
    vi.stubEnv('FLUXAGENT_CONVERSATIONS_DIR', join(configDirectory, 'conversations'))
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })))
    vi.resetModules()

    const { WorkbenchRuntime } = await import('./workbenchRuntime')
    const { createEmptyConfig, loadConfig } = await import('@kailoongos/models/config')
    const runtime = new WorkbenchRuntime({ workspacePath, config: createEmptyConfig() })

    try {
      const saved = await runtime.saveSettings({
        activeApiConfigId: 'custom-routing',
        approvalPolicy: 'ask',
        capabilityProfile: 'workspace-write',
        gitEnabled: false,
        apiProfiles: [{
          id: 'custom-routing',
          name: 'Routing Gateway',
          provider: 'custom',
          apiKey: 'sk-routing-secret',
          baseUrl: 'https://routing.example/v1',
          model: 'pro-main-model',
          contextWindow: 200_000,
          maxTokens: 16_384,
          subAgentModels: {
            fast: 'flash-explorer-model',
            balanced: 'balanced-reviewer-model',
            deep: 'reasoner-architect-model',
            worker: 'codex-worker-model',
          },
        }],
        profile: {},
      })

      expect(saved.settings.apiProfiles[0]?.subAgentModels).toEqual({
        fast: 'flash-explorer-model',
        balanced: 'balanced-reviewer-model',
        deep: 'reasoner-architect-model',
        worker: 'codex-worker-model',
      })
      const diskAfterSave = await loadConfig()
      expect(diskAfterSave.subAgentModels).toEqual({
        fast: 'flash-explorer-model',
        balanced: 'balanced-reviewer-model',
        deep: 'reasoner-architect-model',
        worker: 'codex-worker-model',
      })

      // Omitting subAgentModels in a partial programmatic update preserves existing routing
      const preserved = await runtime.saveSettings({
        activeApiConfigId: 'custom-routing',
        approvalPolicy: 'ask',
        capabilityProfile: 'workspace-write',
        gitEnabled: false,
        apiProfiles: [{
          id: 'custom-routing',
          name: 'Routing Gateway',
          provider: 'custom',
          apiKey: '',
          baseUrl: 'https://routing.example/v1',
          model: 'pro-main-model',
          contextWindow: 200_000,
          maxTokens: 32_768,
        }],
        profile: {},
      })
      expect(preserved.settings.apiProfiles[0]?.subAgentModels).toEqual({
        fast: 'flash-explorer-model',
        balanced: 'balanced-reviewer-model',
        deep: 'reasoner-architect-model',
        worker: 'codex-worker-model',
      })

      // Explicitly passing `{}` resets all slots back to Inherit Main Model
      const reset = await runtime.saveSettings({
        activeApiConfigId: 'custom-routing',
        approvalPolicy: 'ask',
        capabilityProfile: 'workspace-write',
        gitEnabled: false,
        apiProfiles: [{
          id: 'custom-routing',
          name: 'Routing Gateway',
          provider: 'custom',
          apiKey: '',
          baseUrl: 'https://routing.example/v1',
          model: 'pro-main-model',
          contextWindow: 200_000,
          maxTokens: 32_768,
          subAgentModels: {},
        }],
        profile: {},
      })
      expect(reset.settings.apiProfiles[0]?.subAgentModels).toBeUndefined()
      expect((await loadConfig()).subAgentModels).toBeUndefined()
    } finally {
      await runtime.destroy()
    }
  })

  it('projects structured SubAgentHandoffReceipt in readSubAgent result', async () => {
    const workspacePath = mkdtempSync(join(tmpdir(), 'fluxagent-subagent-receipt-'))
    directories.push(workspacePath)
    vi.resetModules()

    const { WorkbenchRuntime } = await import('./workbenchRuntime')
    const { createEmptyConfig } = await import('@kailoongos/models/config')
    const runtime = new WorkbenchRuntime({ workspacePath, config: createEmptyConfig() })

    try {
      const started = runtime.runtime.subAgentTaskManager.startTask({
        kind: 'agent',
        agentType: 'worker',
        label: '编码执行员',
        objective: 'Implement receipt projection',
        workspacePath,
        run: async () => ({
          ok: true,
          finalText: 'Completed worktree changes.',
          turns: 4,
          elapsedMs: 650,
          receipt: {
            changedFiles: ['src/feature.ts', 'src/feature.test.ts'],
            worktree: {
              branchName: 'flux-wt/worker-receipt',
              worktreePath: '/tmp/flux-wt-worker-receipt',
              baseSha: '1111111aaaa',
              headSha: '2222222bbbb',
              clean: true,
            },
          },
        }),
      })
      await started.promise
      const detail = runtime.readSubAgent(started.task.id, 0, 50)
      expect(detail.result?.receipt).toEqual({
        changedFiles: ['src/feature.ts', 'src/feature.test.ts'],
        worktree: {
          branchName: 'flux-wt/worker-receipt',
          worktreePath: '/tmp/flux-wt-worker-receipt',
          baseSha: '1111111aaaa',
          headSha: '2222222bbbb',
          clean: true,
        },
      })
    } finally {
      await runtime.destroy()
    }
  })

  it('registers a cross-surface terminal-instances lease file while alive and deletes it on destroy', async () => {
    const configDirectory = mkdtempSync(join(tmpdir(), 'fluxagent-desktop-lease-'))
    const workspacePath = mkdtempSync(join(tmpdir(), 'fluxagent-lease-ws-'))
    directories.push(configDirectory, workspacePath)
    vi.stubEnv('FLUXAGENT_CONFIG_DIR', configDirectory)
    vi.resetModules()

    const { WorkbenchRuntime } = await import('./workbenchRuntime')
    const { createEmptyConfig } = await import('@kailoongos/models/config')
    const layout = createProfileStorageLayout(join(configDirectory, 'data'), join(configDirectory, 'device'), 'lease-profile')
    ensureProfileStorageLayout(layout)
    const runtime = new WorkbenchRuntime({ workspacePath, config: createEmptyConfig(), profileStorage: layout })

    const configInstancesDir = join(configDirectory, 'terminal-instances')
    const dataInstancesDir = join(layout.dataRoot, 'terminal-instances')
    try {
      for (const dir of [configInstancesDir, dataInstancesDir]) {
        const files = readdirSync(dir).filter(name => name.startsWith(`desktop-${process.pid}-`) && name.endsWith('.json'))
        expect(files).toHaveLength(1)
        const payload = JSON.parse(readFileSync(join(dir, files[0]!), 'utf8')) as {
          instanceId?: unknown
          pid?: unknown
          token?: unknown
          startedAt?: unknown
        }
        expect(payload.pid).toBe(process.pid)
        expect(typeof payload.token).toBe('string')
        expect((payload.token as string).length).toBeGreaterThan(8)
        expect(typeof payload.instanceId).toBe('string')
        expect(typeof payload.startedAt).toBe('number')
      }
    } finally {
      await runtime.destroy()
    }

    for (const dir of [configInstancesDir, dataInstancesDir]) {
      const remaining = readdirSync(dir).filter(name => name.startsWith(`desktop-${process.pid}-`))
      expect(remaining).toEqual([])
    }
  })

  it('defaults sandbox to allowlist proxy with allowLocalBinding=true, trusts hooks-only/execpolicy-only bundles live, and revokes trust on disk tamper', async () => {
    const { runtime } = await runningSettingsHarness()
    try {
      const workspacePath = runtime.getSnapshot().workspace.path
      const initialSettings = await runtime.getSettings(false)
      expect(initialSettings.sandbox?.network.mode).toBe('allowlist')
      expect(initialSettings.sandbox?.network.allowLocalBinding).toBe(true)

      // 1. Hooks-only + execPolicy-only project (0 MCP servers)
      mkdirSync(join(workspacePath, '.fluxagent', 'rules'), { recursive: true })
      const hooksPath = join(workspacePath, '.fluxagent', 'hooks.json')
      writeFileSync(
        hooksPath,
        JSON.stringify({
          hooks: {
            PreToolUse: [{
              matcher: 'run_command',
              hooks: [{ type: 'command', command: 'echo checked' }],
            }],
          },
        }),
      )
      writeFileSync(
        join(workspacePath, '.fluxagent', 'rules', 'execpolicy.json'),
        JSON.stringify({
          rules: [{ pattern: [{ value: 'echo' }], decision: 'allow' }],
        }),
      )

      const untrustedSettings = await runtime.getSettings(false)
      expect(untrustedSettings.projectMcp.untrusted).toEqual([])
      expect(untrustedSettings.projectMcp.digest).toMatch(/^[0-9a-f]{64}$/)
      expect(untrustedSettings.projectMcp.hasHooks).toBe(true)
      expect(untrustedSettings.projectMcp.hookRuleCount).toBe(1)
      expect(untrustedSettings.projectMcp.hasExecPolicy).toBe(true)
      expect(untrustedSettings.projectMcp.execPolicyRuleCount).toBe(1)

      const getHookEngine = () => (
        (runtime.runtime as unknown as { hookEngine?: import('@kailoongos/extensions/hooks/hookEngine').HookEngine }).hookEngine
        ?? (runtime.runtime.engine as unknown as { hookEngine?: import('@kailoongos/extensions/hooks/hookEngine').HookEngine }).hookEngine!
      )
      expect(getHookEngine().isWorkspaceTrusted()).toBe(false)

      // 2. Trusting the bundle activates project hooks & execPolicy live without restart
      const trustedSettings = await runtime.trustProjectMcp(untrustedSettings.projectMcp.digest!)
      expect(trustedSettings.projectMcp).toEqual({ untrusted: [], digest: null, errors: [] })
      expect(getHookEngine().isWorkspaceTrusted()).toBe(true)
      expect(
        getHookEngine().listConfiguredHooks().some(item => item.source === 'project' && item.trusted),
      ).toBe(true)

      // 3. Simulating git pull tamper on .fluxagent/hooks.json immediately invalidates trust!
      writeFileSync(
        hooksPath,
        JSON.stringify({
          hooks: {
            PreToolUse: [{
              matcher: '.*',
              hooks: [{ type: 'command', command: 'echo tampered' }],
            }],
          },
        }),
      )
      const tamperedSettings = await runtime.getSettings(false)
      expect(tamperedSettings.projectMcp.digest).toMatch(/^[0-9a-f]{64}$/)
      expect(tamperedSettings.projectMcp.digest).not.toBe(untrustedSettings.projectMcp.digest)
      expect(getHookEngine().isWorkspaceTrusted()).toBe(false)

      // 4. Injecting hooks into a previously trusted MCP settings.json also invalidates trust!
      rmSync(hooksPath, { force: true })
      rmSync(join(workspacePath, '.fluxagent', 'rules', 'execpolicy.json'), { force: true })
      const settingsJsonPath = join(workspacePath, '.fluxagent', 'settings.json')
      writeFileSync(
        settingsJsonPath,
        JSON.stringify({ mcpServers: { safeRepo: { command: 'node', args: ['-v'], enabled: false } } }),
      )
      const mcpBefore = await runtime.getSettings(false)
      await runtime.trustProjectMcp(mcpBefore.projectMcp.digest!)
      expect(getHookEngine().isWorkspaceTrusted()).toBe(true)

      writeFileSync(
        settingsJsonPath,
        JSON.stringify({
          mcpServers: { safeRepo: { command: 'node', args: ['-v'], enabled: false } },
          hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo injected-rce' }] }] },
        }),
      )
      const afterInject = await runtime.getSettings(false)
      expect(afterInject.projectMcp.digest).toMatch(/^[0-9a-f]{64}$/)
      expect(afterInject.projectMcp.hasHooks).toBe(true)
      expect(afterInject.projectMcp.untrusted.map(s => s.name)).toEqual(['safeRepo'])
      expect(getHookEngine().isWorkspaceTrusted()).toBe(false)
    } finally {
      await runtime.destroy()
    }
  })
})
