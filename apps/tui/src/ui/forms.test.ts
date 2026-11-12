import type { ConversationMeta } from '@fluxos/conversations/conversations/types'
import type { ModelPreset } from '@fluxos/models/config'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TerminalHost } from '../host/terminalHost'
import { setLocale } from '../i18n'
import { displayWidth } from '../terminal/index'
import { emptyEditor } from './editorModel'
import { ResumeForm, SetupForm, validBaseUrl } from './forms'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

async function settle(): Promise<void> { for (let i = 0; i < 8; i++) await Promise.resolve() }

function setup(discovery = vi.fn().mockResolvedValue({ models: [] })) {
  const saveModelConnection = vi.fn()
  const callbacks = { onChange: vi.fn(), onClose: vi.fn() }
  const host = { discoverModels: discovery, saveModelConnection } as unknown as TerminalHost
  const form = new SetupForm(host, callbacks)
  const enter = (value: string) => { form.editor = emptyEditor(value); form.handle({ name: 'enter' }) }
  const connect = () => {
    form.handle({ name: 'text', text: '7' })
    enter('https://example.test/v1/')
    enter('private-key-123')
  }
  return { form, callbacks, saveModelConnection, enter, connect }
}

function conversation(index: number): ConversationMeta {
  return {
    id: `c${index}`, title: `Conversation ${index}`, workspacePath: '/workspace', createdAt: 100,
    updatedAt: Date.now() - index * 60_000, mode: 'vibe', model: 'model', provider: 'custom', turnCount: index + 1,
  }
}

function resume(items = Array.from({ length: 25 }, (_, index) => conversation(index))) {
  const callbacks = { onChange: vi.fn(), onClose: vi.fn() }
  const listConversations = vi.fn().mockImplementation(async () => [...items])
  const switchConversation = vi.fn().mockResolvedValue(undefined)
  const renameConversation = vi.fn().mockImplementation(async (id: string, title: string) => {
    const item = items.find(item => item.id === id)
    if (!item) return false
    item.title = title
    return true
  })
  const deleteConversation = vi.fn().mockImplementation(async (id: string) => {
    const index = items.findIndex(item => item.id === id)
    if (index < 0) return false
    items.splice(index, 1)
    return true
  })
  const host = {
    conversationId: 'current', listConversations, switchConversation, renameConversation, deleteConversation,
    status: () => ({ busy: false }),
  } as unknown as TerminalHost
  const form = new ResumeForm(host, callbacks)
  return { form, host, callbacks, listConversations, switchConversation, renameConversation, deleteConversation }
}

beforeEach(() => setLocale('en'))

describe('native setup form', () => {
  it('validates service endpoints before accepting a key', () => {
    expect(validBaseUrl('https://example.test/v1')).toBe(true)
    for (const value of ['file:///tmp/model', 'https://user:pass@example.test/v1', 'https://example.test?v=1', 'https://example.test/#a']) expect(validBaseUrl(value)).toBe(false)
    const { form, enter } = setup()
    form.handle({ name: 'text', text: '7' })
    enter('https://user:pass@example.test')
    expect(form.editorLabel).toContain('Base URL')
    expect(form.rows(80, 6).join('\n')).toContain('without credentials')
    enter('https://example.test/v1///')
    expect(form.masked).toBe(true)
    expect(form.editor?.value).toBe('')
  })

  it('keeps selection visible in a one-row viewport and ignores pasted provider commands', () => {
    const { form } = setup()
    form.handle({ name: 'text', text: '7', paste: true })
    expect(form.editor).toBe(null)
    for (let i = 0; i < 6; i++) form.handle({ name: 'down' })
    const rows = form.rows(32, 1)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toContain('❯ 7.')
    expect(displayWidth(rows[0]!)).toBeLessThanOrEqual(32)
  })

  it('discovers, selects and saves an exact model with the original connection', async () => {
    const models = [{ id: 'one', model: 'provider-exact-id' }] as ModelPreset[]
    const discovery = vi.fn().mockResolvedValue({ models })
    const { form, callbacks, saveModelConnection, connect } = setup(discovery)
    connect()
    await settle()
    expect(discovery).toHaveBeenCalledWith({ provider: 'custom', baseUrl: 'https://example.test/v1', apiKey: 'private-key-123' })
    expect(form.rows(80, 6).join('\n')).toContain('provider-exact-id')
    expect(form.editor).toBe(null)
    form.handle({ name: 'enter' })
    expect(saveModelConnection).toHaveBeenCalledWith({ provider: 'custom', baseUrl: 'https://example.test/v1', apiKey: 'private-key-123', model: 'provider-exact-id' }, models[0])
    expect(callbacks.onClose).toHaveBeenCalledTimes(1)
  })

  it('redacts keys in discovery and save errors and permits manual model entry', async () => {
    const { form, saveModelConnection, enter, connect } = setup(vi.fn().mockRejectedValue(new Error('Denied private-key-123\x1b[2J')))
    connect()
    await settle()
    expect(form.editorLabel).toContain('exact model ID')
    const rows = form.rows(80, 6).join('\n')
    expect(rows).toContain('Denied ••••')
    expect(rows).not.toContain('private-key-123')
    expect(rows).not.toContain('\x1b[2J')
    saveModelConnection.mockImplementation(() => { throw new Error('Failed to save private-key-123') })
    enter('manual-id')
    expect(form.rows(80, 5).join('\n')).toContain('Failed to save ••••')
    expect(form.editor?.value).toBe('manual-id')
  })

  it('ignores stale discovery after returning to key entry or disposal', async () => {
    const discovery = deferred<{ models: ModelPreset[] }>()
    const { form, callbacks, connect } = setup(vi.fn().mockReturnValue(discovery.promise))
    connect()
    await settle()
    form.handle({ name: 'escape' })
    expect(form.masked).toBe(true)
    const before = callbacks.onChange.mock.calls.length
    discovery.resolve({ models: [{ model: 'stale' }] as ModelPreset[] })
    await settle()
    expect(form.masked).toBe(true)
    expect(callbacks.onChange.mock.calls).toHaveLength(before)
    form.dispose()
    form.handle({ name: 'text', text: 'secret' })
    expect(form.editor).toBe(null)
  })
})

describe('native history form', () => {
  it('keeps the selected conversation visible at every positive viewport height', async () => {
    const { form } = resume()
    await settle()
    form.handle({ name: 'end' })
    for (const height of [1, 2, 3, 4, 8]) {
      const rows = form.rows(60, height)
      expect(rows.length).toBeLessThanOrEqual(height)
      expect(rows.join('\n')).toContain('❯ Conversation 24')
      expect(rows.every(row => displayWidth(row) <= 60)).toBe(true)
    }
    expect(form.rows(60, 0)).toEqual([])
  })

  it('searches live, preserves Unicode editing and opens once after resolution', async () => {
    const { form, switchConversation, callbacks } = resume()
    const opening = deferred<void>()
    switchConversation.mockReturnValue(opening.promise)
    await settle()
    form.handle({ name: 'text', text: '/' })
    form.handle({ name: 'text', text: 'Conversation 12', paste: true })
    expect(form.rows(80, 5).join('\n')).toContain('Conversation 12')
    expect(form.rows(80, 5).join('\n')).not.toContain('Conversation 11')
    form.handle({ name: 'enter' })
    expect(form.editor).toBe(null)
    form.handle({ name: 'enter' })
    form.handle({ name: 'enter' })
    await settle()
    expect(switchConversation).toHaveBeenCalledTimes(1)
    expect(switchConversation).toHaveBeenCalledWith('c12')
    expect(callbacks.onClose).not.toHaveBeenCalled()
    opening.resolve()
    await settle()
    expect(callbacks.onClose).toHaveBeenCalledTimes(1)
  })

  it('renames the selected entry and reloads without moving its selection', async () => {
    const { form, renameConversation } = resume()
    await settle()
    form.handle({ name: 'down' })
    form.handle({ name: 'text', text: 'r' })
    expect(form.editor?.value).toBe('Conversation 1')
    form.editor = emptyEditor('  新标题👩‍💻  ')
    form.handle({ name: 'enter' })
    await settle()
    expect(renameConversation).toHaveBeenCalledWith('c1', '新标题👩‍💻')
    expect(form.rows(80, 6).join('\n')).toContain('❯ 新标题👩‍💻')
  })

  it('requires an explicit y, ignores pasted confirmation and prevents deleting the current entry', async () => {
    const { form, deleteConversation, host } = resume()
    await settle()
    form.handle({ name: 'text', text: 'd' })
    expect(form.rows(80, 1)[0]).toContain('Delete')
    form.handle({ name: 'text', text: 'y', paste: true })
    await settle()
    expect(deleteConversation).not.toHaveBeenCalled()
    form.handle({ name: 'text', text: 'd' })
    form.handle({ name: 'text', text: 'y' })
    form.handle({ name: 'text', text: 'y' })
    await settle()
    expect(deleteConversation).toHaveBeenCalledTimes(1)
    expect(deleteConversation).toHaveBeenCalledWith('c0')
    expect(form.rows(80, 6).join('\n')).not.toContain('Conversation 0')
    Object.defineProperty(host, 'conversationId', { value: 'c1' })
    form.handle({ name: 'text', text: 'd' })
    expect(form.rows(80, 6).join('\n')).toContain('active conversation cannot be deleted')
    expect(form.rows(80, 6).join('\n')).not.toContain('Press y to confirm')
  })

  it('does not update or close a disposed form when a late request finishes', async () => {
    const { form, callbacks, switchConversation } = resume([conversation(0)])
    const opening = deferred<void>()
    switchConversation.mockReturnValue(opening.promise)
    await settle()
    form.handle({ name: 'enter' })
    await settle()
    form.dispose()
    const count = callbacks.onChange.mock.calls.length
    opening.resolve()
    await settle()
    expect(callbacks.onClose).not.toHaveBeenCalled()
    expect(callbacks.onChange.mock.calls.length).toBe(count)
  })
})
