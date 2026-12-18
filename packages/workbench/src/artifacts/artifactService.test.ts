import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AtomicJsonStore } from '@kailoongos/platform/atomicJsonStore'
import { ArtifactService } from './artifactService'

const directories: string[] = []
afterEach(() => { vi.restoreAllMocks(); for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }) })

describe('ArtifactService', () => {
  it('rejects links from the workspace to external files and accepts a linked workspace root', () => {
    const root = mkdtempSync(join(tmpdir(), 'fluxagent-artifact-links-'))
    directories.push(root)
    const workspace = join(root, 'workspace')
    const outside = join(root, 'outside')
    mkdirSync(workspace); mkdirSync(outside)
    writeFileSync(join(outside, 'private.txt'), 'private')
    symlinkSync(outside, join(workspace, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
    const service = new ArtifactService(join(root, 'artifacts.json'))
    expect(() => service.register({ path: join(workspace, 'linked', 'private.txt'), workspacePath: workspace, source: 'agent' })).toThrow('outside the workspace')
    const alias = join(root, 'workspace-alias')
    symlinkSync(workspace, alias, process.platform === 'win32' ? 'junction' : 'dir')
    writeFileSync(join(workspace, 'report.txt'), 'report')
    expect(service.register({ path: join(workspace, 'report.txt'), workspacePath: alias, source: 'agent' }).available).toBe(true)
  })

  it('marks a registered path unavailable when it becomes a directory or an external link', () => {
    const root = mkdtempSync(join(tmpdir(), 'fluxagent-artifact-availability-'))
    directories.push(root)
    const workspace = join(root, 'workspace')
    mkdirSync(workspace)
    const path = join(workspace, 'report.txt')
    writeFileSync(path, 'report')
    const service = new ArtifactService(join(root, 'artifacts.json'))
    const artifact = service.register({ path, workspacePath: workspace, source: 'agent' })
    rmSync(path); mkdirSync(path)
    expect(service.get(artifact.id)?.available).toBe(false)
    expect(service.list(workspace).artifacts[0].available).toBe(false)
    const contained = join(path, 'output.txt')
    writeFileSync(contained, 'report')
    const linkedArtifact = service.register({ path: contained, workspacePath: workspace, source: 'agent' })
    rmSync(path, { recursive: true })
    const outside = join(root, 'outside')
    mkdirSync(outside); writeFileSync(join(outside, 'output.txt'), 'private')
    symlinkSync(outside, path, process.platform === 'win32' ? 'junction' : 'dir')
    expect(service.get(artifact.id)?.available).toBe(false)
    expect(service.get(linkedArtifact.id)?.available).toBe(false)
    expect(service.list(workspace).artifacts.every(item => !item.available)).toBe(true)
  })

  it.each(['create', 'update', 'remove'] as const)('keeps memory and disk consistent when %s persistence fails', operation => {
    const root = mkdtempSync(join(tmpdir(), 'fluxagent-artifact-transaction-'))
    directories.push(root)
    const workspace = join(root, 'workspace')
    mkdirSync(workspace)
    const path = join(workspace, 'report.txt')
    writeFileSync(path, 'report')
    const storePath = join(root, 'artifacts.json')
    const service = new ArtifactService(storePath)
    const artifact = operation === 'create' ? undefined : service.register({ path, workspacePath: workspace, source: 'agent' })
    const before = service.list()
    vi.spyOn(AtomicJsonStore.prototype, 'save').mockImplementationOnce(() => { throw new Error('disk full') })
    expect(() => operation === 'remove' ? service.remove(artifact!.id) : service.register({ path, workspacePath: workspace, source: 'agent', name: 'new title' })).toThrow('disk full')
    expect(service.list()).toEqual(before)
    expect(new ArtifactService(storePath).list()).toEqual(before)
  })

  it.each([null, {}, { id: 'broken', path: 7 }])('recovers invalid artifact entries without crashing snapshots: %j', entry => {
    const root = mkdtempSync(join(tmpdir(), 'fluxagent-artifact-corrupt-'))
    directories.push(root)
    const storePath = join(root, 'artifacts.json')
    writeFileSync(storePath, JSON.stringify({ schemaVersion: 1, artifacts: [entry] }))
    const service = new ArtifactService(storePath)
    expect(service.list().artifacts).toEqual([])
    expect(service.list().warnings).toHaveLength(1)
  })

  it('classifies, deduplicates, and reloads workspace artifacts', () => {
    const root = mkdtempSync(join(tmpdir(), 'fluxagent-artifact-'))
    directories.push(root)
    const workspace = join(root, 'workspace')
    mkdirSync(workspace)
    const path = join(workspace, 'report.pdf')
    writeFileSync(path, 'pdf')
    const store = join(root, 'artifacts.json')
    const service = new ArtifactService(store)
    const first = service.register({ path, workspacePath: workspace, source: 'agent' })
    writeFileSync(path, 'updated')
    const second = service.register({ path, workspacePath: workspace, source: 'agent' })
    expect(second.id).toBe(first.id)
    expect(new ArtifactService(store).list(workspace).artifacts).toMatchObject([{ kind: 'pdf', source: 'agent', size: 7, available: true }])
  })

  it('registers artifacts in the configured workspace overlay without granting other paths', () => {
    const root = mkdtempSync(join(tmpdir(), 'fluxagent-artifact-overlay-'))
    directories.push(root)
    const workspace = join(root, 'workspace')
    const otherWorkspace = join(root, 'other-workspace')
    const overlay = join(root, 'profile-a', 'workspaces', 'current')
    const attachment = join(overlay, 'attachments', 'pasted.png')
    const otherProfileAttachment = join(root, 'profile-b', 'workspaces', 'current', 'attachments', 'private.png')
    const otherWorkspaceAttachment = join(root, 'profile-a', 'workspaces', 'other', 'attachments', 'private.png')
    for (const directory of [workspace, otherWorkspace, join(overlay, 'attachments'), join(root, 'profile-b', 'workspaces', 'current', 'attachments'), join(root, 'profile-a', 'workspaces', 'other', 'attachments')]) {
      mkdirSync(directory, { recursive: true })
    }
    for (const path of [attachment, otherProfileAttachment, otherWorkspaceAttachment]) writeFileSync(path, 'image')
    const store = join(root, 'artifacts.json')
    const service = new ArtifactService(store, { workspacePath: workspace, rootPath: overlay })
    const imported = service.register({ path: attachment, workspacePath: workspace, source: 'import' })
    expect(imported).toMatchObject({ path: attachment, workspacePath: workspace, kind: 'image', source: 'import', available: true })
    expect(new ArtifactService(store, { workspacePath: workspace, rootPath: overlay }).list(workspace).artifacts).toEqual([imported])
    expect(service.list(otherWorkspace).artifacts).toEqual([])
    for (const path of [otherProfileAttachment, otherWorkspaceAttachment]) {
      expect(() => service.register({ path, workspacePath: workspace, source: 'import' })).toThrow('outside the workspace')
    }
    expect(() => service.register({ path: attachment, workspacePath: otherWorkspace, source: 'import' })).toThrow('outside the workspace')
    expect(() => new ArtifactService(join(root, 'legacy.json')).register({ path: attachment, workspacePath: workspace, source: 'import' })).toThrow('outside the workspace')
    // A linked directory inside the overlay must not authorize another profile.
    const link = join(overlay, 'linked')
    symlinkSync(join(root, 'profile-b'), link, process.platform === 'win32' ? 'junction' : 'dir')
    expect(() => service.register({ path: join(link, 'workspaces', 'current', 'attachments', 'private.png'), workspacePath: workspace, source: 'import' })).toThrow('outside the workspace')
  })

  it('blocks ambient paths but accepts explicit browser downloads', () => {
    const root = mkdtempSync(join(tmpdir(), 'fluxagent-artifact-'))
    directories.push(root)
    const workspace = join(root, 'workspace')
    mkdirSync(workspace)
    const outside = join(root, 'download.csv')
    writeFileSync(outside, 'a,b')
    const service = new ArtifactService(join(root, 'artifacts.json'))
    expect(() => service.register({ path: outside, workspacePath: workspace, source: 'agent' })).toThrow('outside the workspace')
    expect(service.register({ path: outside, workspacePath: workspace, source: 'browser-download' }).kind).toBe('spreadsheet')
    rmSync(outside)
    expect(service.list(workspace).artifacts[0].available).toBe(false)
  })
})
