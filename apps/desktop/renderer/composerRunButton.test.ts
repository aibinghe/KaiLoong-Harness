import { getLocalePreference, setLocalePreference } from '@fluxagent/i18n'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { presentComposerRunButton } from './composerRunButton'

// These presentation fixtures assert the Chinese catalog explicitly.
const previousLocale = getLocalePreference()
beforeAll(() => { setLocalePreference('zh-CN') })
afterAll(() => { setLocalePreference(previousLocale) })

describe('composer run button presentation', () => {
  it('keeps send, pause and resume behavior identical in English', () => {
    setLocalePreference('en')
    try {
      const input = { runtimeStatus: 'ready' as const, submissionPending: false, hasDraftInput: false, interactionLocked: false }
      expect(presentComposerRunButton(input)).toEqual({ action: 'send', disabled: true, icon: 'sendUp', title: 'Enter a message to send' })
      expect(presentComposerRunButton({ ...input, hasDraftInput: true })).toEqual({ action: 'send', disabled: false, icon: 'sendUp', title: 'Send' })
      expect(presentComposerRunButton({ ...input, runtimeStatus: 'running' })).toEqual({ action: 'pause', disabled: false, icon: 'pauseBlock', title: 'Pause the current task' })
      expect(presentComposerRunButton({ ...input, runtimeStatus: 'paused' })).toEqual({ action: 'resume', disabled: false, icon: 'play', title: 'Resume the current task' })
    } finally { setLocalePreference('zh-CN') }
  })

  it('disables the send action when the draft is empty', () => {
    expect(presentComposerRunButton({
      runtimeStatus: 'ready',
      submissionPending: false,
      hasDraftInput: false,
      interactionLocked: false,
    })).toEqual({
      action: 'send',
      disabled: true,
      icon: 'sendUp',
      title: '输入内容后发送',
    })
  })

  it('enables the send action for text or attachments', () => {
    expect(presentComposerRunButton({
      runtimeStatus: 'ready',
      submissionPending: false,
      hasDraftInput: true,
      interactionLocked: false,
    })).toMatchObject({ action: 'send', disabled: false, icon: 'sendUp' })
  })

  it('keeps pause dominant while a task is starting or running', () => {
    expect(presentComposerRunButton({
      runtimeStatus: 'ready',
      submissionPending: true,
      hasDraftInput: false,
      interactionLocked: false,
    })).toMatchObject({ action: 'pause', disabled: false, icon: 'pauseBlock' })
    expect(presentComposerRunButton({
      runtimeStatus: 'running',
      submissionPending: false,
      hasDraftInput: true,
      interactionLocked: false,
    })).toMatchObject({ action: 'pause', disabled: false, icon: 'pauseBlock' })
  })

  it('offers resume after the task is paused', () => {
    expect(presentComposerRunButton({
      runtimeStatus: 'paused',
      submissionPending: false,
      hasDraftInput: true,
      interactionLocked: false,
    })).toEqual({
      action: 'resume',
      disabled: false,
      icon: 'play',
      title: '继续当前任务',
    })
  })

  it('treats an awaiting-action task as a reply composer', () => {
    expect(presentComposerRunButton({
      runtimeStatus: 'awaiting-action',
      submissionPending: false,
      hasDraftInput: false,
      interactionLocked: false,
    })).toMatchObject({ action: 'send', disabled: true })
    expect(presentComposerRunButton({
      runtimeStatus: 'awaiting-action',
      submissionPending: false,
      hasDraftInput: true,
      interactionLocked: false,
    })).toMatchObject({ action: 'send', disabled: false })
  })
})
