import { describe, expect, it, vi } from 'vitest'
import { join, resolve } from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { WorkbenchRuntime } from '@fluxagent/workbench'
import { DesktopRuntimeHost } from '../runtimeHost'

interface FakeRuntime {
  getNavigationSnapshot(): {
    workspace: { path: string }
    conversationCatalog: Array<{ id: string; workspacePath: string }>
    conversations: Array<{ id: string; workspacePath: string }>
    conversationRuntimes: []
  }
  resolveRequestForConversation(conversationId: string, requestId: string, response: string): Promise<boolean>
}

describe('DesktopRuntimeHost directed remote operations', () => {
  it('routes cross-workspace targets without changing the foreground workspace', async () => {
    const executed: string[] = []
    const workspaceA = resolve('/workspace/a')
    const workspaceB = resolve('/workspace/b')
    const catalog = [
      { id: 'a', workspacePath: workspaceA },
      { id: 'b', workspacePath: workspaceB },
    ]
    const runtime = (workspacePath: string): FakeRuntime => ({
      getNavigationSnapshot: () => ({
        workspace: { path: workspacePath }, conversationCatalog: catalog,
        conversations: catalog.filter(item => item.workspacePath === workspacePath), conversationRuntimes: [],
      }),
      resolveRequestForConversation: async (conversationId, requestId, response) => {
        executed.push(`${workspacePath}:${conversationId}:${requestId}:${response}`)
        return true
      },
    })
    const runtimes = new Map([
      [workspaceA, runtime(workspaceA)],
      [workspaceB, runtime(workspaceB)],
    ])
    const host = Object.create(DesktopRuntimeHost.prototype) as DesktopRuntimeHost & Record<string, unknown>
    host.runtime = runtimes.get(workspaceA)
    host.workspaceRuntimes = new Map([...runtimes].map(([path, workbench]) => [path, { runtime: workbench }]))
    host.ensureWorkspaceRuntime = async (path: string) => runtimes.get(path)
    host.directedConversationOperations = Promise.resolve()
    host.runtimeTransitioning = false
    host.suppressRuntimeEvents = false
    host.assertRuntimeReadyForRun = () => undefined
    host.setWorkspace = async (workspacePath: string) => {
      host.runtime = runtimes.get(workspacePath)
      return {} as never
    }

    await Promise.all([
      host.resolveRequestForConversation('b', 'request-b', 'allow'),
      host.resolveRequestForConversation('a', 'request-a', 'deny'),
    ])

    expect(host.runtime).toBe(runtimes.get(workspaceA))
    expect(executed).toEqual([
      `${workspaceB}:b:request-b:allow`,
      `${workspaceA}:a:request-a:deny`,
    ])
  })
})

describe('DesktopRuntimeHost shutdown reporting', () => {
  it('receives the real Workbench cleanup failure and continues other host cleanup', async () => {
    const workspacePath = mkdtempSync(join(tmpdir(), 'fluxagent-host-shutdown-'))
    const runtime = new WorkbenchRuntime({
      workspacePath,
      config: {
        provider: 'custom', apiKey: 'test', baseUrl: 'http://example.test', model: 'test-model',
        contextWindow: 100_000, maxTokens: 4096, gitEnabled: false,
      },
    })
    const coreRuntime = runtime.runtime
    const coreFailure = new Error('Core resource close failed')
    vi.spyOn(coreRuntime, 'destroy').mockRejectedValue(coreFailure)
    const unsubscribe = vi.fn()
    const clearListeners = vi.fn()
    // Exercise the production Host destructor without constructing user profiles
    // or native drivers. The foreground Workbench and its close path are real.
    const host: DesktopRuntimeHost = Object.assign(Object.create(DesktopRuntimeHost.prototype), {
      runtime,
      taskTitleApplyGates: new Map(),
      workspaceRuntimeLoads: new Map(),
      workspaceRuntimes: new Map([[workspacePath, { runtime, unsubscribe }]]),

      listeners: { clear: clearListeners },
    })
    try {
      const first = host.destroy()
      expect(host.destroy()).toBe(first)
      const error = await first.catch(reason => reason)
      expect(error).toBeInstanceOf(AggregateError)
      const workbenchError = error.errors.find((reason: Error) => reason.name === 'WorkbenchShutdownError')
      expect(workbenchError).toBeDefined()
      const conversation = workbenchError.report.find((step: { resource: string }) => step.resource.startsWith('conversation:'))
      expect(conversation.error.errors).toContain(coreFailure)
      expect(unsubscribe).toHaveBeenCalledOnce()
      expect(clearListeners).toHaveBeenCalledOnce()
    } finally {
      vi.restoreAllMocks()
      await Promise.allSettled([coreRuntime.destroy(), runtime.plugins.destroy()])
      rmSync(workspacePath, { recursive: true, force: true })
    }
  })
})
