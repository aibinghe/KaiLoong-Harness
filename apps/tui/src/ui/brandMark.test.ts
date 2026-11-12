import { describe, expect, it } from 'vitest'
import { displayWidth } from '../terminal/index'
import { brandMark, FLUX_MARK_COMPACT, FLUX_MARK_TIGHT, type BrandMarkVariant } from './brandMark'

const variants = [
  ['compact', FLUX_MARK_COMPACT],
  ['tight', FLUX_MARK_TIGHT],
] as const

describe('FluxAgent terminal ribbon mark', () => {
  it.each(variants)('keeps exact cells and immutable deterministic geometry for %s', (variant, mark) => {
    const first = brandMark({ variant })
    expect(first).toBe(mark.rows)
    expect(brandMark({ variant })).toBe(first)
    expect(first).toHaveLength(mark.height)
    expect(first.every(row => displayWidth(row) === mark.width)).toBe(true)
    expect(Object.isFrozen(mark)).toBe(true)
    expect(Object.isFrozen(first)).toBe(true)
    expect(first.join('')).toMatch(/^[ \u2801-\u28ff]+$/u)
    expect(first.some(row => row.trim())).toBe(true)
  })

  it.each(variants)('omits a %s mark when its complete geometry cannot fit', (variant, mark) => {
    expect(brandMark({ variant, maxColumns: mark.width - 1, maxRows: mark.height })).toEqual([])
    expect(brandMark({ variant, maxColumns: mark.width, maxRows: mark.height - 1 })).toEqual([])
    expect(brandMark({ variant, maxColumns: mark.width, maxRows: mark.height })).toBe(mark.rows)
  })

  it('does not render partial logos for invalid or empty viewport bounds', () => {
    for (const variant of ['compact', 'tight'] satisfies BrandMarkVariant[]) {
      for (const limit of [0, -1, NaN]) {
        expect(brandMark({ variant, maxColumns: limit })).toEqual([])
        expect(brandMark({ variant, maxRows: limit })).toEqual([])
      }
    }
  })
})
