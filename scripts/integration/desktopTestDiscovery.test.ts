import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const desktop = resolve('apps/desktop')
const cli = resolve('node_modules/vitest/vitest.mjs')
const config = join(desktop, 'vitest.config.mjs')
const artifactDirectories = new Set(['node_modules', 'generated', 'dist', 'dist-desktop', 'release', 'coverage', '.git'])
function discover(root = desktop): string[] {
  const output = execFileSync(process.execPath, [cli, 'list', '--config', config, '--root', root, '--filesOnly', '--json'], { cwd: desktop, encoding: 'utf8', timeout: 15_000 })
  return (JSON.parse(output) as Array<{ file: string }>).map(entry => relative(root, entry.file).replaceAll('\\', '/')).sort()
}
function sourceTests(directory: string, root = directory): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    if (artifactDirectories.has(entry.name)) return []
    const path = join(directory, entry.name)
    return entry.isDirectory() ? sourceTests(path, root)
      : /\.(?:test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/.test(entry.name) ? [relative(root, path).replaceAll('\\', '/')] : []
  }).sort()
}

describe('desktop default test discovery', () => {
  it('does not narrow the default command with positional filename filters', () => {
    const manifest = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8'))
    expect(manifest.scripts.test).toBe('vitest run --config vitest.config.mjs')
  })
  it('discovers every desktop source test including the three previously omitted files', () => {
    const files = discover()
    expect(files).toEqual(sourceTests(desktop))
    expect(files).toEqual(expect.arrayContaining(['contextUsageRecovery.test.ts', 'systems/operationCoordinator.test.ts', 'taskTitleApplyGate.test.ts']))
  })
  it('discovers new directories and supported extensions while excluding only artifacts', () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'fluxagent-desktop-discovery-')))
    try {
      for (const name of ['future/nested/new-feature.test.ts', 'future/runtime.spec.mjs', 'build/helper.test.ts', 'generated/compiled.test.ts', 'release/copied.test.ts', 'node_modules/vendor/test.test.ts']) {
        const path = join(root, name)
        mkdirSync(resolve(path, '..'), { recursive: true })
        writeFileSync(path, 'throw new Error("list --filesOnly must not execute fixtures")\n')
      }
      expect(discover(root)).toEqual(['build/helper.test.ts', 'future/nested/new-feature.test.ts', 'future/runtime.spec.mjs'])
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
})
