import { describe, expect, it } from 'vitest'
import { fallbackTaskTitle, taskDisplayTitle } from './conversationPolicy'

describe('desktop conversation title policy', () => {
  it('derives a readable title from an ordinary prompt', () => {
    expect(fallbackTaskTitle('请帮我整理项目结构。然后运行检查')).toBe('整理项目结构')
  })
  it('preserves an explicit custom title', () => {
    expect(taskDisplayTitle({ title: '我的项目', turnCount: 2, titleSource: 'custom' })).toBe('我的项目')
  })
})
