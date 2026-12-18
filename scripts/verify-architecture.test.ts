import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { verifyArchitecture } from './verify-architecture.mjs'

const roots: string[] = []
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })))

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'fluxagent-architecture-'))
  roots.push(root)
  const writeWorkspace = (directory: string, name: string, source: string, dependencies: Record<string, string> = {}) => {
    const location = join(root, directory)
    mkdirSync(join(location, 'src'), { recursive: true })
    writeFileSync(join(location, 'package.json'), JSON.stringify({
      name, private: true, type: 'module', dependencies,
      exports: { '.': { types: './dist/index.d.ts', import: './dist/index.js' } },
    }))
    writeFileSync(join(location, 'src/index.ts'), source)
  }
  writeWorkspace('packages/i18n', '@fluxagent/i18n', 'export const t = (key: string): string => key')
  writeWorkspace('packages/renderer', '@fluxagent/renderer', "export { t } from '@fluxagent/i18n'", { '@fluxagent/i18n': '*' })
  writeWorkspace('packages/platform', '@kailoongos/platform', 'export const host = true')
  writeWorkspace('apps/desktop', '@fluxagent/desktop', 'export const app = true', { '@fluxagent/i18n': '*' })
  mkdirSync(join(root, 'apps/desktop/renderer'))
  writeFileSync(join(root, 'apps/desktop/renderer/view.ts'), "import { t } from '@fluxagent/i18n'; export const title = t('title')")
  return { root, writeWorkspace }
}

describe('browser-safe product localization boundary', () => {
  it('allows the renderer and desktop UI to consume a dependency-free i18n package', () => {
    expect(verifyArchitecture(fixture().root).failures).toEqual([])
  })

  it.each(['node:fs', 'electron'])('rejects %s inside localization even when it is declared', specifier => {
    const { root, writeWorkspace } = fixture()
    writeWorkspace('packages/i18n', '@fluxagent/i18n', `import '${specifier}'`, { [specifier]: '*' })
    expect(verifyArchitecture(root).failures).toContain(`packages/i18n/src/index.ts: browser package imports ${specifier}`)
  })

  it('keeps host domain packages out of localization dependencies', () => {
    const { root, writeWorkspace } = fixture()
    writeWorkspace('packages/i18n', '@fluxagent/i18n', "export { host } from '@kailoongos/platform'", { '@kailoongos/platform': '*' })
    expect(verifyArchitecture(root).failures).toContain('@fluxagent/i18n: forbidden dependency @kailoongos/platform')
  })

  it('continues rejecting direct desktop renderer host imports', () => {
    const { root } = fixture()
    writeFileSync(join(root, 'apps/desktop/renderer/view.ts'), "const host = import('@kailoongos/platform')")
    expect(verifyArchitecture(root).failures).toContain('apps/desktop/renderer/view.ts: renderer runtime imports host module @kailoongos/platform')
  })
})
