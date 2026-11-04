/** A drop indicator exists only when dropping here would change the order. */
export function workspaceDropOrder(keys: readonly string[], source: string, target: string, after: boolean): string[] | null {
  if (source === target || !keys.includes(source) || !keys.includes(target)) return null
  const next = keys.filter(key => key !== source)
  next.splice(next.indexOf(target) + (after ? 1 : 0), 0, source)
  return next.every((key, index) => key === keys[index]) ? null : next
}
