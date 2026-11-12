import { describe, expect, it, vi } from 'vitest'
import { InputDecoder, type InputKey } from './input'

function input() {
  const keys: InputKey[] = []
  const decoder = new InputDecoder(key => keys.push(key))
  return { keys, decoder }
}

describe('terminal input protocol', () => {
  it('keeps pasted commands and newlines in one edit even when markers split across chunks', () => {
    const { keys, decoder } = input()
    decoder.write('\x1b[20')
    decoder.write('0~/exit\r\n你好👩‍💻\x1b[20')
    decoder.write('1~')
    expect(keys).toEqual([{ name: 'text', text: '/exit\r\n你好👩‍💻', paste: true }])
    decoder.dispose()
  })

  it('separates Esc from fragmented arrows and recognizes modified navigation', () => {
    vi.useFakeTimers()
    try {
      const { keys, decoder } = input()
      decoder.write('\x1b')
      decoder.write('[1;3A\x1b[5~\x1b[1;5F')
      expect(keys).toMatchObject([{ name: 'up', alt: true }, { name: 'pageup' }, { name: 'end', ctrl: true }])
      decoder.write('\x1b')
      vi.advanceTimersByTime(50)
      expect(keys.at(-1)).toEqual({ name: 'escape' })
      decoder.dispose()
    } finally { vi.useRealTimers() }
  })

  it('decodes Shift+Enter and ignores terminal replies instead of typing them', () => {
    const { keys, decoder } = input()
    decoder.write('\x1b[13;2u\x1b[27;2;13~\x1b[12;45R\x1b[?2026;1$y')
    expect(keys.filter(key => key.name === 'enter')).toHaveLength(2)
    expect(keys.some(key => key.name === 'text')).toBe(false)
    decoder.dispose()
  })

  it('handles two Enter-separated prompts delivered in one stdin read without losing keys', () => {
    const { keys, decoder } = input()
    decoder.write('你好\rnext\r')
    expect(keys.map(key => key.text ?? key.name)).toEqual(['你', '好', 'enter', 'n', 'e', 'x', 't', 'enter'])
    decoder.dispose()
  })

  it('decodes wheel/click coordinates separately from text input', () => {
    const { keys, decoder } = input()
    decoder.write('\x1b[<64;10;7M\x1b[<0;4;3M\x1b[<0;4;3m')
    expect(keys).toMatchObject([{ name: 'wheelup', column: 9, row: 6 }, { name: 'click', column: 3, row: 2 }, { name: 'mouse' }])
    decoder.dispose()
  })

  it('routes Kitty control keys to the same stop and editing actions as legacy keys', () => {
    const { keys, decoder } = input()
    decoder.write('\x1b[99;5u\x1b[97;5:1u\x1b[99;5:3u')
    expect(keys).toMatchObject([{ name: 'c', ctrl: true }, { name: 'a', ctrl: true }])
    expect(keys).toHaveLength(2)
    decoder.dispose()
  })
})
