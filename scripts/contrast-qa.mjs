/**
 * Contrast QA — WCAG AA token gate for the FluxAgent design system.
 *
 * Parses ui/tokens.css and asserts that every text-capable color token keeps
 * a ≥ 4.5:1 contrast ratio on every surface it can legally sit on, in both
 * light and dark themes. Decorative-only tokens (lines, accents) are
 * intentionally out of scope. Fails with a printable list of violations.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const tokensPath = resolve('apps/desktop/renderer/ui/tokens.css')
const source = readFileSync(tokensPath, 'utf8')

function parseTheme(block) {
  const theme = {}
  for (const match of block.matchAll(/^\s*(--[a-z-]+):\s*(#[0-9a-fA-F]{6})\s*;?\s*$/gm)) theme[match[1]] = match[2]
  return theme
}
const lightBlock = source.slice(source.indexOf(':root {'), source.indexOf('html[data-ui-font'))
const darkBlock = source.slice(source.indexOf('html[data-theme="dark"] {'), source.lastIndexOf('}') + 1)

function channel(value) {
  const scaled = value / 255
  return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4
}
function luminance(hex) {
  const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16)
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}
function ratio(foreground, background) {
  const [a, b] = [luminance(foreground), luminance(background)].sort((x, y) => y - x)
  return (a + 0.05) / (b + 0.05)
}

const TEXT_TOKENS = ['--text', '--ink', '--muted', '--muted-strong', '--faint', '--success', '--warning', '--danger']
const SURFACE_TOKENS = ['--bg', '--surface', '--surface-soft', '--surface-selected', '--surface-hover', '--settings-panel', '--settings-canvas']

const failures = []
const checked = []
for (const [name, block] of [['light', parseTheme(lightBlock)], ['dark', parseTheme(darkBlock)]]) {
  for (const text of TEXT_TOKENS) {
    for (const surface of SURFACE_TOKENS) {
      if (!block[text] || !block[surface]) continue
      const value = ratio(block[text], block[surface])
      checked.push(`${name} ${text} on ${surface}`)
      if (value < 4.5) failures.push(`${name}: ${text} (${block[text]}) on ${surface} (${block[surface]}) = ${value.toFixed(2)}:1`)
    }
  }
}

if (failures.length) {
  console.error(`Contrast QA failed (${failures.length} of ${checked.length} pairs below 4.5:1):`)
  for (const failure of failures) console.error(`  ${failure}`)
  process.exit(1)
}
console.log(`Contrast QA passed: ${checked.length} text/surface pairs ≥ 4.5:1 in light and dark themes.`)
