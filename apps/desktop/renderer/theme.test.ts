import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { normalizeThemePreference, resolveThemePreference } from './theme'

const styles = readFileSync(new URL('./ui/tokens.css', import.meta.url), 'utf8') + readFileSync(new URL('./styles.css', import.meta.url), 'utf8')

function darkRule(selector: string): string {
  const start = styles.indexOf(`html[data-theme="dark"] ${selector}`)
  expect(start, `missing dark theme rule for ${selector}`).toBeGreaterThanOrEqual(0)
  return styles.slice(start, styles.indexOf('}', start) + 1)
}

describe('desktop theme preference', () => {
  it('normalizes persisted values without accepting unknown themes', () => {
    expect(normalizeThemePreference('light')).toBe('light')
    expect(normalizeThemePreference('dark')).toBe('dark')
    expect(normalizeThemePreference('system')).toBe('system')
    expect(normalizeThemePreference('midnight')).toBe('system')
  })

  it('resolves the system preference while preserving explicit choices', () => {
    expect(resolveThemePreference('system', true)).toBe('dark')
    expect(resolveThemePreference('system', false)).toBe('light')
    expect(resolveThemePreference('light', true)).toBe('light')
    expect(resolveThemePreference('dark', false)).toBe('dark')
  })

  it('themes every major raised surface used by the desktop workbench', () => {
    expect(darkRule('.visual-evidence-thumbnail {')).toContain('background: var(--surface-soft)')
    expect(darkRule('.artifact-preview pre {')).toContain('background: var(--code-surface)')
    expect(darkRule('.model-only-menu {')).toContain('background: var(--surface-overlay)')
  })

  it('defines dark semantic aliases used by Work panels', () => {
    const rootRule = darkRule('{')
    expect(rootRule).toContain('--muted-strong: #c8c8ce')
    expect(rootRule).toContain('--ink: #f3f3f5')
  })

  it('enforces the neutral-frame to recessed-stage to elevated-composer dark spatial hierarchy', () => {
    const rootRule = darkRule('{')
    expect(rootRule).toContain('--sidebar-bg: #171719')
    expect(rootRule).toContain('--surface: #101012')
    expect(rootRule).toContain('--composer-surface: #18181b')
    expect(darkRule('.sidebar {')).toContain('background: var(--sidebar-bg)')
    expect(darkRule('.topbar {')).toContain('background: var(--surface)')
    expect(darkRule('.main-panel,')).toContain('background: var(--surface)')
  })

  it('renders ordinary controls with semantic high-contrast foreground tokens', () => {
    expect(darkRule('.window-sidebar-toggle {')).toContain('color: var(--muted-strong)')
    expect(darkRule('.sidebar-nav-item,')).toContain('color: var(--text)')
    expect(darkRule('.sidebar-nav-item.active .icon {')).toContain('color: var(--ink)')
    expect(darkRule('.workspace-task-group.contains-current .workspace-task-group-toggle > .icon-workspace {')).toContain('color: var(--ink)')
    expect(darkRule('.composer-slant-tab,')).toContain('color: var(--text)')
    expect(darkRule('.composer-menu-glyph {')).toContain('color: var(--text)')
    expect(darkRule('.inspector-tab-slot.active .inspector-tab-icon {')).toContain('color: var(--ink)')
  })

  it('keeps ordinary activity surfaces neutral instead of teal', () => {
    expect(darkRule('.message-capabilities span {')).toContain('color: var(--text)')
    expect(darkRule('.message-capabilities span {')).toContain('background: var(--surface-soft)')
    expect(darkRule('.browser-activity-pill {')).toContain('color: var(--text)')
    expect(darkRule('.browser-activity-pill {')).toContain('background: var(--surface-soft)')
  })

  it('retains color for permission and status semantics', () => {
    expect(darkRule('{')).toContain('--approval-full-access: #d99b62')
    expect(styles).not.toContain('.conversation.running time::before')
    expect(darkRule('{')).toContain('--success: #58bd86')
  })
})
