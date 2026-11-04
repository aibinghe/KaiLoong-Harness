import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyUiPreferences, initializeUiPreferences, readUiPreferences, saveUiPreferences, UI_PREFERENCES_KEY } from './desktopUiPreferences'

let stored: Map<string, string>
let root: { dataset: Record<string, string>; style: { setProperty: ReturnType<typeof vi.fn> } }
let events: EventTarget
beforeEach(() => {
  stored = new Map()
  root = { dataset: {}, style: { setProperty: vi.fn() } }
  events = new EventTarget()
  vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value) } })
  vi.stubGlobal('document', { documentElement: root })
  vi.stubGlobal('window', events)
})
afterEach(() => vi.unstubAllGlobals())

describe('desktop appearance preferences', () => {
  it('uses square corners for unset, malformed and unknown values', () => {
    for (const value of ['{}', '{', 'null', '{"cornerStyle":"unknown"}']) {
      stored.set(UI_PREFERENCES_KEY, value)
      expect(readUiPreferences().cornerStyle).toBe('square')
    }
  })
  it('saves and applies the shape without discarding other preferences', () => {
    stored.set(UI_PREFERENCES_KEY, JSON.stringify({ textSize: 'large', contentWidth: 'wide', completionSound: false }))
    const listener = vi.fn()
    events.addEventListener('fluxagent:ui-preferences-change', listener)
    saveUiPreferences({ cornerStyle: 'rounded' })
    expect(readUiPreferences()).toEqual({ font: 'system', textSize: 'large', contentWidth: 'wide', completionSound: false, cornerStyle: 'rounded' })
    expect(root.dataset).toEqual({ uiFont: 'system', contentWidth: 'wide', cornerStyle: 'rounded' })
    expect(root.style.setProperty).toHaveBeenCalledWith('--type-content', '16px')
    expect(listener).toHaveBeenCalledTimes(1)
    applyUiPreferences()
    expect(root.dataset.cornerStyle).toBe('rounded')
  })
  it('does not apply or announce a preference when persistence fails', () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => { throw new Error('storage full') } })
    const listener = vi.fn()
    events.addEventListener('fluxagent:ui-preferences-change', listener)
    expect(() => saveUiPreferences({ cornerStyle: 'rounded' })).toThrow('storage full')
    expect(root.dataset.cornerStyle).toBeUndefined()
    expect(listener).not.toHaveBeenCalled()
  })
  it('applies startup preferences and synchronizes other windows until disposed', () => {
    const dispose = initializeUiPreferences()
    expect(root.dataset.cornerStyle).toBe('square')
    stored.set(UI_PREFERENCES_KEY, '{"cornerStyle":"rounded"}')
    const change = (key: string | null) => events.dispatchEvent(Object.assign(new Event('storage'), { key, storageArea: localStorage }))
    change('unrelated')
    expect(root.dataset.cornerStyle).toBe('square')
    change(UI_PREFERENCES_KEY)
    expect(root.dataset.cornerStyle).toBe('rounded')
    stored.clear(); change(null)
    expect(root.dataset.cornerStyle).toBe('square')
    dispose(); stored.set(UI_PREFERENCES_KEY, '{"cornerStyle":"rounded"}'); change(UI_PREFERENCES_KEY)
    expect(root.dataset.cornerStyle).toBe('square')
  })
})
