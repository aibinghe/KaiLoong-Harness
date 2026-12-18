import '../../apps/desktop/renderer/styles.css'
import { createFileIcon } from '../../apps/desktop/renderer/fileIcons'
import { createTaskExecutionFlowRenderer } from '../../packages/renderer/src/taskExecutionFlow'
import { setLocalePreference } from '@fluxagent/i18n'
import type { TaskFlowNode, TaskFlowProjectionState } from '@fluxagent/presentation'
import type { ToolCall, ToolResult } from '@kailoongos/contracts/agentTypes'

type Target = 'stage' | 'search' | 'secondSearch' | 'raw' | 'thought'
const at = 1_800_000_000_000
const thoughtMarker = 'reasoning-original-end-marker'
let host: HTMLElement
let state: TaskFlowProjectionState
let renderer: ReturnType<typeof createTaskExecutionFlowRenderer>
let openedResource: unknown
const recordings = new Map<number, Promise<ReturnType<typeof measure>[]>>()
let recordingId = 0
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
export const settle = async () => { await new Promise(resolve => setTimeout(resolve, 280)); await frame() }

export async function mountMotionScene(width = 900) {
  setLocalePreference('zh-CN')
  document.body.replaceChildren()
  const main = document.createElement('main')
  main.className = 'main-scroll conversation-mode motion-scene'
  host = document.createElement('div')
  host.className = 'transcript'
  host.style.maxWidth = `${width}px`
  main.append(host); document.body.append(main)
  const nodes: TaskFlowNode[] = []
  const tools = new Map<string, { call: ToolCall; result: ToolResult }>()
  const add = (id: string, name: string, path: string, resources: NonNullable<ToolResult['retrieval']>['resources']) => {
    tools.set(id, { call: { id, name, arguments: { path } }, result: { toolCallId: id, name,
      output: `Captured ${id} output with original information.\n`.repeat(24), isError: false,
      retrieval: { operation: name, scope: path, resources, total: resources.length, totalIsExact: true, truncated: false } } })
    nodes.push({ id, kind: 'tool', content: name, toolName: name, callId: id, ordinal: nodes.length, phase: 'execution',
      status: 'completed', settled: true, createdAt: at, updatedAt: at + 1 })
  }
  add('read-0', 'read_file', 'FluxAgent/package.json', [{ path: 'FluxAgent/package.json', kind: 'file', state: 'read', line: 1, endLine: 40 }])
  add('read-1', 'read_file', 'FluxAgent/README.md', [{ path: 'FluxAgent/README.md', kind: 'file', state: 'read', line: 1, endLine: 100 }])
  for (let index = 0; index < 3; index++) {
    const path = `src/components-${index}`
    add(`list-${index}`, 'list_directory', path, Array.from({ length: 30 }, (_, item) => ({
      path: `${path}/component-${String(item + 1).padStart(2, '0')}`, kind: 'directory' as const, state: 'found' as const,
    })))
  }
  for (let index = 0; index < 2; index++) {
    const path = `src/search-${index}`
    add(`search-${index}`, 'search_content', path, Array.from({ length: 30 }, (_, item) => ({
      path: `${path}/match-${item + 1}.ts`, kind: 'file' as const, state: 'matched' as const,
    })))
  }
  nodes.push({ id: 'thought', kind: 'thinking', content: 'Checking the captured source and lifecycle.\n\n'.repeat(25) + thoughtMarker,
    ordinal: nodes.length, phase: 'reasoning', status: 'running', settled: false, createdAt: at, updatedAt: at + 1 })
  state = { conversationId: 'motion-qa', source: 'work', revision: 1, lastSeq: nodes.length,
    sequenceGaps: [], order: nodes.map(node => node.id), nodes: Object.fromEntries(nodes.map(node => [node.id, node])) }
  openedResource = undefined
  renderer = createTaskExecutionFlowRenderer(host, { createInput: () => null, createAnswer: () => null,
    resolveTool: node => ({ ...tools.get(node.id)!, createResourceIcon: createFileIcon, onOpenResource: resource => { openedResource = resource } }) })
  renderer.render(state)
  await document.fonts.ready; await document.fonts.load('24px FluxAgentSeti'); await frame(); await frame()
  return { stage: measure('stage'), thought: measure('thought'), reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches }
}

function element(target: Target): HTMLElement {
  const stage = host.querySelector<HTMLElement>('.execution-stage')!
  if (target === 'stage') return stage
  if (target === 'thought') return host.querySelector<HTMLElement>('.execution-thought')!
  if (target === 'raw') return stage.querySelector<HTMLElement>('.execution-retrieval-raw-details')!
  return stage.querySelectorAll<HTMLElement>('.execution-retrieval-details')[target === 'secondSearch' ? 1 : 0]
}

export function click(target: Target) {
  const root = element(target)
  if (!root) throw new Error(`Missing ${target}`)
  root.querySelector<HTMLElement>(target === 'stage' || target === 'thought' ? ':scope > button' : ':scope > summary')!.click()
  return measure(target)
}

export function measure(target: Target) {
  const root = element(target)
  if (!root) throw new Error(`Missing ${target}`)
  const box = root.getBoundingClientRect()
  const trigger = root.querySelector<HTMLElement>(target === 'stage' || target === 'thought' ? ':scope > button' : ':scope > summary')!
  const body = target === 'stage' ? root.querySelector('.execution-disclosure-inner') : target === 'thought' ? root.querySelector('.execution-thought-body')
    : target === 'raw' ? root.querySelector('.execution-retrieval-raw-content') : root.querySelector('.execution-resource-page-body')
  const text = body?.textContent || ''
  return { time: performance.now(), target, height: box.height, width: box.width, top: box.top, left: box.left,
    triggerHeight: trigger.getBoundingClientRect().height, bodyChildren: body?.childNodes.length || 0, textLength: text.length,
    originalThought: text.includes(thoughtMarker), streamedThought: text.includes('reasoning-streamed-end-marker'),
    mountedRows: root.querySelectorAll('.execution-resource-page-body [data-resource-path]').length,
    stageMountedRows: host.querySelectorAll('.execution-resource-page-body [data-resource-path]').length,
    open: target === 'stage' || target === 'thought' ? trigger.getAttribute('aria-expanded') === 'true' : (root as HTMLDetailsElement).open,
    documentWidth: document.documentElement.scrollWidth, viewport: innerWidth,
    animations: root.getAnimations({ subtree: true }).filter(animation => animation.playState === 'running').length }
}

export function measureReadRecords() {
  const entries = [...host.querySelectorAll<HTMLElement>('.execution-compact-resource')].map(row => row.closest('.execution-stage-entry')!)
  return { rows: entries.length, nestedDisclosures: entries.reduce((sum, entry) => sum + entry.querySelectorAll('details, summary, pre, [aria-expanded]').length, 0),
    heights: entries.map(entry => entry.getBoundingClientRect().height), content: entries.map(entry => entry.innerHTML) }
}

export function openReadFilename() {
  host.querySelector<HTMLButtonElement>('.execution-compact-resource .execution-resource-link')!.click()
  return openedResource
}

/** Samples physical layout each compositor frame. Assertions never inspect the
 * animation engine, class names for phases, inline heights or CSS keyframes. */
export function beginMotion(target: Target, toggles = [0], duration = 460) {
  const id = ++recordingId
  const start = performance.now()
  const samples = [measure(target)]
  for (const delay of toggles) {
    if (!delay) click(target)
    else setTimeout(() => click(target), delay)
  }
  recordings.set(id, new Promise(resolve => {
    const sample = () => {
      samples.push(measure(target))
      if (performance.now() - start >= duration) resolve(samples)
      else requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  }))
  return id
}

export async function finishMotion(id: number) {
  const samples = await recordings.get(id)
  recordings.delete(id)
  return samples
}

export function streamThought() {
  const thought = state.nodes.thought
  const updated = { ...thought, content: thought.content + '\n\nreasoning-streamed-end-marker', updatedAt: thought.updatedAt + 1000 }
  state = { ...state, revision: state.revision + 1, lastSeq: state.lastSeq + 1, nodes: { ...state.nodes, thought: updated } }
  renderer.render(state)
  return measure('thought')
}
