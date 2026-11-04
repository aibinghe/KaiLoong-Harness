import { join } from 'node:path'
import { verifyDesktopAsar } from '../../../scripts/verify-desktop-asar.mjs'
import signDesktopHelper from './sign-desktop-helper.mjs'

export default async function afterPack(context) {
  const resourcesDirectory = context.packager.getResourcesDir(context.appOutDir)
  verifyDesktopAsar(join(resourcesDirectory, 'app.asar'))
  await signDesktopHelper(context)
}
