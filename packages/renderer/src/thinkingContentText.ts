import { stripTextToolCallMarkup } from '@kailoongos/contracts/toolCallMarkup'

export function normalizeThinkingContent(source: string): string {
  return stripTextToolCallMarkup(source, { stripIncomplete: true })
    .replace(/<\s*tool_retry_hint\b[^>]*>[\s\S]*?(?:<\s*\/\s*tool_retry_hint\s*>|$)/gi, '')
    .replace(/<\s*(runtime_context|additional_instructions|recent_files)\b[^>]*>[\s\S]*?(?:<\s*\/\s*\1\s*>|$)/gi, '')
    .replace(/^[\t ]*```[^\n]*$/gm, '')
    .replace(/```(?:[a-z0-9_+-]+)?/gi, '')
    .split(/\r?\n/)
    .filter(line => !isProtocolNoiseLine(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function isProtocolNoiseLine(line: string): boolean {
  const value = line.trim()
  if (!value) return false
  if (/^<\/?(?:tool_retry_hint|tool_calls|invoke|parameter|runtime_context|additional_instructions|recent_files)\b/i.test(value)) return true
  if (/^(?:row\d+|col\d+)\s*:/i.test(value) && value.length > 56) return true
  if (value.length < 64) return false
  const protocolCharacters = value.match(/[A-Z0-9_.:<>-]/g)?.length || 0
  const repeatedRuns = value.match(/([A-Z.<>_-])\1{3,}/g)?.length || 0
  return repeatedRuns >= 2 && protocolCharacters / value.length > .42
}
