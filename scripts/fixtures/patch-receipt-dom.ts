import type { PatchReceipt } from '@kailoongos/contracts/toolResultData'
import type { ToolResult } from '@kailoongos/contracts/agentTypes'
import { createToolResultView } from '@fluxagent/renderer/toolResultView'

export function runPatchReceiptChecks() {
  let checks = 0
  const assert = (condition: unknown, message: string) => { checks += 1; if (!condition) throw new Error(message) }
  const call = { id: 'patch', name: 'apply_patch', arguments: {} }
  const effect = (displayPath: string, action: 'write' | 'delete' = 'write') => ({ operationIndex: 0, path: `/fixture/${displayPath}`, displayPath, action })
  const receipt: PatchReceipt = {
    kind: 'patch', status: 'partial', committed: [effect('destination.ts')],
    pending: [effect('later.ts')], unknown: [effect('<img src=x onerror=alert(1)>', 'delete')],
    failure: { stage: 'move_cleanup', message: 'fixture acknowledgement lost' },
  }
  const options = { renderMarkdown: (host: HTMLElement, text: string) => { host.textContent = text }, renderDiffPreview: () => {} }
  const result: ToolResult = { toolCallId: call.id, name: call.name, isError: true, output: 'Generic error text without path facts', data: receipt }
  const view = createToolResultView(call, result, options)
  document.body.append(view)
  assert(view.dataset.patchStatus === 'partial', 'typed partial status missing')
  assert(view.textContent?.includes('部分修改已提交'), 'partial label missing')
  assert(view.textContent?.includes('删除移动源文件'), 'failure phase missing')
  assert(view.textContent?.includes('结果未知 1 项'), 'unknown count missing')
  assert(view.querySelector('[data-patch-effects="committed"]')?.textContent?.includes('destination.ts'), 'committed destination missing')
  assert(view.querySelector('[data-patch-effects="pending"]')?.textContent?.includes('later.ts'), 'pending path missing')
  assert(view.querySelector('[data-patch-effects="unknown"]')?.textContent?.includes('<img src=x onerror=alert(1)>'), 'literal unknown path missing')
  assert(!view.querySelector('img'), 'path was interpreted as HTML')
  const interrupted = createToolResultView(call, { ...result, interruption: { kind: 'stop', resumable: false }, errorKind: 'abort' }, options)
  assert(interrupted.textContent?.includes('操作已停止'), 'interruption missing')
  assert(interrupted.textContent?.includes('部分修改已提交'), 'interruption hid committed effects')
  const unknown = createToolResultView(call, { ...result, data: { ...receipt, status: 'unknown', committed: [] } }, options)
  assert(unknown.textContent?.includes('修改结果未确认'), 'unknown incorrectly shown as complete')
  assert(!unknown.querySelector('[data-patch-effects="committed"]'), 'unknown invented committed effects')
  return { passed: true, checks, layer: 'real Electron DOM with source renderer bundle; not an installed app' }
}
