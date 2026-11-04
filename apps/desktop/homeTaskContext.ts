import { open, realpath, readdir } from 'node:fs/promises'
import { basename, join, relative, isAbsolute } from 'node:path'
import type { WorkbenchMemorySnapshot } from '@fluxagent/workbench'
import type { HomeTaskSource } from './homeTaskTypes'

/** Fixed project documents only; no arbitrary paths, recursive walks, or files outside the workspace. */
export async function readHomeProjectDocuments(workspacePath: string): Promise<HomeTaskSource[]> {
  const root = await realpath(workspacePath)
  const sources: HomeTaskSource[] = []
  const names = (await readdir(root, { withFileTypes: true })).filter(item => !item.name.startsWith('.') && item.name !== 'node_modules').map(item => item.name).sort().slice(0, 60)
  sources.push({ id: 'project', label: '项目目录', text: `项目：${basename(root)}\n目录：\n${names.join('\n')}` })
  const documents = await Promise.all(['PROJECT_MEMORY.md', 'README.md', 'README.zh.md', 'AGENTS.md', 'package.json'].map(async name => {
    let file
    try {
      const path = await realpath(join(root, name))
      const rel = relative(root, path)
      if (rel.startsWith('..') || isAbsolute(rel)) return undefined
      file = await open(path, 'r')
      const info = await file.stat()
      if (!info.isFile()) return undefined
      const buffer = Buffer.alloc(8000)
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
      const text = buffer.subarray(0, bytesRead).toString('utf8').slice(0, 4000)
      return text.trim() ? { id: `doc:${name}`, label: name, text } : undefined
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return undefined
    } finally { await file?.close() }
  }))
  return [...sources, ...documents.filter((source): source is HomeTaskSource => source !== undefined)]
}

export function homeMemorySources(memory: WorkbenchMemorySnapshot): HomeTaskSource[] {
  return memory.items.filter(item => item.status === 'active' && (item.scope === 'workspace_shared' || item.scope === 'workspace_private'))
    .slice(0, 16).map(item => ({ id: `memory:${item.id}`, label: `项目记忆 · ${item.kind}`, text: item.text.slice(0, 800) }))
}
