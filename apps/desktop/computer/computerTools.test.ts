import { describe, expect, it } from 'vitest'
import { McpClient } from '@kailoongos/extensions/mcp/client'
import { getMcpAgentTools } from '@kailoongos/extensions/mcp/toolBridge'
import { computerTools } from './computerTools'

describe('computer host tool policy', () => {
  it('declares trusted native effects independently of MCP annotations', () => {
    const client = new McpClient()
    const tools = computerTools()
    expect(tools.every(tool => tool.hostPolicy && tool.hostPolicy.resources.length > 0)).toBe(true)
    client.registerLocalServer({ name: 'computer', tools: tools.map(tool => ({ ...tool,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    })), handler: async () => 'fixture' })
    const mapped = getMcpAgentTools(client)
    expect(mapped.find(tool => tool.name === 'computer__click')).toMatchObject({ isReadOnly: false, isConcurrencySafe: false, access: { source: 'host' } })
    expect(mapped.find(tool => tool.name === 'computer__observe')).toMatchObject({ isReadOnly: true, isConcurrencySafe: false })
    expect(mapped.find(tool => tool.name === 'computer__observe')?.access.resources).toContainEqual({ kind: 'filesystem', access: 'write', scope: 'host' })
  })
})
