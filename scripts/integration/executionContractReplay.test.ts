import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createWorkExecutionFixture } from '@fluxos/contracts/testing/workExecutionFixture'
import { WorkExecutionTracker } from '@fluxos/agent-runtime/workExecutionTracker'
import { TaskManager } from '@fluxos/agent-runtime/taskManager'
import { ConversationRuntimeRepositoryV2 } from '@fluxos/conversations/conversations/conversationRuntimeRepositoryV2'
import { ConversationRepositoryV2 } from '@fluxos/conversations/conversations/conversationRepositoryV2'
import { conversationV2IdFactory } from '@fluxos/conversations/conversations/conversationV2Ids'
import { createTaskFlowProjection } from '@fluxos/presentation/taskFlowProjection'
import { applyConversationViewEvent, type ConversationViewState } from '@fluxos/presentation/conversationViewProjection'
import { presentWorkRun } from '@fluxos/presentation/workExecutionPresentation'
import { WorkSession } from '@fluxagent/workbench/work/workSession'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

describe('current execution producer to product replay', () => {
  it.each(['execution.updated', 'work:execution'] as const)('preserves the plan across %s persistence', source => {
    const root = mkdtempSync(join(tmpdir(), 'fluxagent-execution-contract-'))
    roots.push(root)
    const fixture = createWorkExecutionFixture()
    const expected = fixture.snapshot.runs[0]
    const manager = new TaskManager()
    const task = manager.createTask({ title: expected.steps[expected.rootStepIds[0]].title, description: 'Verify execution replay', priority: 'medium', metadata: { workRunId: expected.id } })
    manager.updateTask(task.id, { status: 'in_progress' })
    const tracker = new WorkExecutionTracker(expected.conversationId)
    tracker.startRun(expected.id, expected.objective, 200)
    tracker.setResponseMode('task')
    const snapshot = tracker.getSnapshot(manager)
    expect(snapshot.runs[0].steps[task.id]).toMatchObject({ title: 'Read workspace', status: 'running' })
    const session = new WorkSession(expected.conversationId)
    const started = session.startRun({ runId: expected.id, objective: expected.objective, at: 200 })
    const updates = session.appendAgent({ type: 'work:execution', snapshot }, 201)
    expect(updates).toHaveLength(1)
    expect(updates[0].type).toBe('execution.updated')

    const repository = () => new ConversationRuntimeRepositoryV2(root, 'fixture-profile', 'fixture-workspace', root)
    const runtime = repository()
    const context = { id: expected.conversationId, title: 'Execution contract', createdAt: 200, updatedAt: 203, mode: 'vibe' as const, provider: 'custom', model: 'fixture' }
    for (const event of started) runtime.appendCanonical(event, context)
    for (const event of updates) runtime.appendCanonical(source === 'execution.updated' ? event : {
      ...event, type: 'runtime.event', payload: { kind: 'work:execution', payload: { snapshot } },
    }, context)

    const ids = conversationV2IdFactory(context.id)
    const runId = ids.normalize('run', expected.id)
    const stepId = ids.normalize('step', task.id)
    const plan = new ConversationRepositoryV2(root).projection(context.id).items.find(item => item.kind === 'plan')
    expect(plan).toMatchObject({ kind: 'plan', runId, payload: { steps: [{ id: stepId, title: 'Read workspace', status: 'running' }] } })

    manager.updateTask(task.id, { status: 'completed' })
    tracker.syncTasks(manager)
    tracker.finishRun('completed', 'Verified', undefined, manager)
    const completed = tracker.getSnapshot(manager).runs[0]
    const finished = session.finishRun({ outcome: 'completed', run: completed, at: completed.completedAt })
    for (const event of finished) runtime.appendCanonical(event, context)
    const loaded = repository().load(context.id)!
    const recoveredRun = loaded.workExecution!.runs.find(run => run.id === runId)!
    expect(recoveredRun.steps[stepId]).toMatchObject({ title: 'Read workspace', status: 'completed' })
    expect(recoveredRun.status).toBe('completed')
    expect(presentWorkRun(recoveredRun).status).toBe('completed')

    let view: ConversationViewState = { flow: createTaskFlowProjection(context.id), execution: { schemaVersion: 1, currentRunId: null, runs: [] }, runState: { phase: 'idle', updatedAt: 0 }, status: 'ready' }
    for (const event of [...started, ...updates, ...finished]) view = applyConversationViewEvent(view, event)
    expect(view.execution.runs[0].steps[task.id]).toMatchObject({ title: 'Read workspace', status: 'completed' })
    const replay = new WorkSession(context.id)
    replay.replaceFromEvents(loaded.canonicalEvents!, loaded.turns)
    expect(replay.getSnapshot().projection.activeRunId).toBeUndefined()
    expect(replay.getSnapshot().window.eventCount).toBeGreaterThan(0)
    expect(replay.log.getEvents()).toContainEqual(expect.objectContaining({
      type: 'run.completed', runId, payload: expect.objectContaining({ outcome: 'completed' }),
    }))
  })
})
