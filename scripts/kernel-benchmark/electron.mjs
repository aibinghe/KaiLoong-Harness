import { app } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { register } from 'tsx/esm/api'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fluxagent-kernel-bench-'))
app.setName('FluxAgent')
app.setPath('userData', profile)
app.whenReady().then(async () => {
  let unregister
  try {
    app.dock?.hide()
    unregister = register({ tsconfig: path.join(root, 'tsconfig.open-source.json') })
    await import('./live.ts')
  } catch (error) {
    console.error(error)
    process.exitCode = 1
  } finally {
    try {
      await unregister?.()
    } catch (error) {
      console.error(error)
      process.exitCode = 1
    }
    try { fs.rmSync(profile, { recursive: true, force: true }) } catch {}
    app.exit(Number(process.exitCode ?? 0))
  }
})
