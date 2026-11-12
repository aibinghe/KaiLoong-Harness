import { describe, expect, it } from 'vitest'
import { backspace, cursorPosition, deleteWordBackward, emptyEditor, home, insert, killToStart, layout, moveLeft, moveVertical } from './editorModel'

describe('editor model', () => {
  it('measures CJK and emoji by display width', () => {
    const lines = layout('你好世界abc', 5)
    expect(lines.map(line => line.text)).toEqual(['你好', '世界a', 'bc'])
    expect(cursorPosition(lines, '你好世界abc'.length)).toEqual({ row: 2, column: 2 })
    expect(cursorPosition(layout('你好', 10), 1)).toEqual({ row: 0, column: 2 })
  })

  it('edits whole graphemes', () => {
    let state = insert(emptyEditor(), '👍🏽好')
    state = backspace(state)
    expect(state.value).toBe('👍🏽')
    state = moveLeft(state)
    expect(state.cursor).toBe(0)
  })

  it('places a wrapped end-of-line cursor on the next row', () => {
    const lines = layout('abcdef', 3)
    expect(cursorPosition(lines, 3)).toEqual({ row: 1, column: 0 })
    expect(cursorPosition(lines, 6)).toEqual({ row: 2, column: 0 })
    const cjk = emptyEditor('中文中文')
    expect(cursorPosition(layout(cjk.value, 4), cjk.cursor)).toEqual({ row: 2, column: 0 })
    expect(moveVertical(cjk, 4, -1)?.cursor).toBe(2)
  })

  it('moves vertically by visual row and reports the edges', () => {
    const state = { value: 'first\nsecond', cursor: 9 }
    expect(moveVertical(state, 20, -1)?.cursor).toBe(3)
    expect(moveVertical(state, 20, 1)).toBeNull()
  })

  it('normalizes pasted line endings and deletes words', () => {
    expect(insert(emptyEditor(), 'a\r\nb').value).toBe('a\nb')
    expect(deleteWordBackward(emptyEditor('run the tests  ')).value).toBe('run the ')
    expect(killToStart({ value: 'one\ntwo', cursor: 7 }).value).toBe('one\n')
    expect(home({ value: '\nfirst', cursor: 0 }).cursor).toBe(0)
    expect(killToStart({ value: '\nfirst', cursor: 0 })).toEqual({ value: '\nfirst', cursor: 0 })
  })
})
