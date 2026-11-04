import '../apps/desktop/renderer/styles.css'
import { setLocalePreference } from '@fluxagent/i18n'
import type { WorkbenchSnapshot } from '@fluxagent/workbench'
import { createContextUsagePopover } from '../apps/desktop/renderer/contextUsagePopover'

setLocalePreference('zh-CN')
document.documentElement.dataset.cornerStyle = 'rounded'
document.documentElement.dataset.theme = 'light'
const host = document.querySelector<HTMLDivElement>('#app')!
host.innerHTML = `<div class="context-qa-shell"><header class="context-qa-title">FluxAgent <span>上下文用量</span></header><button id="context-qa-outside" type="button" class="ui-button">返回任务</button><main class="main-scroll conversation-mode context-qa-main"><div class="context-qa-answer"><strong>工作区梳理完成</strong><p>任务中的对话和模型输出会占用上下文。悬停输入框旁的圆环，可以查看当前用量。</p></div><div class="composer-card context-qa-composer"><div class="context-qa-placeholder">交代一项工作，或粘贴需要处理的内容</div><div class="context-qa-tools"><span>＋</span><span>完全访问</span><div class="context-qa-submit"><button class="composer-context" id="composer-context" type="button" data-tooltip="old tooltip"><span class="composer-context-ring" aria-hidden="true"></span></button><span>推理 开启</span><span>DeepSeek-Flash</span><span class="context-qa-send">↑</span></div></div></div></main></div>`
const style = document.createElement('style')
style.textContent = `
  .context-qa-shell{position:fixed;inset:0;overflow:hidden;background:var(--bg);color:var(--text)}
  .context-qa-title{display:flex;gap:14px;align-items:center;height:58px;padding:0 28px;border-bottom:1px solid var(--line);background:var(--surface);font-weight:600}
  .context-qa-title span{color:var(--muted);font-size:13px;font-weight:400}
  #context-qa-outside{position:absolute;right:28px;top:12px;z-index:2}
  .context-qa-main{position:absolute;inset:58px 0 0;overflow:hidden;display:block;padding:28px}
  .context-qa-answer{max-width:720px;margin:30px auto;font-size:14px;line-height:1.8}
  .context-qa-answer p{color:var(--muted);margin-top:12px}
  .context-qa-composer{position:absolute;bottom:24px;left:50%;width:min(740px,calc(100% - 48px));transform:translateX(-50%);padding:16px;background:var(--surface);border:1px solid var(--line-strong);border-radius:var(--radius-composer)}
  .context-qa-placeholder{color:var(--muted);font-size:14px;margin-bottom:22px}
  .context-qa-tools{display:flex;align-items:center;gap:14px;color:var(--muted);font-size:12px}
  .context-qa-submit{display:flex;align-items:center;gap:16px;margin-left:auto}
  .context-qa-send{display:grid;place-items:center;width:30px;height:30px;background:var(--surface-selected);border-radius:var(--radius-control);font-size:20px}
  @media(max-width:500px){.context-qa-submit{gap:8px}.context-qa-submit>span:not(:last-child){display:none}.context-qa-composer{bottom:16px;width:calc(100% - 32px)}.context-qa-answer{margin-top:4px}.context-qa-title{padding-left:16px}#context-qa-outside{right:16px}}
`
document.head.append(style)

const baseSnapshot = () => ({
  context: { usage: { input: 160_000, output: 8_000, cached: 80_000, total: 168_000, source: 'provider' }, contextWindow: 1_000_000, segments: [], compaction: null },
  runtime: { status: 'ready' },
  conversation: { id: 'context-qa-conversation', turns: [{ id: 'one', role: 'user', content: '梳理工作区' }] },
}) as unknown as WorkbenchSnapshot
let snapshot = baseSnapshot()
let calls = 0
const errors: string[] = []
let settle: { resolve(): void; reject(error: Error): void } | undefined
const anchor = host.querySelector<HTMLButtonElement>('#composer-context')!
const popover = createContextUsagePopover(host, anchor, {
  compact: () => { calls++; return new Promise<void>((resolve, reject) => { settle = { resolve, reject } }) },
  onError: error => { errors.push(String(error)) },
})
popover.update(snapshot)

Object.assign(window, { contextQa: {
  calls: () => calls,
  errors: () => errors,
  reset: () => { snapshot = baseSnapshot(); popover.update(snapshot) },
  update: (patch: Partial<WorkbenchSnapshot>) => {
    snapshot = { ...snapshot, ...patch,
      context: { ...snapshot.context, ...patch.context },
      runtime: { ...snapshot.runtime, ...patch.runtime },
      conversation: { ...snapshot.conversation, ...patch.conversation },
    }
    popover.update(snapshot)
  },
  success: () => {
    snapshot.context.usage = { input: 48_000, output: 2_000, total: 50_000, cached: 20_000, source: 'provider' }
    snapshot.context.compaction = null
    popover.update(snapshot)
    settle?.resolve()
  },
  fail: () => { settle?.reject(new Error('上下文服务暂时不可用，请重试。')) },
  close: popover.close,
  dispose: popover.dispose,
} })
