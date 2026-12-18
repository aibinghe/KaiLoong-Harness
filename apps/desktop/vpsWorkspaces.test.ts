import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { McpClient } from '@kailoongos/extensions'
import { vpsWorkspaceProgram } from './vpsWorkspaceProgram'
import { VPS_ALLOWED_TOOLS, VpsWorkspaces } from './vpsWorkspaces'

const fixture = {
  id: 'vps-01a1f83d-4b76-7a00-adf4-85ec5955b140',
  name: 'Staging',
  host: 'staging.example.invalid',
  user: 'deploy',
  path: '/srv/project',
  port: 22,
}

let directory: string | undefined
function workspaceStore() {
  directory = mkdtempSync(join(tmpdir(), 'fluxagent-vps-test-'))
  return new VpsWorkspaces(directory)
}

afterEach(() => {
  if (directory) rmSync(directory, { force: true, recursive: true })
  directory = undefined
})

describe('VPS workspaces', () => {
  it('rejects SSH options and non-absolute paths before touching the registry', async () => {
    const store = workspaceStore()
    await expect(store.add({ ...fixture, host: '-oProxyCommand=test' })).rejects.toThrow('SSH hostname')
    await expect(store.add({ ...fixture, user: 'deploy@example.com' })).rejects.toThrow('SSH user')
    await expect(store.add({ ...fixture, port: -1 })).rejects.toThrow('SSH port')
    await expect(store.add({ ...fixture, path: 'relative/path' })).rejects.toThrow('absolute')
    expect(store.list()).toEqual([])
  })

  it('keeps the workspace identity for history after revoking the saved connection', async () => {
    const empty = workspaceStore()
    const path = empty.pathFor(fixture.id)
    mkdirSync(path, { recursive: true })
    writeFileSync(join(directory!, 'hosts.json'), JSON.stringify({ version: 1, hosts: [fixture] }))
    const store = new VpsWorkspaces(directory!)
    const client = new McpClient()
    store.registerTools(fixture.id, client, () => false)
    await expect(client.callTool('vps', 'run_command', { command: 'pwd' }))
      .resolves.toMatchObject({ isError: true, content: expect.stringContaining('Full Access') })
    expect(store.idFor(path)).toBe(fixture.id)
    expect(store.terminal(fixture.id)).toMatchObject({
      cwd: fixture.path, label: fixture.name,
      args: expect.arrayContaining(['StrictHostKeyChecking=yes', 'ForwardAgent=no']),
    })

    store.remove(fixture.id)
    expect(new VpsWorkspaces(directory!).list()).toEqual([])
    expect(store.idFor(path)).toBe(fixture.id)
    expect(() => store.terminal(fixture.id)).toThrow('removed')
    await expect(client.callTool('vps', 'read_file', { path: 'settings.json' }))
      .resolves.toMatchObject({ isError: true, content: expect.stringContaining('removed') })
  })

  it('registers edit_file and search_content in VPS_ALLOWED_TOOLS and executes remote edit & search safely', () => {
    expect(VPS_ALLOWED_TOOLS).toEqual(expect.arrayContaining([
      'vps__edit_file',
      'vps__search_content',
    ]))
    // vpsWorkspaceProgram executes on remote POSIX SSH hosts (uses fcntl / O_DIRECTORY).
    if (process.platform === 'win32') return
    const remoteRoot = realpathSync.native(mkdtempSync(join(tmpdir(), 'fluxagent-vps-remote-')))
    try {
      mkdirSync(join(remoteRoot, 'src'), { recursive: true })
      writeFileSync(join(remoteRoot, 'src', 'server.ts'), 'export const port = 3000\nexport const host = "0.0.0.0"\n')
      writeFileSync(join(remoteRoot, '.env'), 'SECRET_KEY=topsecret\n')

      const pythonExecutable = process.platform === 'win32' ? 'python' : 'python3'
      const editRun = spawnSync(pythonExecutable, ['-c', vpsWorkspaceProgram], {
        input: JSON.stringify({
          root: remoteRoot,
          action: 'edit',
          path: 'src/server.ts',
          old_content: '   1\u2192export const port = 3000',
          new_content: '   1\u2192export const port = 8080',
        }) + '\n',
        encoding: 'utf8',
      })
      expect(JSON.parse(editRun.stdout)).toMatchObject({ value: { replacements: 1 } })
      expect(readFileSync(join(remoteRoot, 'src', 'server.ts'), 'utf8')).toContain('port = 8080')

      const searchRun = spawnSync(pythonExecutable, ['-c', vpsWorkspaceProgram], {
        input: JSON.stringify({
          root: remoteRoot,
          action: 'search',
          pattern: 'port = 8080|SECRET_KEY',
        }) + '\n',
        encoding: 'utf8',
      })
      const searchParsed = JSON.parse(searchRun.stdout) as { value: { matches: Array<{ file: string; line: number; text: string }> } }
      expect(searchParsed.value.matches).toEqual([
        expect.objectContaining({ file: 'src/server.ts', line: 1, text: 'export const port = 8080' }),
      ])
    } finally {
      rmSync(remoteRoot, { recursive: true, force: true })
    }
  })
})
