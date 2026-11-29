import { join } from 'node:path'
import { verifyDesktopAsar } from '../../../scripts/verify-desktop-asar.mjs'
import { desktopBuildEdition } from '../desktopEdition.mjs'
import signDesktopHelper from './sign-desktop-helper.mjs'

export default async function afterPack(context) {
  const resourcesDirectory = context.packager.getResourcesDir(context.appOutDir)
  const edition = desktopBuildEdition()
  if (context.packager.config.appId !== edition.appId) throw new Error('Desktop package application identifier does not match the selected edition')
  verifyDesktopAsar(join(resourcesDirectory, 'app.asar'), edition.id)
  await signDesktopHelper(context)
}
