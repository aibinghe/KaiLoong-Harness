import { describe, expect, it } from 'vitest'
import {
  resolveTranscriptTurnHold,
  transcriptKeyboardScrollIntent,
} from './transcriptFollow'

describe('transcript edit position geometry', () => {
  it.each([12, 180, 420])('preserves the captured %ipx viewport offset after branch truncation', offset => {
    const plan = resolveTranscriptTurnHold({ anchorTop: 800, offset, contentBottom: 920, viewportHeight: 600, allowFollow: false })
    expect(800 - plan.scrollTop).toBe(offset)
    expect(plan.reserve).toBe(Math.max(0, plan.scrollTop + 600 - 920))
    expect(plan.mode).toBe('hold-turn')
  })

  it('consumes only trailing space while replacement output grows', () => {
    const plans = [420, 500, 650, 720].map(contentBottom => ({ contentBottom,
      ...resolveTranscriptTurnHold({ anchorTop: 300, offset: 180, contentBottom, viewportHeight: 600, allowFollow: true }),
    }))
    expect(plans.map(plan => plan.scrollTop)).toEqual([120, 120, 120, 120])
    expect(plans.map(plan => plan.reserve)).toEqual([300, 220, 70, 0])
    expect(plans.every(plan => plan.contentBottom + plan.reserve === 720)).toBe(true)
    expect(plans.every(plan => plan.mode === 'hold-turn')).toBe(true)
  })

  it('hands off continuously when replacement output exceeds the existing position', () => {
    const input = { anchorTop: 300, offset: 180, viewportHeight: 600, allowFollow: true }
    const before = resolveTranscriptTurnHold({ ...input, contentBottom: 720 })
    const after = resolveTranscriptTurnHold({ ...input, contentBottom: 721 })
    expect(before).toEqual({ scrollTop: 120, reserve: 0, mode: 'hold-turn' })
    expect(after).toEqual({ scrollTop: 121, reserve: 0, mode: 'follow-tail' })
  })

  it('does not hand off for subpixel overflow', () => {
    const input = { anchorTop: 300, offset: 180, viewportHeight: 600, allowFollow: true }
    expect(resolveTranscriptTurnHold({ ...input, contentBottom: 720.5 }).mode).toBe('hold-turn')
    expect(resolveTranscriptTurnHold({ ...input, contentBottom: 720.75 }).mode).toBe('follow-tail')
  })

  it('waits for actual response growth before following a long edited input', () => {
    const input = { anchorTop: 300, offset: 180, contentBottom: 1_500, viewportHeight: 600 }
    expect(resolveTranscriptTurnHold({ ...input, allowFollow: false }))
      .toEqual({ scrollTop: 120, reserve: 0, mode: 'hold-turn' })
    expect(resolveTranscriptTurnHold({ ...input, contentBottom: 1_520, allowFollow: true }))
      .toEqual({ scrollTop: 920, reserve: 0, mode: 'follow-tail' })
  })

  it('never adds leading space or requests negative scrolling for the first input', () => {
    expect(resolveTranscriptTurnHold({ anchorTop: 8, offset: 8, contentBottom: 100, viewportHeight: 240, allowFollow: false }))
      .toEqual({ scrollTop: 0, reserve: 140, mode: 'hold-turn' })
    expect(resolveTranscriptTurnHold({ anchorTop: 8, offset: 180, contentBottom: 100, viewportHeight: 240, allowFollow: false }).scrollTop).toBe(0)
  })

  it('preserves the captured offset when the composer or window resizes', () => {
    const input = { anchorTop: 300, offset: 180, contentBottom: 420, allowFollow: true }
    expect(resolveTranscriptTurnHold({ ...input, viewportHeight: 400 }))
      .toEqual({ scrollTop: 120, reserve: 100, mode: 'hold-turn' })
    expect(resolveTranscriptTurnHold({ ...input, viewportHeight: 800 }))
      .toEqual({ scrollTop: 120, reserve: 500, mode: 'hold-turn' })
  })

  it('keeps trailing space independent of earlier history', () => {
    const input = { anchorTop: 300, offset: 180, contentBottom: 420, viewportHeight: 600, allowFollow: true }
    const original = resolveTranscriptTurnHold(input)
    const withEarlierHistory = resolveTranscriptTurnHold({ ...input, anchorTop: 1_300, contentBottom: 1_420 })
    expect(withEarlierHistory.reserve).toBe(original.reserve)
    expect(withEarlierHistory.scrollTop - original.scrollTop).toBe(1_000)
    expect(withEarlierHistory.mode).toBe(original.mode)
  })
})

describe('transcript keyboard scroll intent', () => {
  it.each(['ArrowUp', 'PageUp', 'Home'])('recognizes %s as an immediate reading intent', key => {
    expect(transcriptKeyboardScrollIntent({ key, shiftKey: false, editable: false })).toBe('up')
  })

  it.each(['ArrowDown', 'PageDown', 'End'])('recognizes %s as movement toward the tail', key => {
    expect(transcriptKeyboardScrollIntent({ key, shiftKey: false, editable: false })).toBe('down')
  })

  it('distinguishes space paging direction', () => {
    expect(transcriptKeyboardScrollIntent({ key: ' ', shiftKey: false, editable: false })).toBe('down')
    expect(transcriptKeyboardScrollIntent({ key: ' ', shiftKey: true, editable: false })).toBe('up')
  })

  it.each(['ArrowUp', 'PageUp', 'Home', 'ArrowDown', 'PageDown', 'End', ' '])('leaves %s inside an editor to that editor', key => {
    expect(transcriptKeyboardScrollIntent({ key, shiftKey: false, editable: true })).toBeNull()
    expect(transcriptKeyboardScrollIntent({ key, shiftKey: true, editable: true })).toBeNull()
  })

  it.each(['Enter', 'Escape', 'ArrowLeft', 'a'])('does not claim %s as scrolling', key => {
    expect(transcriptKeyboardScrollIntent({ key, shiftKey: false, editable: false })).toBeNull()
  })
})
