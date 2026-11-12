import type { ApprovalPolicy } from '@fluxos/contracts/agentTypes'
import { t } from './i18n'
import { isModelConfigured, type HostEvent, type TerminalHost } from './host/terminalHost'
import type { RunSettlement } from './host/conversationSession'

export type OutputFormat = 'text' | 'json'

export interface HeadlessOptions {
  host: TerminalHost
  prompt: string
  format: OutputFormat
  continueLatest: boolean
  approval?: ApprovalPolicy
  stdout: { write(text: string): unknown }
  stderr: { write(text: string): unknown }
  /** Resolves when the caller wants the run stopped (for example on SIGINT). */
  interrupted?: Promise<void>
}

const NO_ANSWER = 'The user is not available in this non-interactive run. Continue without this answer, or explain what is needed.'

/** One prompt, no terminal UI: only the final answer reaches stdout; approvals cannot be granted interactively. */
export async function runHeadless(options: HeadlessOptions): Promise<number> {
  const { host, stdout, stderr } = options
  if (!isModelConfigured(host.config)) {
    stderr.write(`${t('print.notConfigured')}\n`)
    return 1
  }
  if (options.continueLatest) await host.continueLatest()
  if (options.approval) host.setApprovalPolicy(options.approval)
  const startedAt = Date.now()
  const settled = new Promise<RunSettlement>(resolve => {
    host.subscribe((event: HostEvent) => {
      if (event.type === 'run' && event.status === 'settled') resolve(event.settlement ?? { outcome: 'completed' })
      if (event.type !== 'agent' || event.event.type !== 'ask:user' || !event.event.requestId) return
      const request = event.event
      const permission = request.options?.includes('deny') ?? false
      if (permission) stderr.write(`${t('print.denied', { subject: request.command || request.path || request.toolName || request.question })}\n`)
      // The coordinator registers the request before announcing it; answer after this dispatch completes.
      setImmediate(() => host.respond(request.requestId!, permission ? 'deny' : NO_ANSWER))
    })
  })
  void options.interrupted?.then(() => host.stop())
  host.submit(options.prompt)
  const settlement = await settled
  const result = host.turns().findLast(turn => turn.role === 'assistant' && turn.content.trim())?.content.trim() ?? ''
  if (options.format === 'json') {
    stdout.write(`${JSON.stringify({
      type: 'result',
      outcome: settlement.outcome,
      result,
      conversationId: host.conversationId,
      model: host.status().model,
      usage: host.usage(),
      durationMs: Date.now() - startedAt,
      ...(settlement.error ? { error: settlement.error } : {}),
    })}\n`)
  } else {
    if (result) stdout.write(`${result}\n`)
    if (settlement.outcome !== 'completed') stderr.write(`${settlement.error ? t('run.failed', { message: settlement.error }) : t('run.stopped')}\n`)
  }
  return settlement.outcome === 'completed' ? 0 : 1
}
