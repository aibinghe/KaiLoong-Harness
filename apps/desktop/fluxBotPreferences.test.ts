import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { FluxBotPreferences } from './fluxBotPreferences'

it('treats a null preference document as disabled consent instead of blocking startup', () => {
  const root = mkdtempSync(join(tmpdir(), 'fluxbot-null-'))
  try {
    const path = join(root, 'fluxbot.json')
    writeFileSync(path, 'null')
    const prefs = new FluxBotPreferences(path)
    expect(prefs.isEnabled('/project-a')).toBe(false)
    prefs.setEnabled('/project-a', true)
    expect(new FluxBotPreferences(path).isEnabled('/project-a')).toBe(true)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('defaults to off and persists consent only for the selected project and profile', () => {
  const root = mkdtempSync(join(tmpdir(), 'fluxbot-preferences-'))
  try {
    const path = join(root, 'profile-a', 'fluxbot.json')
    const prefs = new FluxBotPreferences(path)
    expect(prefs.isEnabled('/project-a')).toBe(false)
    prefs.setEnabled('/project-a', true)
    expect(new FluxBotPreferences(path).isEnabled('/project-a')).toBe(true)
    expect(new FluxBotPreferences(path).isEnabled('/project-b')).toBe(false)
    expect(new FluxBotPreferences(join(root, 'profile-b', 'fluxbot.json')).isEnabled('/project-a')).toBe(false)
    prefs.setEnabled('/project-a', false)
    expect(new FluxBotPreferences(path).isEnabled('/project-a')).toBe(false)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
