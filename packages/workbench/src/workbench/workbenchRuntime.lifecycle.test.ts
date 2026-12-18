import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { WorkbenchRuntime } from './workbenchRuntime'

function createWorkbench() {
  const workspacePath = mkdtempSync(join(tmpdir(), 'fluxagent-workbench-lifecycle-'))
  const runtime = new WorkbenchRuntime({
    workspacePath,
    config: {
      provider: 'custom', apiKey: 'test', baseUrl: 'http://example.test', model: 'test-model',
      contextWindow: 100_000, maxTokens: 4096, gitEnabled: false,
    },
  })
  return { runtime, coreRuntime: runtime.runtime, workspacePath }
}

describe('WorkbenchRuntime shutdown', () => {
  it('disposes a failed new conversation without publishing a half-initialized runtime', async () => {
    const { runtime, workspacePath } = createWorkbench()
    type Slot = { id: string; runtime: WorkbenchRuntime['runtime'] }
    const internals = runtime as unknown as {
      platformInitialized: boolean
      conversationRuntimes: Map<string, Slot>
      initializeConversationRuntime(slot: Slot): Promise<void>
    }
    const originalId = runtime.getSnapshot().conversation.id
    const failure = new Error('New conversation plugin initialization failed')
    let dispose!: ReturnType<typeof vi.spyOn>
    internals.platformInitialized = true
    vi.spyOn(internals, 'initializeConversationRuntime').mockImplementation(async slot => {
      dispose = vi.spyOn(slot.runtime, 'destroy')
      throw failure
    })
    try {
      await expect(runtime.newConversation()).rejects.toBe(failure)
      expect(dispose).toHaveBeenCalledOnce()
      expect([...internals.conversationRuntimes.keys()]).toEqual([originalId])
      expect(runtime.getSnapshot().conversation.id).toBe(originalId)
    } finally {
      await runtime.destroy()
      vi.restoreAllMocks()
      rmSync(workspacePath, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
  })

  it('joins new conversation initialization during shutdown and prevents late activation', async () => {
    const { runtime, workspacePath } = createWorkbench()
    type Slot = { id: string; runtime: WorkbenchRuntime['runtime'] }
    const internals = runtime as unknown as {
      platformInitialized: boolean
      conversationRuntimes: Map<string, Slot>
      initializeConversationRuntime(slot: Slot): Promise<void>
    }
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    let dispose!: ReturnType<typeof vi.spyOn>
    internals.platformInitialized = true
    const initialize = vi.spyOn(internals, 'initializeConversationRuntime').mockImplementation(async slot => {
      dispose = vi.spyOn(slot.runtime, 'destroy')
      await gate
    })
    const creation = runtime.newConversation().catch(error => error)
    let shutdown: Promise<void> | undefined
    try {
      await vi.waitFor(() => expect(initialize).toHaveBeenCalledOnce())
      shutdown = runtime.destroy()
      let completed = false
      void shutdown.then(() => { completed = true })
      await new Promise(resolve => setTimeout(resolve, 10))
      expect(completed).toBe(false)
      release()
      expect(await creation).toMatchObject({ name: 'WorkbenchUnavailableError' })
      await shutdown
      expect(dispose).toHaveBeenCalledOnce()
      expect(internals.conversationRuntimes.size).toBe(0)
    } finally {
      release()
      await creation
      await (shutdown ?? runtime.destroy())
      vi.restoreAllMocks()
      rmSync(workspacePath, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
  })

  it('keeps the last conversation available if its replacement fails to initialize during deletion', async () => {
    const { runtime, workspacePath } = createWorkbench()
    const originalId = runtime.getSnapshot().conversation.id
    const internals = runtime as unknown as {
      platformInitialized: boolean
      initializeConversationRuntime(slot: unknown): Promise<void>
    }
    internals.platformInitialized = true
    vi.spyOn(internals, 'initializeConversationRuntime').mockRejectedValue(new Error('Replacement initialization failed'))
    const disposeOriginal = vi.spyOn(runtime.runtime, 'destroy')
    try {
      await expect(runtime.deleteConversation(originalId)).rejects.toThrow('Replacement initialization failed')
      expect(runtime.getSnapshot().conversation.id).toBe(originalId)
      expect(runtime.getSnapshot().conversationRuntimes.map(slot => slot.conversationId)).toEqual([originalId])
      expect(disposeOriginal).not.toHaveBeenCalled()
    } finally {
      await runtime.destroy()
      vi.restoreAllMocks()
      rmSync(workspacePath, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
  })

  it('shares shutdown completion and cancels active work before waiting for plugins', async () => {
    const { runtime, workspacePath } = createWorkbench()
    const engine = runtime.runtime.engine
    vi.spyOn(engine, 'initializeGit').mockImplementation(() => new Promise(() => undefined))
    const run = engine.run('pending work').catch(error => error)
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const stopPlugins = vi.spyOn(runtime.plugins, 'destroy').mockReturnValue(gate)
    const first = runtime.destroy()
    const second = runtime.destroy()
    let completed = false
    void second.then(() => { completed = true })

    try {
      expect(first).toBe(second)
      await vi.waitFor(() => expect(stopPlugins).toHaveBeenCalled())
      expect(completed).toBe(false)
      await expect(run).resolves.toMatchObject({ aborted: true })
      await expect(runtime.newConversation()).rejects.toThrow('destroyed')
    } finally {
      release()
      await Promise.all([first, second])
      try {
        rmSync(workspacePath, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
      } catch (error) {
        if (process.platform !== 'win32') throw error
      }
    }
    expect(stopPlugins).toHaveBeenCalledOnce()
  })

  it('joins conversation teardown already in progress', async () => {
    const { runtime, workspacePath } = createWorkbench()
    type Slot = { runtime: WorkbenchRuntime['runtime'] }
    const internals = runtime as unknown as {
      conversationRuntimes: Map<string, Slot>
      destroyConversationRuntime(slot: Slot): Promise<void>
    }
    const slot = [...internals.conversationRuntimes.values()][0]!
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const detach = vi.spyOn(runtime.plugins, 'detachMcpClient').mockReturnValue(gate)
    const first = internals.destroyConversationRuntime(slot)
    const second = internals.destroyConversationRuntime(slot)
    const shutdown = runtime.destroy()
    let completed = false
    void shutdown.then(() => { completed = true })

    try {
      expect(first).toBe(second)
      await vi.waitFor(() => expect(detach).toHaveBeenCalled())
      expect(completed).toBe(false)
      expect(internals.conversationRuntimes.size).toBe(1)
    } finally {
      release()
      await Promise.all([first, second, shutdown])
      rmSync(workspacePath, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
    expect(detach).toHaveBeenCalledOnce()
    expect(internals.conversationRuntimes.size).toBe(0)
  })

  it('preserves multiple resource failures while still flushing the catalog and sharing one result', async () => {
    const { runtime, coreRuntime, workspacePath } = createWorkbench()
    const coreError = new AggregateError([new Error('MCP close failed'), new Error('process close failed')], 'Core shutdown failed')
    const pluginError = new Error('Plugin shutdown failed')
    const core = vi.spyOn(runtime.runtime, 'destroy').mockRejectedValue(coreError)
    const plugins = vi.spyOn(runtime.plugins, 'destroy').mockRejectedValue(pluginError)
    const internals = runtime as unknown as { conversationCatalog: { flush(): Promise<void> } }
    const flush = vi.spyOn(internals.conversationCatalog, 'flush')
    try {
      const first = runtime.destroy()
      expect(runtime.destroy()).toBe(first)
      const result = await first.catch(error => error)
      expect(result).toBeInstanceOf(AggregateError)
      expect(result.report).toEqual(expect.arrayContaining([
        expect.objectContaining({ resource: 'plugins.destroy', status: 'failed', error: pluginError }),
        expect.objectContaining({ resource: 'catalog.flush', status: 'completed' }),
      ]))
      const conversation = result.report.find((step: { resource: string }) => step.resource.startsWith('conversation:'))
      expect(conversation.error.errors).toContain(coreError)
      expect(core).toHaveBeenCalledOnce()
      expect(plugins).toHaveBeenCalledOnce()
      expect(flush).toHaveBeenCalledOnce()
    } finally {
      vi.restoreAllMocks()
      await Promise.allSettled([coreRuntime.destroy(), runtime.plugins.destroy()])
      rmSync(workspacePath, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
  })

  it('continues every cleanup stage after a synchronous unsubscribe failure', async () => {
    const { runtime, coreRuntime, workspacePath } = createWorkbench()
    const internals = runtime as unknown as { conversationRuntimes: Map<string, {
      unsubscribeSession(): void
      unsubscribeEngine(): void
      conversations: { destroy(): void }
    }> }
    const slot = [...internals.conversationRuntimes.values()][0]!
    const failure = new Error('Unsubscribe failed')
    vi.spyOn(slot, 'unsubscribeSession').mockImplementation(() => { throw failure })
    const unsubscribeEngine = vi.spyOn(slot, 'unsubscribeEngine')
    const conversations = vi.spyOn(slot.conversations, 'destroy')
    const core = vi.spyOn(runtime.runtime, 'destroy')
    try {
      const result = await runtime.destroy().catch(error => error)
      expect(result).toBeInstanceOf(AggregateError)
      expect(result.errors[0].errors).toContain(failure)
      expect(unsubscribeEngine).toHaveBeenCalledOnce()
      expect(conversations).toHaveBeenCalledOnce()
      expect(core).toHaveBeenCalledOnce()
    } finally {
      vi.restoreAllMocks()
      await Promise.allSettled([coreRuntime.destroy(), runtime.plugins.destroy()])
      rmSync(workspacePath, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
  })

  it('reports plugin timeout distinctly and continues catalog cleanup', async () => {
    const { runtime, coreRuntime, workspacePath } = createWorkbench()
    vi.useFakeTimers()
    vi.spyOn(runtime.plugins, 'destroy').mockReturnValue(new Promise(() => undefined))
    const internals = runtime as unknown as { conversationCatalog: { flush(): Promise<void> } }
    const flush = vi.spyOn(internals.conversationCatalog, 'flush')
    try {
      const result = runtime.destroy().catch(error => error)
      await vi.advanceTimersByTimeAsync(5_001)
      const error = await result
      expect(error).toBeInstanceOf(AggregateError)
      expect(error.report).toEqual(expect.arrayContaining([
        expect.objectContaining({ resource: 'plugins.destroy', status: 'timed_out' }),
        expect.objectContaining({ resource: 'catalog.flush', status: 'completed' }),
      ]))
      expect(flush).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
      vi.restoreAllMocks()
      await Promise.allSettled([coreRuntime.destroy(), runtime.plugins.destroy()])
      rmSync(workspacePath, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
  })

  it('does not let a failed catalog snapshot prevent any resource shutdown', async () => {
    const { runtime, coreRuntime, workspacePath } = createWorkbench()
    const internals = runtime as unknown as { syncConversationCatalogFromRuntimes(): void }
    const failure = new Error('Catalog snapshot failed')
    vi.spyOn(internals, 'syncConversationCatalogFromRuntimes').mockImplementation(() => { throw failure })
    const core = vi.spyOn(runtime.runtime, 'destroy')
    const plugins = vi.spyOn(runtime.plugins, 'destroy')
    try {
      const result = await runtime.destroy().catch(error => error)
      expect(result).toBeInstanceOf(AggregateError)
      expect(result.errors).toContain(failure)
      expect(core).toHaveBeenCalledOnce()
      expect(plugins).toHaveBeenCalledOnce()
    } finally {
      vi.restoreAllMocks()
      await Promise.allSettled([coreRuntime.destroy(), runtime.plugins.destroy()])
      rmSync(workspacePath, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
  })

  it('bounds an unfinished conversation load and still closes the admitted runtime', async () => {
    const { runtime, coreRuntime, workspacePath } = createWorkbench()
    vi.useFakeTimers()
    const internals = runtime as unknown as { conversationRuntimeLoads: Map<string, Promise<unknown>> }
    internals.conversationRuntimeLoads.set('pending-load', new Promise(() => undefined))
    const core = vi.spyOn(coreRuntime, 'destroy')
    const plugins = vi.spyOn(runtime.plugins, 'destroy')
    try {
      const result = runtime.destroy().catch(error => error)
      await vi.advanceTimersByTimeAsync(5_001)
      const error = await result
      expect(error.report).toEqual(expect.arrayContaining([
        expect.objectContaining({ resource: 'conversation-load:pending-load', status: 'timed_out' }),
        expect.objectContaining({ resource: 'catalog.flush', status: 'completed' }),
      ]))
      expect(core).toHaveBeenCalledOnce()
      expect(plugins).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
      vi.restoreAllMocks()
      await Promise.allSettled([coreRuntime.destroy(), runtime.plugins.destroy()])
      rmSync(workspacePath, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
  })

  it('preserves the timed-out core stage in the nested report and keeps cleaning global resources', async () => {
    const { runtime, coreRuntime, workspacePath } = createWorkbench()
    vi.useFakeTimers()
    vi.spyOn(coreRuntime, 'destroy').mockReturnValue(new Promise(() => undefined))
    const plugins = vi.spyOn(runtime.plugins, 'destroy')
    try {
      const shutdown = runtime.destroy()
      const result = shutdown.catch(error => error)
      await vi.advanceTimersByTimeAsync(5_001)
      const error = await result
      const conversation = error.report.find((step: { resource: string }) => step.resource.startsWith('conversation:'))
      expect(conversation.error.report).toEqual(expect.arrayContaining([
        expect.objectContaining({ resource: 'runtime.destroy', status: 'timed_out' }),
      ]))
      expect(runtime.destroy()).toBe(shutdown)
      expect(plugins).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
      vi.restoreAllMocks()
      await Promise.allSettled([coreRuntime.destroy(), runtime.plugins.destroy()])
      rmSync(workspacePath, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
  })
})
