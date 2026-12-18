import type { McpClient, McpLocalToolDefinition } from '@kailoongos/extensions'
import type { VpsWorkspace, VpsWorkspaceInput } from './vpsWorkspaces'

const SERVER = 'fluxagent_workspace'
const text = { type: 'string', minLength: 1 }

export interface VpsWorkspaceCapabilityActions {
  list(): { execution: { id: string; name: string }; hosts: VpsWorkspace[] }
  add(input: VpsWorkspaceInput, signal?: AbortSignal): Promise<VpsWorkspace>
  remove(id: string, signal?: AbortSignal): Promise<void>
  select(id: string | null, signal?: AbortSignal): Promise<{ id: string; name: string }>
}

const definitions: McpLocalToolDefinition[] = [
  tool('list_hosts', 'List saved VPS workspaces, their stable IDs and the desktop execution location. Use these IDs to remove or switch to a saved host.', {}, []),
  tool('add_host', 'Verify an SSH connection and save its workspace in KaiLoong Harness. Ask for any missing host, SSH user, name or absolute directory. Port defaults to 22. Uses the desktop’s existing SSH keys and known hosts. Never ask the user to paste credentials or a private key.', {
    name: { ...text, maxLength: 120 },
    host: { ...text, maxLength: 253 },
    user: { ...text, maxLength: 64 },
    port: { type: 'integer', minimum: 1, maximum: 65535 },
    path: { ...text, maxLength: 4096 },
  }, ['name', 'host', 'user', 'path'], true),
  tool('remove_host', 'Remove one saved VPS connection by ID. Only use this when the user requests removal. Server files and past tasks are kept. A workspace with active tasks or terminals cannot be removed.', { id: text }, ['id'], true),
  tool('switch_host', 'Select a saved VPS workspace by ID, or use "local" to return to the local workspace. This changes where new tasks start. The calling task keeps its original workspace.', { id: text }, ['id'], true),
]

function tool(name: string, description: string, properties: Record<string, unknown>, required: string[], writes = false): McpLocalToolDefinition {
  return {
    name, description,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
    hostPolicy: {
      isReadOnly: !writes,
      isDestructive: name === 'remove_host',
      isConcurrencySafe: !writes,
      resources: [{ kind: 'session', access: writes ? 'write' : 'read', scope: 'profile' }],
    },
  }
}

export const VPS_MANAGEMENT_TOOLS = definitions.map(definition => `${SERVER}__${definition.name}`)

export function registerVpsWorkspaceCapability(client: McpClient, conversationId: string, actions: VpsWorkspaceCapabilityActions): void {
  client.registerLocalServer({
    name: SERVER,
    tools: definitions,
    handler: async (name, args, options) => {
      if (options?.execution?.conversationId !== conversationId) throw new Error('VPS management is available to the main task')
      const signal = options.signal
      signal?.throwIfAborted()
      let result: unknown
      switch (name) {
        case 'list_hosts':
          result = actions.list()
          break
        case 'add_host':
          result = { host: await actions.add({
            name: args.name as string, host: args.host as string, user: args.user as string,
            port: (args.port as number | undefined) ?? 22, path: args.path as string,
          }, signal) }
          break
        case 'remove_host':
          await actions.remove(args.id as string, signal)
          result = { removed: args.id }
          break
        case 'switch_host':
          result = {
            execution: await actions.select(args.id === 'local' ? null : args.id as string, signal),
            currentTaskRemainsInOriginalWorkspace: true,
          }
          break
        default:
          throw new Error('Unknown VPS workspace tool')
      }
      return { kind: 'local_tool_result', content: JSON.stringify(result) }
    },
  })
}
