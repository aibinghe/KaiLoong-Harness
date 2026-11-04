import { describe, expect, it } from 'vitest'
import { getLocalePreference, setLocalePreference } from '@fluxagent/i18n'
import { visualizationDocument } from './visualization'

describe('offline visualization document', () => {
  it('puts the restrictive CSP before any generated markup', () => {
    const result = visualizationDocument('<meta http-equiv="Content-Security-Policy" content="default-src *"><script>fetch("https://example.com")</script>', 'html')
    expect(result.indexOf("default-src 'none'")).toBeLessThan(result.indexOf('default-src *'))
    for (const policy of ["connect-src 'none'", "frame-src 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'none'"]) expect(result).toContain(policy)
    expect(result).not.toContain('allow-same-origin')
  })
  it.each([['en', 'Diagram'], ['zh-CN', '图示']] as const)('preserves isolated scripts and SVG with a localized %s label', (locale, label) => {
    const previousLocale = getLocalePreference()
    setLocalePreference(locale)
    try {
      expect(visualizationDocument('<svg viewBox="0 0 100 100"><text>来源</text></svg>', 'svg')).toContain(`<main aria-label="${label}"><svg`)
      expect(visualizationDocument('<script>document.body.dataset.ready="yes"</script>', 'html')).toContain('dataset.ready="yes"')
    } finally { setLocalePreference(previousLocale) }
  })
})
