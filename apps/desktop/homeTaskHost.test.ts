import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { WorkbenchRuntime, type FluxAgentConfig } from '@fluxagent/workbench'
import { createProfileStorageLayout, ensureProfileStorageLayout } from '@fluxos/profiles/profileStorageLayout'
vi.mock('electron', () => ({ nativeImage: {} }))
import { DesktopRuntimeHost } from './runtimeHost'

it('generates from actual project context, coalesces requests, caches results and refreshes explicitly', async () => {
  const root = mkdtempSync(join(tmpdir(), 'home-task-host-'))
  const workspacePath = join(root, 'workspace'); mkdirSync(workspacePath)
  writeFileSync(join(workspacePath, 'README.md'), 'This project is a task workbench.')
  const layout = createProfileStorageLayout(join(root, 'data'), join(root, 'device'), 'home-test')
  ensureProfileStorageLayout(layout)
  const config = { provider: 'custom', apiKey: 'test', baseUrl: 'https://example.invalid/v1', model: 'fixture', maxTokens: 4000,
    contextWindow: 100000, approvalPolicy: 'ask', capabilityProfile: 'workspace-write', gitEnabled: false, apiConfigs: [],
    modelCapabilities: { supportedEndpoints: ['chat/completions'] } } as FluxAgentConfig
  const runtime = new WorkbenchRuntime({ workspacePath, config, profileStorage: layout })
  const host = Reflect.construct(DesktopRuntimeHost, [workspacePath, { profileStorage: layout }]) as DesktopRuntimeHost
  Object.assign(host, { runtime, runtimeConfig: config })
  const request = vi.fn(async (_url: unknown, options?: RequestInit) => {
    const body = JSON.parse(options?.body as string)
    expect(body.messages[1].content).toContain('This project is a task workbench.')
    const templates = ['检查工作台交互', '检查任务状态', '整理项目说明'].map(title => ({ title, description: '从当前项目资料生成', icon: 'code', prompt: '检查当前项目并验证结果', sources: ['doc:README.md'] }))
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ templates }) } }] }))
  })
  vi.stubGlobal('fetch', request)
  try {
    await runtime.initializePlatform()
    const historyRead = vi.spyOn(runtime, 'readProjectTaskHistory')
    await expect(host.getHomeTaskTemplates(workspacePath)).rejects.toThrow('开启 FluxBot')
    expect(historyRead).not.toHaveBeenCalled()
    expect(request).not.toHaveBeenCalled()
    expect(host.getFluxBotPreference().enabled).toBe(false)
    expect(() => host.setFluxBotEnabled('/other-project', true)).toThrow()
    host.setFluxBotEnabled(workspacePath, true)
    const before = runtime.getSnapshot().conversation
    const [first, duplicate] = await Promise.all([host.getHomeTaskTemplates(workspacePath), host.getHomeTaskTemplates(workspacePath)])
    expect(first).toEqual(duplicate)
    expect(first.templates).toHaveLength(3)
    expect(request).toHaveBeenCalledTimes(1)
    expect(await host.getHomeTaskTemplates(workspacePath)).toEqual(first)
    expect(request).toHaveBeenCalledTimes(1)
    await host.getHomeTaskTemplates(workspacePath, true)
    expect(request).toHaveBeenCalledTimes(2)
    expect(runtime.getSnapshot().conversation).toEqual(before)
    let capturedSignal: AbortSignal | undefined
    request.mockImplementationOnce(async (_url, options) => {
      capturedSignal = options?.signal as AbortSignal
      return new Promise<Response>((_resolve, reject) => capturedSignal!.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')), { once: true }))
    })
    const pending = host.getHomeTaskTemplates(workspacePath, true)
    const rejected = expect(pending).rejects.toThrow('Cancelled')
    await vi.waitFor(() => expect(capturedSignal).toBeDefined())
    host.setFluxBotEnabled(workspacePath, false)
    expect(capturedSignal?.aborted).toBe(true)
    await rejected
    const reads = historyRead.mock.calls.length
    await expect(host.getHomeTaskTemplates(workspacePath)).rejects.toThrow('开启 FluxBot')
    expect(historyRead).toHaveBeenCalledTimes(reads)
    expect(host.getFluxBotPreference().enabled).toBe(false)
  } finally { vi.unstubAllGlobals(); await host.destroy(); rmSync(root, { recursive: true, force: true }) }
})
