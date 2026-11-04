import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** Consent is profile-local and scoped to an exact workspace. No history is stored here. */
export class FluxBotPreferences {
  private readonly enabled = new Set<string>()
  constructor(private readonly path: string) {
    try {
      const data = JSON.parse(readFileSync(path, 'utf8'))
      if (data && typeof data === 'object' && Array.isArray(data.enabledWorkspaces)) for (const path of data.enabledWorkspaces) {
        if (typeof path === 'string' && path.length <= 4096) this.enabled.add(path)
      }
    } catch (error) { if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  }
  isEnabled(path: string) { return this.enabled.has(path) }
  setEnabled(path: string, enabled: boolean) {
    const next = new Set(this.enabled)
    if (enabled) next.add(path)
    else next.delete(path)
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 })
    const temporary = `${this.path}.${process.pid}.tmp`
    writeFileSync(temporary, JSON.stringify({ enabledWorkspaces: [...next] }), { mode: 0o600 })
    renameSync(temporary, this.path)
    this.enabled.clear()
    for (const path of next) this.enabled.add(path)
  }
}
