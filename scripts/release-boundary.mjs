import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { readWorkspaces, repositoryRoot } from './workspace-packages.mjs'
export const corePackageIds = Object.freeze(['contracts', 'platform', 'models', 'tools', 'extensions', 'agent-runtime', 'conversations', 'profiles', 'presentation'])
export const productPackageIds = Object.freeze(['workbench', 'renderer', 'remote-protocol', 'i18n', 'presentation'])
export function verifyReleaseBoundary(root = repositoryRoot) {
  const failures = []
  const coreRoot = resolve(root, '../KaiLoongOs')
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  if (manifest.name !== 'fluxagent' || manifest.private !== true || manifest.license !== 'Apache-2.0') failures.push('FluxAgent must use Apache-2.0 and disable npm publication at the root')
  if (!/^[a-f0-9]{40}$/.test(manifest.kaiLoongOsRevision ?? '')) failures.push('KaiLoongOs must be pinned to an immutable Git revision')
  for (const entry of readWorkspaces(root)) {
    if (!entry.manifest.name.startsWith('@fluxagent/') || entry.manifest.private !== true) failures.push(`${entry.manifest.name}: product workspace must disable npm publication under @fluxagent/`)
    if (entry.manifest.license !== 'Apache-2.0') failures.push(`${entry.manifest.name}: product workspace must use Apache-2.0`)
    for (const [name, version] of Object.entries({ ...entry.manifest.dependencies, ...entry.manifest.devDependencies })) {
      if (/^@(?:fluxagent|kailoongos)\//.test(name) && version !== '*') failures.push(`${entry.manifest.name}: internal dependency ${name} must use the root-resolved link`)
    }
  }
  for (const id of corePackageIds) {
    if (!productPackageIds.includes(id) && existsSync(join(root, 'packages', id))) failures.push(`Duplicated core source in desktop product: ${id}`)
    if (manifest.dependencies?.[`@kailoongos/${id}`] !== `file:../KaiLoongOs/packages/${id}`) failures.push(`Missing canonical core dependency: ${id}`)
    const path = join(coreRoot, 'packages', id, 'package.json')
    if (!existsSync(path)) { failures.push(`Missing standalone core package: ${id}`); continue }
    const core = JSON.parse(readFileSync(path, 'utf8'))
    if (core.name !== `@kailoongos/${id}` || core.private === true || core.license !== 'MIT') failures.push(`Invalid public core package: ${id}`)
    if (core.version !== manifest.kaiLoongOsVersion) failures.push(`Core version mismatch: ${id}`)
    for (const name of Object.keys({ ...core.dependencies, ...core.devDependencies, ...core.peerDependencies, ...core.optionalDependencies })) {
      if (name.startsWith('@fluxagent/')) failures.push(`Core ${id} depends on desktop product ${name}`)
    }
  }
  return failures
}
