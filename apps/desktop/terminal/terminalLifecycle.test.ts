import type { IPty } from 'node-pty'
import { expect, it, vi } from 'vitest'
import { DesktopTerminalSystem } from './terminalSystem'

function fixture(terminate: () => Promise<unknown>, timeout = 40) {
  const exits = new Set<(event: { exitCode: number }) => void>()
  const data = new Set<(value: string) => void>()
  const kill = vi.fn()
  const handle = { pid: 987654, kill,
    onData: (callback: (value: string) => void) => { data.add(callback); return { dispose: () => data.delete(callback) } },
    onExit: (callback: (event: { exitCode: number }) => void) => { exits.add(callback); return { dispose: () => exits.delete(callback) } },
  } as unknown as IPty
  const events: unknown[] = []
  const system = new DesktopTerminalSystem(event => events.push(event), { spawn: () => handle }, { terminate: terminate as never, closeTimeoutMs: timeout })
  return { system, events, kill, exits, data }
}

it('waits for PTY exit, shares repeated close, and keeps late output until settlement', async () => {
  let complete!: (value: unknown) => void
  const terminate = vi.fn(() => new Promise(done => { complete = done }))
  const { system, exits, data, events } = fixture(terminate, 500)
  const session = await system.create({ cwd: '/isolated' })
  const first = system.close(session.id); const second = system.close(session.id)
  expect(system.list()).toHaveLength(1)
  await Promise.resolve()
  for (const listener of data) listener('last output')
  expect(system.read(session.id).chunks.at(-1)?.data).toBe('last output')
  for (const listener of exits) listener({ exitCode: 0 })
  complete({ status: 'confirmed', scope: 'owned_group_and_observed_descendants', escalated: false })
  await expect(first).resolves.toBe(true); await expect(second).resolves.toBe(true)
  expect(terminate).toHaveBeenCalledTimes(1)
  expect(events.filter((event: any) => event.type === 'removed')).toHaveLength(1)
})

it('does not discard ownership after unconfirmed termination or missing exit acknowledgement', async () => {
  const { system } = fixture(async () => ({ status: 'unknown', scope: 'owned_group_and_observed_descendants', escalated: true, error: 'fixture kill rejected' }))
  const session = await system.create({ cwd: '/isolated' })
  await expect(system.close(session.id)).rejects.toThrow(/unconfirmed|rejected/)
  expect(system.list()).toHaveLength(1)
})

it('bounds one oversized PTY chunk and reports the omitted prefix', async () => {
  const { system, data } = fixture(async () => ({}))
  const session = await system.create({ cwd: '/isolated' })
  for (const listener of data) listener('x'.repeat(2_000_000))
  const result = system.read(session.id)
  expect(result.chunks.reduce((sum, chunk) => sum + chunk.data.length, 0)).toBeLessThanOrEqual(1_500_000)
  expect(result).toMatchObject({ omittedChars: 500_000 })
})

it('times out absent PTY exit confirmation without dropping listeners, then closes after observed exit', async () => {
  const { system, exits } = fixture(async () => ({ status: 'confirmed', scope: 'owned_group_and_observed_descendants', escalated: false }), 10)
  const session = await system.create({ cwd: '/isolated' })
  await expect(system.close(session.id)).rejects.toThrow('exit acknowledgement unconfirmed')
  expect(system.list()).toHaveLength(1)
  expect(exits.size).toBe(1)
  for (const listener of exits) listener({ exitCode: 0 })
  await expect(system.close(session.id)).resolves.toBe(true)
  expect(exits.size).toBe(0)
})

it('aggregates rejected sessions while closing peers and shares concurrent destroy', async () => {
  const terminate = vi.fn().mockResolvedValueOnce({ status: 'unknown', error: 'one denied' })
    .mockResolvedValue({ status: 'confirmed', scope: 'owned_group_and_observed_descendants', escalated: false })
  const { system, exits, kill } = fixture(terminate)
  await system.create({ cwd: '/isolated' }); await system.create({ cwd: '/isolated' })
  kill.mockImplementation(() => { for (const listener of exits) listener({ exitCode: 0 }) })
  const first = system.destroy(); const second = system.destroy()
  expect(first).toBe(second)
  await expect(first).rejects.toThrow('1 session(s)')
  expect(system.list()).toHaveLength(1)
  await expect(system.create({ cwd: '/isolated' })).rejects.toThrow('shutting down')
  await system.destroy()
  expect(system.list()).toEqual([])
})

it('bounds metadata overhead for many tiny output chunks', async () => {
  const { system, data } = fixture(async () => ({}))
  const session = await system.create({ cwd: '/isolated' })
  for (let i = 0; i < 2500; i++) for (const listener of data) listener('x')
  expect(system.read(session.id).chunks.length).toBeLessThanOrEqual(1000)
  expect(system.read(session.id).omittedChars).toBe(1500)
})
