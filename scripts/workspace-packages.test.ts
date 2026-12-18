import { describe, expect, it } from 'vitest'
import { orderedPackages } from './workspace-packages.mjs'
import { moduleReferences } from './verify-architecture.mjs'

function workspace(name: string, dependencies: string[] = []) {
  const packageName = (id: string) => `${id === 'contracts' ? '@kailoongos/' : '@fluxagent/'}${id}`
  return { directory: name, kind: 'packages', manifest: { name: packageName(name), dependencies: Object.fromEntries(dependencies.map(value => [packageName(value), '*'])) } }
}

describe('workspace build graph', () => {
  it('builds prerequisites once and rejects cycles before starting any builds', () => {
    const graph = [workspace('workbench', ['runtime', 'contracts']), workspace('runtime', ['contracts']), workspace('contracts')]
    expect(orderedPackages(graph).map(entry => entry.manifest.name)).toEqual(['@kailoongos/contracts', '@fluxagent/runtime', '@fluxagent/workbench'])
    expect(() => orderedPackages([workspace('a', ['b']), workspace('b', ['a'])])).toThrow('Package dependency cycle')
    expect(() => orderedPackages([workspace('a', ['missing'])])).toThrow('Unknown package')
  })
  it('distinguishes type-only edges and catches multiline, side effect and dynamic imports', () => {
    const references = moduleReferences('example.ts', `
      import type { Snapshot } from '@fluxagent/workbench'
      import { type Turn } from '@kailoongos/contracts'
      export { thing,
        type Other } from './implementation'
      import 'node:fs'
      const runtime = import('@kailoongos/agent-runtime')
      type Runtime = import('@kailoongos/agent-runtime').AgentRuntime
    `)
    expect(references).toEqual([
      { specifier: '@fluxagent/workbench', typeOnly: true },
      { specifier: '@kailoongos/contracts', typeOnly: true },
      { specifier: './implementation', typeOnly: false },
      { specifier: 'node:fs', typeOnly: false },
      { specifier: '@kailoongos/agent-runtime', typeOnly: false },
      { specifier: '@kailoongos/agent-runtime', typeOnly: true },
    ])
  })
})
