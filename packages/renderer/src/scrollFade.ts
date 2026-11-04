export function scrollFadeEdges(
  dimensions: Pick<HTMLElement, 'scrollHeight' | 'scrollTop' | 'clientHeight'>,
): { top: boolean; bottom: boolean } {
  if (!(dimensions.scrollHeight > dimensions.clientHeight + 1)) return { top: false, bottom: false }
  return {
    top: dimensions.scrollTop > 1,
    bottom: dimensions.scrollHeight - dimensions.scrollTop - dimensions.clientHeight > 1,
  }
}
