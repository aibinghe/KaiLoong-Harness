import type { WorkbenchSnapshot } from '@fluxagent/workbench'
import { contextUsageTokenCount } from '../contextUsageRecovery'

function tokens(value: number | undefined): number {
  return Number.isFinite(value) ? Math.max(0, Number(value)) : 0
}

export function contextUsagePresentation(context: WorkbenchSnapshot['context']) {
  const used = contextUsageTokenCount(context.usage)
  const capacity = tokens(context.contextWindow)
  const known = used > 0 || context.usage.source === 'provider'
  const input = Math.min(used, tokens(context.usage.input))
  const output = Math.min(Math.max(0, used - input), tokens(context.usage.output))
  const other = Math.max(0, used - input - output)
  const remaining = Math.max(0, capacity - used)
  const percent = capacity > 0 ? used / capacity * 100 : null
  // Cache hits are a subset of input, never an extra segment in the meter.
  const cached = Math.min(input, tokens(context.usage.cached))
  const ratio = (value: number) => capacity > 0 ? Math.min(100, value / capacity * 100) : 0
  const compacting = Boolean(context.compaction && ['started', 'summarizing', 'fallback', 'committing'].includes(context.compaction.phase))
  return { used, capacity, known, input, output, other, remaining, percent, cached, compacting,
    widths: { input: ratio(input), output: ratio(output), other: ratio(other) } }
}
