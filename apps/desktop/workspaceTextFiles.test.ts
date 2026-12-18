import { afterEach, describe, expect, it, vi } from 'vitest'
import { chmod, mkdtemp, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorkspaceTextFiles } from './workspaceTextFiles'

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, rename: vi.fn(actual.rename) }
})

const directories: string[] = []
afterEach(async () => { await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true }))) })
async function fixture(content = 'const answer = 42\r\n') {
  const root = await mkdtemp(join(tmpdir(), 'fluxagent-editor-'))
  directories.push(root)
  const path = join(root, 'example.ts')
  await writeFile(path, content, { mode: 0o640 })
  return { root, path, files: new WorkspaceTextFiles() }
}

describe('workspace text editor files', () => {
  it('prevents lost updates when separate editor handles save the same file concurrently', async () => {
    const { root, path, files } = await fixture()
    const documents = await Promise.all([files.read(root, path), files.read(root, path)])
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    let entered!: () => void, release!: () => void
    const atCommit = new Promise<void>(resolve => { entered = resolve })
    const commitGate = new Promise<void>(resolve => { release = resolve })
    vi.mocked(rename).mockImplementationOnce(async (...args) => { entered(); await commitGate; return actual.rename(...args) })
    const first = files.save(root, documents[0].id, 'first editor', documents[0].revision)
    await atCommit
    const second = files.save(root, documents[1].id, 'second editor', documents[1].revision)
    // A broken implementation lets the second handle commit while the first
    // is waiting. A serialized save waits until the held commit is released.
    const fallback = setTimeout(release, 1000)
    void second.then(release, release)
    let outcomes: PromiseSettledResult<unknown>[]
    try { outcomes = await Promise.allSettled([first, second]) }
    finally { clearTimeout(fallback); release() }
    expect(outcomes.map(outcome => outcome.status)).toEqual(['fulfilled', 'rejected'])
    expect(await readFile(path, 'utf8')).toBe('first editor')
  })

  it.skipIf(process.platform === 'win32')('preserves file permissions even when the process umask is more restrictive', async () => {
    const { root, path, files } = await fixture()
    await chmod(path, 0o764)
    const oldMask = process.umask(0o077)
    try {
      const document = await files.read(root, path)
      await files.save(root, document.id, 'changed', document.revision)
      expect((await stat(path)).mode & 0o777).toBe(0o764)
    } finally { process.umask(oldMask) }
  })

  it('reads and saves exact UTF-8, BOM and CRLF with original file permissions', async () => {
    const raw = '\uFEFF中文🙂\r\n<script>literal</script>\r\n'
    const { root, path, files } = await fixture(raw)
    const document = await files.read(root, 'example.ts')
    expect(document.content).toBe(raw)
    const saved = await files.save(root, document.id, raw + 'end\r\n', document.revision)
    expect(await readFile(path, 'utf8')).toBe(saved.content)
    expect(saved.revision).not.toBe(document.revision)
    if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o640)
  })

  it('keeps external edits when a save uses a stale revision', async () => {
    const { root, path, files } = await fixture()
    const document = await files.read(root, path)
    await writeFile(path, 'external edit')
    await expect(files.save(root, document.id, 'editor edit', document.revision)).rejects.toThrow('其他操作修改')
    expect(await readFile(path, 'utf8')).toBe('external edit')
  })

  it('serializes concurrent saves and rejects the later stale write', async () => {
    const { root, path, files } = await fixture()
    const document = await files.read(root, path)
    const outcomes = await Promise.allSettled([
      files.save(root, document.id, 'first', document.revision),
      files.save(root, document.id, 'second', document.revision),
    ])
    expect(outcomes.map(item => item.status)).toEqual(['fulfilled', 'rejected'])
    expect(await readFile(path, 'utf8')).toBe('first')
  })

  it('rejects outside files and symlinks and omits them from the file picker', async () => {
    const { root, files } = await fixture()
    const outside = await fixture('outside')
    await symlink(outside.path, join(root, 'escape.ts'))
    await expect(files.read(root, outside.path)).rejects.toThrow('不在当前工作区')
    await expect(files.read(root, 'escape.ts')).rejects.toThrow('不在当前工作区')
    const directory = await files.list(root)
    expect(directory.entries.map(item => item.name)).toEqual(['example.ts'])
    await expect(files.list(root, outside.root)).rejects.toThrow('不在当前工作区')
  })

  it('binds document handles to their original workspace and closes them', async () => {
    const { root, path, files } = await fixture()
    const document = await files.read(root, path)
    const other = await fixture()
    await expect(files.save(other.root, document.id, 'changed', document.revision)).rejects.toThrow('当前工作区')
    files.close(document.id)
    await expect(files.save(root, document.id, 'changed', document.revision)).rejects.toThrow('已关闭')
  })

  it('rejects binary, invalid UTF-8 and oversized input', async () => {
    const { root, path, files } = await fixture()
    await writeFile(path, Buffer.from([0, 1]))
    await expect(files.read(root, path)).rejects.toThrow('不是文本')
    await writeFile(path, Buffer.from([0xff]))
    await expect(files.read(root, path)).rejects.toThrow('UTF-8')
    await writeFile(path, Buffer.alloc(4 * 1024 * 1024 + 1, 65))
    await expect(files.read(root, path)).rejects.toThrow('4 MB')
  })
})
