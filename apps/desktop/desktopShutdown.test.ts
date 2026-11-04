import { expect, it, vi } from 'vitest'
import { shutdownDesktopResources } from './desktopShutdown'

it('collects runtime rejection and terminal timeout while still closing every other resource', async () => {
  vi.useFakeTimers()
  try {
    const runtimeFailure = new Error('runtime failed')
    const remoteFailure = new AggregateError([new Error('transport failed')], 'remote failed')
    const completed: string[] = []
    const pending = shutdownDesktopResources({
      runtime: async () => { throw runtimeFailure },
      activity: () => completed.push('activity'),
      terminals: () => new Promise(() => {}),
      conversations: () => completed.push('conversations'),
      overlay: () => completed.push('overlay'),
      remote: () => { throw remoteFailure },
    }, 25).catch(error => error)
    await vi.advanceTimersByTimeAsync(30)
    const failure = await pending
    expect(failure.errors).toHaveLength(3)
    expect(failure.errors[0]).toBe(runtimeFailure)
    expect(failure.errors[2]).toBe(remoteFailure)
    expect(failure.report).toEqual(expect.arrayContaining([
      expect.objectContaining({ resource: 'desktop:terminals', status: 'timed_out' }),
    ]))
    expect(completed).toEqual(['activity', 'conversations', 'overlay'])
  } finally { vi.useRealTimers() }
})
