import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { WorkbenchRuntime, type FluxAgentConfig, type WorkbenchEvent } from '@fluxagent/workbench'
import { createProfileStorageLayout, ensureProfileStorageLayout } from '@kailoongos/profiles/profileStorageLayout'
vi.mock('electron', () => ({ nativeImage: {} }))
import { DesktopRuntimeHost } from './runtimeHost'
import type { AgentEventType } from '@kailoongos/agent-runtime/agentEngine'

function emitUserTurn(runtime: WorkbenchRuntime, prompt: string, inputId?: string) {
  const internal = runtime as unknown as { handleAgentEvent(event: AgentEventType): void }
  internal.handleAgentEvent({ type: 'turn:start', turn: {
    id: inputId || prompt, role: 'user', content: prompt, timestamp: Date.now(), metadata: { workRunId: inputId },
  } })
}


it('keeps independent runs, tools, drafts and events alive across workspace navigation', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'desktop-multitask-')))
  const a = join(root, 'a'), b = join(root, 'b')
  mkdirSync(a); mkdirSync(b)
  const layout = createProfileStorageLayout(join(root, 'data'), join(root, 'device'), 'multitask')
  ensureProfileStorageLayout(layout)
  const config = { provider: 'custom', apiKey: 'test', baseUrl: 'https://example.invalid/v1', model: 'test',
    contextWindow: 100000, maxTokens: 4000, gitEnabled: false, apiConfigs: [] } as FluxAgentConfig
  const host = Reflect.construct(DesktopRuntimeHost, [a, { profileStorage: layout,
    productModels: { configuration: async () => config, assertAvailable: () => undefined },
  }]) as DesktopRuntimeHost
  const events: WorkbenchEvent[] = []
  host.subscribe(event => events.push(event))
  // Initialize through the production registry, with no real provider requests.
  const internal = host as unknown as { replaceRuntime(path: string): Promise<void>; requireRuntime(): WorkbenchRuntime }
  const initialize = vi.spyOn(WorkbenchRuntime.prototype, 'initializePlatform').mockResolvedValue(undefined)
  const releases: Array<() => void> = []
  try {
    await internal.replaceRuntime(a)
    const runtimeA = internal.requireRuntime()
    const idA = host.getSnapshot().conversation.id
    const closeA = vi.spyOn(runtimeA, 'destroy')
    const runA = vi.spyOn(runtimeA.runtime.engine, 'run').mockImplementation(async (prompt, options) => {
      emitUserTurn(runtimeA, prompt, options?.userTurnId)
      await new Promise<void>(resolve => releases.push(resolve)); return []
    })
    // Disable title requests only; task execution and ownership are real.
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline title fixture'))
    expect(host.submitPrompt('first task').status).toBe('started')
    await vi.waitFor(() => expect(runA).toHaveBeenCalledOnce())
    host.recordDraft('draft for A')
    await host.setWorkspace(b)
    const runtimeB = internal.requireRuntime()
    const idB = host.getSnapshot().conversation.id
    expect(runtimeB).not.toBe(runtimeA)
    expect(closeA).not.toHaveBeenCalled()
    const runB = vi.spyOn(runtimeB.runtime.engine, 'run').mockImplementation(async (prompt, options) => {
      emitUserTurn(runtimeB, prompt, options?.userTurnId)
      await new Promise<void>(resolve => releases.push(resolve)); return []
    })
    expect(host.submitPrompt('second task').status).toBe('started')
    await vi.waitFor(() => expect(runB).toHaveBeenCalledOnce())
    expect(host.getSnapshot().conversationRuntimes.filter(item => item.status === 'running').map(item => item.conversationId).sort()).toEqual([idA, idB].sort())
    expect(host.transitionBlocker()).toContain('仍在运行') // Destructive profile operations still block.
    const previousWorkspaceSnapshot = vi.spyOn(runtimeB, 'getSnapshot')
    const selectedWorkspaceSnapshot = vi.spyOn(runtimeA, 'getSnapshot')
    const selected = await host.switchConversation(idA, { publishSnapshot: false })
    expect(selected.snapshot.conversation.id).toBe(idA)
    expect(selectedWorkspaceSnapshot).toHaveBeenCalledOnce()
    expect(previousWorkspaceSnapshot).not.toHaveBeenCalled()
    selectedWorkspaceSnapshot.mockRestore(); previousWorkspaceSnapshot.mockRestore()
    expect(internal.requireRuntime()).toBe(runtimeA)
    expect(host.getSnapshot().draft.text).toBe('draft for A')
    expect(initialize).toHaveBeenCalledTimes(2)
    // Building A's visible snapshot must not clone the entire background B transcript.
    const backgroundSnapshot = vi.spyOn(runtimeB, 'getSnapshot')
    const foregroundSnapshot = vi.spyOn(runtimeA, 'getSnapshot')
    const backgroundNavigation = vi.spyOn(runtimeB, 'getNavigationSnapshot')
    expect(host.getSnapshot().conversationRuntimes.map(item => item.conversationId)).toEqual(expect.arrayContaining([idA, idB]))
    expect(foregroundSnapshot).toHaveBeenCalledOnce()
    expect(backgroundSnapshot).not.toHaveBeenCalled()
    expect(backgroundNavigation).toHaveBeenCalledOnce()
    foregroundSnapshot.mockRestore(); backgroundSnapshot.mockRestore(); backgroundNavigation.mockRestore()
    // A background completion must publish a foreground A snapshot, never switch to B.
    events.length = 0
    releases[1]()
    await vi.waitFor(() => expect(host.getSnapshot().conversationRuntimes.find(item => item.conversationId === idB)?.status).toBe('ready'))
    expect(events.filter(event => event.type === 'snapshot').every(event => event.snapshot.conversation.id === idA)).toBe(true)
    expect(host.getSnapshot().runtime.status).toBe('running')
    // Per-workspace shared indexes must retain both sides' edits and artifacts.
    const project = host.addProject(a, 'Project A').projects.find(item => item.path === a)!
    host.renameProject(project.id, 'Renamed A')
    await host.setWorkspace(b)
    expect(host.getSnapshot().projects.projects.find(item => item.path === a)?.name).toBe('Renamed A')
    writeFileSync(join(a, 'a.txt'), 'A'); writeFileSync(join(b, 'b.txt'), 'B')
    await host.registerArtifact(join(a, 'a.txt'), 'agent', { conversationId: idA })
    runtimeB.registerArtifact(join(b, 'b.txt'), 'agent')
    expect(runtimeA.listArtifacts().artifacts).toHaveLength(1)
    expect(runtimeB.listArtifacts().artifacts).toHaveLength(1)
    // Background controls route to the owner, without moving the foreground.
    const stopA = vi.spyOn(runtimeA, 'stopConversation')
    host.stopConversation(idA)
    expect(stopA).toHaveBeenCalledWith(idA)
    expect(host.getSnapshot().conversation.id).toBe(idB)
    releases[0]()
    await vi.waitFor(() => expect(host.transitionBlocker()).toBeNull())
    const closeB = vi.spyOn(runtimeB, 'destroy')
    await host.destroy()
    expect(closeA).toHaveBeenCalledOnce(); expect(closeB).toHaveBeenCalledOnce()
  } finally {
    releases.forEach(release => release())
    await host.destroy(); vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true })
  }
})
