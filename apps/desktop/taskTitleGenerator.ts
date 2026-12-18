import type { FluxAgentConfig } from '@fluxagent/workbench'
import { getModelProviderAdapter } from '@kailoongos/models/modelProvider'
import { buildModelProtocolUrl, ModelProtocolRequestError, planModelProtocols } from '@kailoongos/models/modelProtocol'
import { runModelRequest } from '@kailoongos/models/modelRequestOrchestrator'
import { fallbackTaskTitle, isPlaceholderTaskTitle } from './conversationPolicy'

export interface TaskTitleGenerationInput {
  currentTitle: string
  prompts: string[]
}

function normalizeGeneratedTaskTitle(value: string): string {
  const jsonMatch = value.match(/\{[\s\S]*\}/)
  let title = value
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]) as { title?: unknown }
      if (typeof parsed.title === 'string') title = parsed.title
    } catch {}
  }
  return title
    .replace(/^```(?:json)?\s*|\s*```$/gi, '')
    .replace(/^(?:任务标题|标题|title)\s*[:：]\s*/i, '')
    .replace(/^[“”"'`]+|[“”"'`]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 32)
    .replace(/[，,；;：:。.!！?？\s]+$/u, '')
}

export async function generateTaskTitle(
  config: FluxAgentConfig,
  input: TaskTitleGenerationInput,
  request: typeof fetch = fetch,
): Promise<string> {
  const prompts = input.prompts.map(prompt => prompt.trim()).filter(Boolean).slice(-6)
  if (prompts.length === 0) return input.currentTitle
  const system = [
    '你是 KaiLoong Harness 的任务命名组件。',
    '根据用户最近的表达概括长期任务目标，而不是复述本轮的实现细节。',
    '如果任务目标与当前标题一致，原样返回当前标题；只有目标实质变化时才更新。',
    '首次命名必须把用户第一句话概括成清楚的任务名称。',
    '标题使用用户主要语言，中文 6-22 字，英文 3-8 个词；不要标点、引号、表情或解释。',
    '只输出 JSON：{"title":"任务名称"}。',
  ].join('\n')
  const user = `当前标题：${input.currentTitle}\n最近用户表达：\n${prompts.map((prompt, index) => `${index + 1}. ${prompt}`).join('\n')}`
  const signal = AbortSignal.timeout(15_000)
  const text = await runModelRequest({
    protocols: planModelProtocols(config.provider, config.model, config.modelCapabilities?.supportedEndpoints),
    urlFor: protocol => buildModelProtocolUrl(config.baseUrl, protocol, config.provider),
    isAborted: () => signal.aborted,
    shouldRetry: () => false,
    waitForRetry: async () => {},
    invoke: async protocol => {
      const adapter = getModelProviderAdapter(protocol)
      const prepared = adapter.prepareSummary({ config: { ...config, defaultModel: config.model }, systemPrompt: system, prompt: user,
        maxTokens: Math.min(config.maxOutputTokens || config.maxTokens || 96, 96) })
      const response = await request(prepared.url, {
        method: 'POST', headers: prepared.headers, body: JSON.stringify(prepared.body), signal, redirect: 'error',
      })
      if (!response.ok) {
        await response.body?.cancel()
        throw new ModelProtocolRequestError(`Task title request failed (${response.status})`, {
          protocol, url: prepared.url, status: response.status, kind: 'http',
        })
      }
      const raw = await response.text()
      if (raw.length > 100_000) throw new Error('Task title response is too large')
      return adapter.readSummary(raw).text
    },
  })
  const title = normalizeGeneratedTaskTitle(text)
  if (title) return title
  return isPlaceholderTaskTitle(input.currentTitle) ? fallbackTaskTitle(prompts[0]) : input.currentTitle
}
