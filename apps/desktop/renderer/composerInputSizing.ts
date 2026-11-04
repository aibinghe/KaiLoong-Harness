export interface ComposerInputSize {
  height: number
  overflowY: 'hidden' | 'auto'
}

export function composerInputSize(
  contentHeight: number,
  conversationMode: boolean,
  maximumHeight = 220,
): ComposerInputSize {
  const minimumHeight = conversationMode ? 38 : 58
  const measuredHeight = Number.isFinite(contentHeight) ? Math.max(0, contentHeight) : 0
  const height = Math.min(maximumHeight, Math.max(minimumHeight, measuredHeight))
  return {
    height,
    overflowY: measuredHeight > maximumHeight ? 'auto' : 'hidden',
  }
}
