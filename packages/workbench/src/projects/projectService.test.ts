import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AtomicJsonStore } from '@kailoongos/platform/atomicJsonStore'
import { ProjectService } from './projectService'

const directories: string[] = []
afterEach(() => { vi.restoreAllMocks(); for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }) })

describe('ProjectService', () => {
  it('keeps the durable project state visible when adding, updating or removing cannot be saved', () => {
    const root = mkdtempSync(join(tmpdir(), 'fluxagent-projects-'))
    directories.push(root)
    const first = join(root, 'first'), second = join(root, 'second')
    mkdirSync(first); mkdirSync(second)
    const store = join(root, 'projects.json')
    const service = new ProjectService(store)
    const original = service.add(first, { name: 'Original', tags: ['saved'], pinned: true }).projects[0]!
    const savedContents = readFileSync(store, 'utf8')
    vi.spyOn(AtomicJsonStore.prototype, 'save').mockImplementation(() => { throw new Error('Storage write failed') })

    for (const mutate of [
      () => service.add(second),
      () => service.add(first, { name: 'Unsaved', tags: ['unsaved'], pinned: false }),
      () => service.update(original.id, { name: 'Unsaved', tags: ['unsaved'], pinned: false }),
      () => service.remove(original.id),
    ]) {
      expect(mutate).toThrow('Storage write failed')
      expect(service.list().projects).toEqual([original])
      expect(service.get(original.id)).toEqual(original)
      expect(readFileSync(store, 'utf8')).toBe(savedContents)
    }

    vi.restoreAllMocks()
    service.recordOpened(first)
    expect(new ProjectService(store).get(original.id)).toMatchObject({ name: 'Original', pinned: true, tags: ['saved'] })
  })

  it('deduplicates normalized paths and survives restart', () => {
    const root = mkdtempSync(join(tmpdir(), 'fluxagent-projects-'))
    directories.push(root)
    const project = join(root, 'workspace')
    mkdirSync(project)
    const store = join(root, 'projects.json')
    const service = new ProjectService(store)
    service.add(project, { name: 'First' })
    service.add(join(project, '.'), { name: 'Renamed', pinned: true })
    const restarted = new ProjectService(store).list()
    expect(restarted.projects).toHaveLength(1)
    expect(restarted.projects[0]).toMatchObject({ name: 'Renamed', pinned: true, available: true })
  })

  it('keeps missing projects visible as unavailable', () => {
    const root = mkdtempSync(join(tmpdir(), 'fluxagent-projects-'))
    directories.push(root)
    const project = join(root, 'workspace')
    mkdirSync(project)
    const service = new ProjectService(join(root, 'projects.json'))
    service.add(project)
    rmSync(project, { recursive: true })
    expect(service.list().projects[0].available).toBe(false)
  })

  it('keeps a removed workspace out of navigation after reopening history and allows explicit re-adding', () => {
    const root = mkdtempSync(join(tmpdir(), 'fluxagent-projects-'))
    directories.push(root)
    const folder = join(root, 'workspace')
    mkdirSync(folder)
    writeFileSync(join(folder, 'notes.txt'), 'keep this file')
    const store = join(root, 'projects.json')
    const service = new ProjectService(store)
    const id = service.add(folder).projects[0]!.id

    expect(service.remove(id).projects).toEqual([])
    expect(existsSync(folder)).toBe(true)
    expect(readFileSync(join(folder, 'notes.txt'), 'utf8')).toBe('keep this file')
    const restarted = new ProjectService(store)
    expect(restarted.recordOpened(folder, 'retained-conversation').projects).toEqual([])
    expect(restarted.add(folder, { name: '重新添加' }).projects).toHaveLength(1)
    expect(new ProjectService(store).recordOpened(folder).projects[0]?.name).toBe('重新添加')
  })
})
