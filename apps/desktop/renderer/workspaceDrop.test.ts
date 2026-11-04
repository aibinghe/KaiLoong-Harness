import { describe, expect, it } from 'vitest'
import { workspaceDropOrder } from './workspaceDrop'

describe('workspace drop boundaries', () => {
  const keys = ['a', 'b', 'c']
  it('does not preview a move until an adjacent workspace midpoint is crossed', () => {
    expect(workspaceDropOrder(keys, 'a', 'b', false)).toBeNull()
    expect(workspaceDropOrder(keys, 'a', 'b', true)).toEqual(['b', 'a', 'c'])
    expect(workspaceDropOrder(keys, 'b', 'a', true)).toBeNull()
    expect(workspaceDropOrder(keys, 'b', 'a', false)).toEqual(['b', 'a', 'c'])
  })
  it('ignores the source row and unknown rows', () => {
    expect(workspaceDropOrder(keys, 'a', 'a', true)).toBeNull()
    expect(workspaceDropOrder(keys, 'missing', 'b', false)).toBeNull()
    expect(workspaceDropOrder(keys, 'a', 'missing', false)).toBeNull()
  })
  it('resolves non-adjacent moves in both directions', () => {
    expect(workspaceDropOrder(keys, 'a', 'c', false)).toEqual(['b', 'a', 'c'])
    expect(workspaceDropOrder(keys, 'c', 'a', false)).toEqual(['c', 'a', 'b'])
  })
})
