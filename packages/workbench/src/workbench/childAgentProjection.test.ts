import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { WorkbenchRuntime } from './workbenchRuntime'

it('keeps snapshots readable when a child records model-request lifecycle evidence', async () => {
  const workspacePath = mkdtempSync(join(tmpdir(), 'tf-child-projection-'))
  const runtime = new WorkbenchRuntime({ workspacePath, config: {
    provider: 'custom', apiKey: '', baseUrl: '', model: '', contextWindow: 100000, maxTokens: 4096,
    approvalPolicy: 'ask', gitEnabled: false, apiConfigs: [],
  } })
  try {
    const started = runtime.runtime.subAgentTaskManager.startTask({
      kind: 'agent', agentType: 'worker', label: '执行者', objective: 'Observe model request', workspacePath,
      run: async ({ recordEvent }) => {
        recordEvent({ type: 'model_request', request: { id: 'request', status: 'completed' } })
        return { ok: true, finalText: 'done' }
      },
    })
    await started.promise
    expect(runtime.getSnapshot().activity.subagents[0]).toMatchObject({ id: started.task.id, status: 'completed' })
    expect(runtime.readSubAgent(started.task.id, 0, 100).timeline.length).toBeGreaterThan(0)
  } finally { await runtime.destroy(); rmSync(workspacePath, { recursive: true, force: true }) }
})
