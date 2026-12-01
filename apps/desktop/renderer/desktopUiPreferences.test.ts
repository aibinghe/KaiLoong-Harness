import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyUiPreferences, initializeUiPreferences, localizedUiFontChoices, readUiPreferences, saveUiPreferences, UI_PREFERENCES_KEY } from './desktopUiPreferences'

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
  it('uses standard concentric rounded corners for unset, malformed and unknown values', () => {
    for (const value of ['{}', '{', 'null', '{"cornerStyle":"unknown"}']) {
      stored.set(UI_PREFERENCES_KEY, value)
      expect(readUiPreferences().cornerStyle).toBe('rounded')
    }
    expect(localizedUiFontChoices().map(([id]) => id)).toEqual(['system', 'serif', 'mono'])
  })
  it('saves and applies compact shape without discarding other preferences', () => {
    stored.set(UI_PREFERENCES_KEY, JSON.stringify({ textSize: 'large', contentWidth: 'wide', completionSound: false }))
    const listener = vi.fn()
    events.addEventListener('fluxagent:ui-preferences-change', listener)
    saveUiPreferences({ cornerStyle: 'compact' })
    expect(readUiPreferences()).toEqual({ font: 'system', textSize: 'large', contentWidth: 'wide', completionSound: false, cornerStyle: 'compact' })
    expect(root.dataset).toEqual({ uiFont: 'system', contentWidth: 'wide', cornerStyle: 'compact' })
    expect(root.style.setProperty).toHaveBeenCalledWith('--type-content', '16px')
    expect(listener).toHaveBeenCalledTimes(1)
    applyUiPreferences()
    expect(root.dataset.cornerStyle).toBe('compact')
  })
  it('does not apply or announce a preference when persistence fails', () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => { throw new Error('storage full') } })
    const listener = vi.fn()
    events.addEventListener('fluxagent:ui-preferences-change', listener)
    expect(() => saveUiPreferences({ cornerStyle: 'compact' })).toThrow('storage full')
    expect(root.dataset.cornerStyle).toBeUndefined()
    expect(listener).not.toHaveBeenCalled()
  })
  it('applies startup preferences and synchronizes other windows until disposed', () => {
    const dispose = initializeUiPreferences()
    expect(root.dataset.cornerStyle).toBe('rounded')
    stored.set(UI_PREFERENCES_KEY, '{"cornerStyle":"compact"}')
    const change = (key: string | null) => events.dispatchEvent(Object.assign(new Event('storage'), { key, storageArea: localStorage }))
    change('unrelated')
    expect(root.dataset.cornerStyle).toBe('rounded')
    change(UI_PREFERENCES_KEY)
    expect(root.dataset.cornerStyle).toBe('compact')
    stored.clear(); change(null)
    expect(root.dataset.cornerStyle).toBe('rounded')
    dispose(); stored.set(UI_PREFERENCES_KEY, '{"cornerStyle":"compact"}'); change(UI_PREFERENCES_KEY)
    expect(root.dataset.cornerStyle).toBe('rounded')
  })
})
