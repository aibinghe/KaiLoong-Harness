import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { corePackageIds, verifyReleaseBoundary } from './release-boundary.mjs'
import { repositoryRoot } from './workspace-packages.mjs'

const roots: string[] = []
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })))
function fixture() {
  const parent = mkdtempSync(join(tmpdir(), 'fluxagent-split-'))
  roots.push(parent)
  const product = join(parent, 'FluxAgent')
  mkdirSync(join(product, 'packages/workbench'), { recursive: true })
  mkdirSync(join(product, 'apps'))
  const manifest = JSON.parse(readFileSync(join(repositoryRoot, 'package.json'), 'utf8'))
  writeFileSync(join(product, 'package.json'), JSON.stringify(manifest))
  writeFileSync(join(product, 'packages/workbench/package.json'), JSON.stringify({ name: '@fluxagent/workbench', private: true, license: 'Apache-2.0' }))
  for (const id of corePackageIds) {
    const directory = join(parent, 'KaiLoongOs/packages', id)
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, 'package.json'), JSON.stringify({ name: `@kailoongos/${id}`, version: manifest.kaiLoongOsVersion, license: 'MIT' }))
  }
  return { parent, product }
}
describe('Apache-2.0 desktop product / independent MIT core boundary', () => {
  it('accepts the independent locked dependency layout', () => {
    expect(verifyReleaseBoundary(fixture().product)).toEqual([])
  })
  it('rejects duplicated core source and a publishable product workspace', () => {
    const { product } = fixture()
    mkdirSync(join(product, 'packages/tools'))
    writeFileSync(join(product, 'packages/workbench/package.json'), JSON.stringify({ name: '@fluxagent/workbench', private: false, license: 'Apache-2.0' }))
    expect(verifyReleaseBoundary(product)).toEqual(expect.arrayContaining([
      expect.stringContaining('Duplicated core source'), expect.stringContaining('must disable npm publication'),
    ]))
  })
  it('rejects core dependencies on the desktop product', () => {
    const { parent, product } = fixture()
    const file = join(parent, 'KaiLoongOs/packages/tools/package.json')
    const manifest = JSON.parse(readFileSync(file, 'utf8'))
    manifest.dependencies = { '@fluxagent/workbench': '*' }
    writeFileSync(file, JSON.stringify(manifest))
    expect(verifyReleaseBoundary(product)).toContain('Core tools depends on desktop product @fluxagent/workbench')
  })
  it('rejects product packages without Apache-2.0 licensing', () => {
    const { product } = fixture()
    writeFileSync(join(product, 'packages/workbench/package.json'), JSON.stringify({ name: '@fluxagent/workbench', private: true, license: 'UNLICENSED' }))
    expect(verifyReleaseBoundary(product)).toContain('@fluxagent/workbench: product workspace must use Apache-2.0')
  })
  it('rejects changes to the independent MIT core license', () => {
    const { parent, product } = fixture()
    const file = join(parent, 'KaiLoongOs/packages/tools/package.json')
    const manifest = JSON.parse(readFileSync(file, 'utf8'))
    manifest.license = 'Apache-2.0'
    writeFileSync(file, JSON.stringify(manifest))
    expect(verifyReleaseBoundary(product)).toContain('Invalid public core package: tools')
  })
  it('rejects a changed core version instead of silently consuming another checkout', () => {
    const { parent, product } = fixture()
    const file = join(parent, 'KaiLoongOs/packages/models/package.json')
    const manifest = JSON.parse(readFileSync(file, 'utf8'))
    manifest.version = '999.0.0'
    writeFileSync(file, JSON.stringify(manifest))
    expect(verifyReleaseBoundary(product)).toContain('Core version mismatch: models')
  })
})
