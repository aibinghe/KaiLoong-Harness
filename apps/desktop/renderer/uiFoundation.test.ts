import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { searchSettings } from './settingsCatalog'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
describe('renderer style ownership', () => {
  
  
  it('does not apply geometry to all widgets or force a viewport width', () => {
    expect(read('./styles.css')).not.toMatch(/\*[^{}]*\{[^{}]*border-radius:[^{}]*!important/)
    expect(read('./styles.css')).not.toMatch(/(?:^|\n)svg\s*\{/)
    expect(read('./settingsCenter.css')).not.toMatch(/\.preferences-content\s+(?:button|input|select|textarea)\s*\{/)
    expect(read('./ui/base.css')).not.toContain('min-width: 1040px')
    expect(read('./styles.css')).not.toMatch(/(?:^|\n)\s*body\s*\{[^}]*min-width:\s*[1-9]/)
  })
  it('does not connect local-profile pages, menus or archive wizards', () => {
    expect(read('./settingsCenter.ts')).not.toMatch(/createProfileCenter|createProfileExportWizard|createProfileImportWizard/)
    expect(searchSettings('本机资料')).toEqual([])
    expect(read('./profileMenu.ts')).not.toContain("row('data'")
  })
})
