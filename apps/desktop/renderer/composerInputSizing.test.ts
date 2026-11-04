import { describe, expect, it } from 'vitest'
import { composerInputSize } from './composerInputSizing'

describe('composer input sizing', () => {
  it('keeps an empty welcome composer at its taller minimum', () => {
    expect(composerInputSize(0, false)).toEqual({ height: 58, overflowY: 'hidden' })
  })

  it('uses the conversation minimum while allowing short content to grow', () => {
    expect(composerInputSize(96, true)).toEqual({ height: 96, overflowY: 'hidden' })
  })

  it('caps long content and enables scrolling only past the cap', () => {
    expect(composerInputSize(221, true)).toEqual({ height: 220, overflowY: 'auto' })
  })

  it('falls back to the minimum for invalid measurements', () => {
    expect(composerInputSize(Number.NaN, true)).toEqual({ height: 38, overflowY: 'hidden' })
  })
})
