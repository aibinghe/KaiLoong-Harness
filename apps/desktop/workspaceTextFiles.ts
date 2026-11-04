import { createHash, randomUUID } from 'node:crypto'
import { open, readFile, readdir, realpath, rename, rm, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

export interface WorkspaceTextDocument {
  id: string
  path: string
  content: string
  revision: string
}

export interface WorkspaceDirectory {
  root: string
  path: string
  entries: { name: string; path: string; directory: boolean }[]
  truncated: boolean
}

const MAX_TEXT_BYTES = 4 * 1024 * 1024
const revision = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

/** Desktop editor access is bound to the workspace in which the document was opened. */
export class WorkspaceTextFiles {
  private documents = new Map<string, { root: string; path: string }>()
  private saves = new Map<string, Promise<unknown>>()

  async list(workspace: string, path = '.'): Promise<WorkspaceDirectory> {
    const root = await realpath(workspace)
    const directory = await realpath(resolve(root, path))
    const child = relative(root, directory)
    if (child === '..' || child.startsWith(`..${sep}`) || isAbsolute(child)) throw new Error('目录不在当前工作区中')
    const all = await readdir(directory, { withFileTypes: true })
    const entries = (await Promise.all(all.slice(0, 500).map(async item => {
      const path = join(directory, item.name)
      if (item.isSymbolicLink()) {
        const target = await realpath(path).catch(() => '')
        const child = relative(root, target)
        if (!target || child === '..' || child.startsWith(`..${sep}`) || isAbsolute(child)) return null
      }
      const info = await stat(path).catch(() => null)
      return info && (info.isDirectory() || info.isFile()) ? { name: item.name, path, directory: info.isDirectory() } : null
    }))).filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      .sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name))
    return { root, path: directory, entries, truncated: all.length > 500 }
  }

  async documentPath(workspace: string, id: string): Promise<string> {
    const document = this.documents.get(id)
    if (!document) throw new Error('请重新打开文件')
    const file = await this.resolveFile(workspace, document.path)
    if (file.root !== document.root || file.path !== document.path) throw new Error('工作区或文件位置已改变')
    return file.path
  }

  private async resolveFile(workspace: string, path: string): Promise<{ root: string; path: string }> {
    const root = await realpath(workspace)
    const file = await realpath(resolve(root, path))
    const child = relative(root, file)
    if (!child || child === '..' || child.startsWith(`..${sep}`) || isAbsolute(child)) throw new Error('文件不在当前工作区中')
    const info = await stat(file)
    if (!info.isFile()) throw new Error('请选择文本文件')
    if (info.size > MAX_TEXT_BYTES) throw new Error('文件超过 4 MB，暂不支持在编辑器中打开')
    return { root, path: file }
  }

  private decode(bytes: Buffer): string {
    if (bytes.length > MAX_TEXT_BYTES) throw new Error('文件超过 4 MB')
    if (bytes.includes(0)) throw new Error('此文件不是文本文件')
    try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }
    catch { throw new Error('此文件不是 UTF-8 文本，无法安全编辑') }
  }

  async read(workspace: string, path: string): Promise<WorkspaceTextDocument> {
    const file = await this.resolveFile(workspace, path)
    const bytes = await readFile(file.path)
    const content = this.decode(bytes)
    const id = randomUUID()
    this.documents.set(id, file)
    return { id, path: file.path, content, revision: revision(bytes) }
  }

  save(workspace: string, id: string, content: string, expectedRevision: string): Promise<WorkspaceTextDocument> {
    const document = this.documents.get(id)
    if (!document) return Promise.reject(new Error('文件编辑会话已关闭，请重新打开文件'))
    // Multiple editor handles can refer to the same canonical file.
    const key = document.path
    const previous = this.saves.get(key) || Promise.resolve()
    const pending = previous.catch(() => {}).then(() => this.write(workspace, id, content, expectedRevision))
    this.saves.set(key, pending)
    void pending.finally(() => { if (this.saves.get(key) === pending) this.saves.delete(key) }).catch(() => {})
    return pending
  }

  private async write(workspace: string, id: string, content: string, expectedRevision: string): Promise<WorkspaceTextDocument> {
    const document = this.documents.get(id)
    if (!document) throw new Error('文件编辑会话已关闭，请重新打开文件')
    const file = await this.resolveFile(workspace, document.path)
    if (file.root !== document.root || file.path !== document.path) throw new Error('工作区或文件位置已改变，请重新打开文件')
    if (typeof content !== 'string' || content.includes('\0') || Buffer.byteLength(content) > MAX_TEXT_BYTES) throw new Error('文本无效或超过 4 MB')
    const bytes = await readFile(file.path)
    this.decode(bytes)
    if (revision(bytes) !== expectedRevision) throw new Error('文件已被其他操作修改。请先重新读取文件，再保存你的更改。')
    const mode = (await stat(file.path)).mode & 0o777
    const temporary = join(dirname(file.path), `.fluxagent-edit-${randomUUID()}.tmp`)
    try {
      const handle = await open(temporary, 'wx', mode)
      try {
        // open(mode) is filtered by umask; atomic replacement must retain the
        // original file's permissions rather than the temporary file default.
        await handle.chmod(mode)
        await handle.writeFile(content, 'utf8')
        await handle.sync()
      } finally { await handle.close() }
      const current = await this.resolveFile(workspace, document.path)
      if (current.path !== file.path || revision(await readFile(file.path)) !== expectedRevision) throw new Error('保存期间文件已改变，请重新读取文件')
      await rename(temporary, file.path)
    } finally { await rm(temporary, { force: true }) }
    return { id, path: file.path, content, revision: revision(Buffer.from(content)) }
  }

  close(id: string): void { this.documents.delete(id) }
}
