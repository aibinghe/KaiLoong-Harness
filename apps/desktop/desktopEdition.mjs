import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const editions = {
  community: Object.freeze({
    id: 'community',
    appId: 'dev.fluxagent.desktop.community',
    productName: 'FluxAgent Community',
    configDirectory: '.fluxagent-community',
    releaseDirectory: 'release/community',
    artifactPrefix: 'FluxAgent-Community',
    linuxExecutable: 'fluxagent-community',
    linuxPackage: 'fluxagent-community',
    accountEnabled: false,
  }),
  official: Object.freeze({
    id: 'official',
    appId: 'dev.fluxagent.desktop',
    productName: 'FluxAgent',
    configDirectory: '.fluxagent',
    releaseDirectory: 'release',
    artifactPrefix: 'FluxAgent',
    linuxExecutable: 'FluxAgent',
    linuxPackage: 'fluxagent',
    accountEnabled: true,
  }),
}

export function desktopEdition(id) {
  if (typeof id !== 'string' || !Object.hasOwn(editions, id)) throw new Error('Desktop edition must be community or official')
  return editions[id]
}

export function desktopBuildEdition(environment = process.env) {
  return desktopEdition(environment.FLUXAGENT_DESKTOP_BUILD_EDITION ?? 'community')
}

export function readBuiltDesktopEdition(desktopRoot) {
  return desktopEdition(JSON.parse(readFileSync(join(desktopRoot, 'generated', 'edition.json'), 'utf8')).edition)
}
