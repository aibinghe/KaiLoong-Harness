import { fluxBotAvatar } from './fluxBotAvatar'
import { createTaskExecutionFlowRenderer as createRenderer, type TaskExecutionFlowOptions } from '@fluxagent/renderer/taskExecutionFlow'
export { createFallbackLinearMessage } from '@fluxagent/renderer/taskExecutionFlow'
let identitySequence = 0
export function createTaskExecutionFlowRenderer(host: HTMLElement, options: TaskExecutionFlowOptions) {
  return createRenderer(host, {
    ...options,
    createAgentIdentity: () => {
      const brand = document.createElement('span')
      brand.className = 'execution-agent-brand'
      brand.innerHTML = fluxBotAvatar(`execution-agent-${++identitySequence}`)
      brand.append(document.createTextNode('FluxAgent'))
      return brand
    },
  })
}
