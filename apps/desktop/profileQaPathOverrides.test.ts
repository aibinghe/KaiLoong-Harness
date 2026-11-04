import { describe, expect, it } from 'vitest'
import { resolve } from 'node:path'
import { profileQaPathOverride } from './profileQaPathOverrides'

describe('profile QA path overrides', () => {
  it('returns absolute paths only in hidden Desktop QA mode', () => {
    const archivePath = resolve('profile-qa', 'profile.fluxagent-profile')
    expect(profileQaPathOverride({
      FLUXAGENT_DESKTOP_QA_HIDDEN: '1',
      FLUXAGENT_DESKTOP_QA_PROFILE_EXPORT_PATH: archivePath,
    }, 'export')).toBe(archivePath)
  })

  it('never exposes overrides to normal Desktop runs', () => {
    expect(profileQaPathOverride({
      FLUXAGENT_DESKTOP_QA_PROFILE_IMPORT_PATH: '/tmp/profile.fluxagent-profile',
    }, 'import')).toBeUndefined()
    expect(profileQaPathOverride({
      FLUXAGENT_DESKTOP_QA_HIDDEN: '0',
      FLUXAGENT_DESKTOP_QA_PROFILE_REBIND_PATH: '/tmp/workspace',
    }, 'rebind')).toBeUndefined()
  })

  it('rejects empty and relative paths', () => {
    expect(profileQaPathOverride({
      FLUXAGENT_DESKTOP_QA_HIDDEN: '1',
      FLUXAGENT_DESKTOP_QA_PROFILE_EXPORT_PATH: 'profile.fluxagent-profile',
    }, 'export')).toBeUndefined()
    expect(profileQaPathOverride({
      FLUXAGENT_DESKTOP_QA_HIDDEN: '1',
      FLUXAGENT_DESKTOP_QA_PROFILE_IMPORT_PATH: '   ',
    }, 'import')).toBeUndefined()
  })
})
