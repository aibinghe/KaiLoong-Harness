import { describe, expect, it, vi } from 'vitest'
import { McpClient } from '@kailoongos/extensions'
import { registerVpsWorkspaceCapability, VPS_MANAGEMENT_TOOLS, type VpsWorkspaceCapabilityActions } from './vpsWorkspaceCapability'

const connection = { id: 'vps-test', name: 'Staging', host: 'staging.example.invalid', user: 'deploy', port: 22, path: '/srv/project' }
const execution = { conversationId: 'main-task', toolCallId: 'tool-call', itemId: 'tool-item' }
const input = { name: connection.name, host: connection.host, user: connection.user, path: connection.path }

function setup() {
  const client = new McpClient()
  const actions = {
    list: vi.fn<VpsWorkspaceCapabilityActions['list']>(() => ({ execution: { id: 'local', name: 'Local' }, hosts: [connection] })),
    add: vi.fn<VpsWorkspaceCapabilityActions['add']>(async () => connection),
    remove: vi.fn<VpsWorkspaceCapabilityActions['remove']>(async () => undefined),
    select: vi.fn<VpsWorkspaceCapabilityActions['select']>(async id => ({ id: id || 'local', name: id ? connection.name : 'Local' })),
  }
  registerVpsWorkspaceCapability(client, execution.conversationId, actions)
  return { client, actions }
}

describe('Agent VPS workspace management', () => {
  it('exposes the profile catalog and routes add, remove and switch through the host actions', async () => {
    const { client, actions } = setup()
    expect(client.getAllTools().map(tool => tool.name)).toEqual(VPS_MANAGEMENT_TOOLS)
    expect(client.getAllTools().map(tool => tool.hostPolicy?.isReadOnly)).toEqual([true, false, false, false])
    const execute = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool('fluxagent_workspace', name, args, { execution })
      expect(result.isError).toBe(false)
      return JSON.parse(result.content)
    }

    expect((await execute('list_hosts', {})).hosts).toEqual([connection])
    expect(await execute('add_host', input)).toEqual({ host: connection })
    expect(actions.add).toHaveBeenCalledWith({ ...input, port: 22 }, undefined)
    expect(await execute('switch_host', { id: 'local' })).toEqual({
      execution: { id: 'local', name: 'Local' }, currentTaskRemainsInOriginalWorkspace: true,
    })
    expect(actions.select).toHaveBeenCalledWith(null, undefined)
    expect(await execute('remove_host', { id: connection.id })).toEqual({ removed: connection.id })
    expect(actions.remove).toHaveBeenCalledWith(connection.id, undefined)
  })

  it('rejects credentials in tool arguments, cancelled calls and delegated mutations', async () => {
    const { client, actions } = setup()
    const child = new McpClient()
    child.borrowConnectedServers(client)
    expect(await child.callTool('fluxagent_workspace', 'remove_host', { id: connection.id }, {
      execution: { ...execution, conversationId: 'child-task' },
    })).toMatchObject({ isError: true })
    expect(await client.callTool('fluxagent_workspace', 'add_host', { ...input, privateKey: 'unexpected' }, { execution }))
      .toMatchObject({ isError: true })
    expect(await client.callTool('fluxagent_workspace', 'switch_host', { id: connection.id }, {
      execution, signal: AbortSignal.abort(),
    })).toMatchObject({ isError: true })
    expect(actions.add).not.toHaveBeenCalled()
    expect(actions.remove).not.toHaveBeenCalled()
    expect(actions.select).not.toHaveBeenCalled()
  })
})
