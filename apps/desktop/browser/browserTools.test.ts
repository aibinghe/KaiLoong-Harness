import { describe, expect, it } from 'vitest'
import { browserTools } from './browserTools'
import { McpClient } from '@kailoongos/extensions/mcp/client'
import { getMcpAgentTools } from '@kailoongos/extensions/mcp/toolBridge'

describe('browser tool surface', () => {
  const tools = browserTools()

  it('preserves host-authored read and action policy when annotations disagree', () => {
    const client = new McpClient()
    client.registerLocalServer({ name: 'browser', tools: tools.map(tool => ({ ...tool,
      annotations: { readOnlyHint: tool.name === 'click', destructiveHint: false, openWorldHint: false },
    })), handler: async () => 'fixture' })
    const mapped = getMcpAgentTools(client)
    expect(mapped.find(tool => tool.name === 'browser__observe')).toMatchObject({ isReadOnly: true, access: { source: 'host' } })
    expect(mapped.find(tool => tool.name === 'browser__click')).toMatchObject({ isReadOnly: false, isDestructive: true })
    expect(tools.every(tool => tool.hostPolicy && tool.hostPolicy.resources.length > 0)).toBe(true)
    expect(tools.find(tool => tool.name === 'upload_file')?.hostPolicy?.resources).toContainEqual({ kind: 'filesystem', access: 'read', scope: 'workspace', argument: 'path' })
    expect(tools.find(tool => tool.name === 'visual_observe')?.hostPolicy?.resources).toContainEqual({ kind: 'filesystem', access: 'write', scope: 'host' })
  })

  it('advertises capability discovery and explicit tab lifecycle tools', () => {
    expect(tools.map(tool => tool.name)).toEqual(expect.arrayContaining([
      'capabilities',
      'mark_deliverable',
      'mark_handoff',
    ]))
    expect(tools.find(tool => tool.name === 'capabilities')?.annotations?.readOnlyHint).toBe(true)
    expect(tools.find(tool => tool.name === 'mark_deliverable')?.annotations?.openWorldHint).toBe(false)
  })

  it('keeps layout selection independent from browser navigation', () => {
    const layout = tools.find(tool => tool.name === 'set_layout')
    expect(layout?.annotations).toMatchObject({ destructiveHint: false, openWorldHint: false })
    expect(layout?.inputSchema.properties?.mode).toMatchObject({ enum: ['portrait', 'landscape'] })
  })
})
