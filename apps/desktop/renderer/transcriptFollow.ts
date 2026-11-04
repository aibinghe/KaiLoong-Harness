export type TranscriptViewportMode = 'follow-tail' | 'hold-turn' | 'reading'
export type TranscriptScrollIntent = 'up' | 'down' | 'unknown'

export const TRANSCRIPT_BOTTOM_TOLERANCE = 2

/** 编辑截断历史时保留消息原来的视口位置，不为新消息指定顶部落点。 */
export function resolveTranscriptTurnHold(input: {
  anchorTop: number
  contentBottom: number
  viewportHeight: number
  offset: number
  allowFollow: boolean
}): { scrollTop: number; reserve: number; mode: 'hold-turn' | 'follow-tail' } {
  const target = Math.max(0, input.anchorTop - input.offset)
  const reserve = Math.max(0, target + input.viewportHeight - input.contentBottom)
  const follow = input.allowFollow && input.contentBottom > target + input.viewportHeight + 0.5
  return {
    scrollTop: follow ? Math.max(0, input.contentBottom - input.viewportHeight) : target,
    reserve: follow ? 0 : reserve,
    mode: follow ? 'follow-tail' : 'hold-turn',
  }
}

export function transcriptKeyboardScrollIntent(input: {
  key: string
  shiftKey: boolean
  editable: boolean
}): TranscriptScrollIntent | null {
  if (input.editable) return null
  if (['ArrowUp', 'PageUp', 'Home'].includes(input.key) || (input.key === ' ' && input.shiftKey)) return 'up'
  if (['ArrowDown', 'PageDown', 'End', ' '].includes(input.key)) return 'down'
  return null
}
