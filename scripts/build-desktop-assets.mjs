import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))

export function desktopAssetPlan(platform = process.platform) {
  return { platform, buildsMacAssets: platform === 'darwin' }
}

function buildMacAppearanceIcon(desktop, generated, output) {
  const catalog = join(generated, 'mac-icon')
  rmSync(catalog, { recursive: true, force: true })
  mkdirSync(catalog, { recursive: true })
  const sdkVersion = execFileSync('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-version'], { encoding: 'utf8' })
  if (Number.parseInt(sdkVersion, 10) < 26) {
    output.write('The macOS SDK uses the bundled .icns icon. Icon Composer variants require SDK 26 or newer.\n')
    return
  }
  const icon = join(generated, 'FluxAgent.icon')
  const assets = join(icon, 'Assets')
  mkdirSync(assets, { recursive: true })
  try {
    copyFileSync(join(desktop, 'build', 'brand', 'mac-icon.json'), join(icon, 'icon.json'))
    execFileSync('/usr/bin/sips', ['-z', '1024', '1024', join(desktop, 'build', 'brand', 'mark-transparent.png'), '--out', join(assets, 'mark.png')], { stdio: 'ignore' })
    execFileSync('/usr/bin/xcrun', [
      'actool', icon, '--compile', catalog, '--platform', 'macosx', '--target-device', 'mac',
      '--minimum-deployment-target', '12.0', '--app-icon', 'FluxAgent',
      '--output-partial-info-plist', join(icon, 'partial.plist'),
    ], { stdio: 'inherit' })
  } finally {
    rmSync(icon, { recursive: true, force: true })
  }
}

export function buildDesktopAssets(options = {}) {
  const plan = desktopAssetPlan(options.platform)
  const output = options.output ?? process.stdout
  if (!plan.buildsMacAssets) {
    output.write(`FluxAgent Desktop has no generated ${plan.platform} assets.\n`)
    return plan
  }
  const desktop = join(root, 'apps', 'desktop')
  const generated = join(desktop, 'generated')
  const iconset = join(generated, 'FluxAgent.iconset')
  const sourceIcon = join(desktop, 'build', 'fluxagent-app-icon.png')
  const helperSource = join(desktop, 'computer', 'native', 'FluxAgentComputerHelper.swift')
  const helperDirectory = join(generated, 'native')
  mkdirSync(iconset, { recursive: true })
  mkdirSync(helperDirectory, { recursive: true })
  for (const size of [16, 32, 128, 256, 512]) {
    execFileSync('/usr/bin/sips', ['-z', String(size), String(size), sourceIcon, '--out', join(iconset, `icon_${size}x${size}.png`)], { stdio: 'ignore' })
    execFileSync('/usr/bin/sips', ['-z', String(size * 2), String(size * 2), sourceIcon, '--out', join(iconset, `icon_${size}x${size}@2x.png`)], { stdio: 'ignore' })
  }
  execFileSync('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', join(generated, 'FluxAgent.icns')], { stdio: 'inherit' })
  buildMacAppearanceIcon(desktop, generated, output)
  execFileSync('/usr/bin/xcrun', [
    'swiftc', '-O', '-framework', 'AppKit', '-framework', 'ApplicationServices', helperSource,
    '-o', join(helperDirectory, 'FluxAgentComputerHelper'),
  ], { stdio: 'inherit' })
  rmSync(iconset, { recursive: true, force: true })
  output.write('FluxAgent Desktop build assets are ready.\n')
  return plan
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) buildDesktopAssets()
