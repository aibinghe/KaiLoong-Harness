import {
  backspace, deleteForward, deleteWordBackward, end, home, insert, killToEnd, killToStart,
  moveLeft, moveRight, moveVertical, type EditorState,
} from './editorModel'
import type { InputKey } from './input'
import { sanitizeTerminalText } from './toolPresentation'

/** Editing only: submission and history belong to the active form/controller. */
export function editInput(state: EditorState, key: InputKey, width: number, multiline = false): EditorState {
  if (key.paste) {
    const text = sanitizeTerminalText(key.text ?? '')
    return insert(state, multiline ? text : text.replace(/\s*\n\s*/g, ' '))
  }
  if (key.name === 'enter' && (key.shift || key.alt) && multiline || key.ctrl && key.name === 'j' && multiline) return insert(state, '\n')
  if (key.name === 'left') return key.ctrl || key.alt ? home(state) : moveLeft(state)
  if (key.name === 'right') return key.ctrl || key.alt ? end(state) : moveRight(state)
  if (key.name === 'up' || key.name === 'down') return moveVertical(state, width, key.name === 'up' ? -1 : 1) ?? state
  if (key.name === 'home' || key.ctrl && key.name === 'a') return home(state)
  if (key.name === 'end' || key.ctrl && key.name === 'e') return end(state)
  if (key.name === 'backspace') return key.alt ? deleteWordBackward(state) : backspace(state)
  if (key.name === 'delete') return deleteForward(state)
  if (key.ctrl && key.name === 'u') return killToStart(state)
  if (key.ctrl && key.name === 'k') return killToEnd(state)
  if (key.ctrl && key.name === 'w') return deleteWordBackward(state)
  if (key.name === 'text' && key.text && !key.ctrl && !key.alt) return insert(state, multiline ? key.text : key.text.replace(/\n/g, ' '))
  return state
}
