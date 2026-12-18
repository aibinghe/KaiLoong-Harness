import '../../apps/desktop/renderer/styles.css'
import { createFileIcon } from '../../apps/desktop/renderer/fileIcons'
import { createTaskExecutionFlowRenderer } from '../../packages/renderer/src/taskExecutionFlow'
import { getLocale, setLocalePreference, t, type Locale } from '@fluxagent/i18n'
import type { TaskFlowNode, TaskFlowProjectionState } from '@fluxagent/presentation'
import type { ToolCall, ToolResult } from '@kailoongos/contracts/agentTypes'

const at = 1_800_000_000_000
let stage: HTMLElement
let checks: string[]
const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
const rect = (element: Element) => {
  const value = element.getBoundingClientRect()
  return { left: value.left, top: value.top, right: value.right, bottom: value.bottom, width: value.width, height: value.height }
}
function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message)
  checks.push(message)
}
const directoryRecords = () => [...stage.querySelectorAll<HTMLElement>('.execution-directory-record')]

/** A real execution stage matching the reported density: two file reads and
 * five directory operations, each of which captured thirty directory entries.
 */
export async function mountDensityScene(locale: Locale, railWidth = 900) {
  setLocalePreference(locale)
  checks = []
  document.body.replaceChildren()
  const main = document.createElement('main')
  main.className = 'main-scroll conversation-mode density-scene'
  const host = document.createElement('div')
  host.className = 'transcript'
  host.style.maxWidth = `${railWidth}px`
  main.append(host); document.body.append(main)
  const tools = new Map<string, { call: ToolCall; result: ToolResult }>()
  const nodes: TaskFlowNode[] = []
  const add = (id: string, name: string, path: string, resources: NonNullable<ToolResult['retrieval']>['resources']) => {
    tools.set(id, { call: { id, name, arguments: { path } }, result: { toolCallId: id, name,
      output: name === 'read_file' ? 'Captured file text remains available on request.\n'.repeat(30) : '', isError: false,
      retrieval: { operation: name, scope: path, resources, total: resources.length, totalIsExact: true, truncated: false } } })
    nodes.push({ id, kind: 'tool', content: name, toolName: name, callId: id, ordinal: nodes.length, phase: 'execution',
      status: 'completed', settled: true, createdAt: at, updatedAt: at + 1 })
  }
  add('read-package', 'read_file', 'FluxAgent/package.json', [{ path: 'FluxAgent/package.json', kind: 'file', state: 'read', line: 1, endLine: 40 }])
  add('read-readme', 'read_file', 'FluxAgent/README.md', [{ path: 'FluxAgent/README.md', kind: 'file', state: 'read', line: 1, endLine: 100 }])
  for (const [index, path] of ['src/components', 'src/shared', 'apps/desktop', 'packages/renderer', 'scripts'].entries()) {
    add(`list-${index}`, 'list_directory', path, Array.from({ length: 30 }, (_, item) => ({
      path: `${path}/component-${String(item + 1).padStart(2, '0')}`, kind: 'directory' as const, state: 'found' as const,
    })))
  }
  const renderer = createTaskExecutionFlowRenderer(host, { createInput: () => null, createAnswer: () => null,
    resolveTool: node => ({ ...tools.get(node.id)!, createResourceIcon: createFileIcon, onOpenResource: () => {} }) })
  const state: TaskFlowProjectionState = { conversationId: `density-${locale}`, source: 'work', revision: 1, lastSeq: 7,
    sequenceGaps: [], order: nodes.map(node => node.id), nodes: Object.fromEntries(nodes.map(node => [node.id, node])) }
  renderer.render(state)
  stage = host.querySelector<HTMLElement>('.execution-stage')!
  stage.querySelector<HTMLButtonElement>(':scope > button')!.click()
  await document.fonts.ready
  await document.fonts.load('24px FluxAgentSeti')
  await new Promise(resolve => setTimeout(resolve, 240))
  assert(getLocale() === locale && document.documentElement.lang === locale, 'explicit locale applied')
  assert(stage.querySelectorAll('.execution-stage-entry').length === 7, 'stage expands to exactly seven operation rows')
  assert(directoryRecords().length === 5, 'five directory operations are static records')
  assert(directoryRecords().every(record => record.querySelector('.execution-operation-label')?.textContent === t('activity.tool.list_directory')
    && !!record.querySelector('.execution-operation-subject')?.textContent && !!record.title), 'directory records retain localized labels, basenames and full-path tooltips')
  assert(directoryRecords().every(record => !record.closest('.execution-stage-entry')!.querySelector('details, summary, button, [aria-expanded], .execution-resource-page-body, [data-resource-page], pre')),
    'directory records contain no disclosure, captured results, raw output or pagination')
  assert(!stage.querySelector('.execution-resource-parent, .execution-resource-lines'), 'operation rows contain no parent path or line metadata')
  assert([...stage.querySelectorAll<HTMLElement>('.execution-stage-entry')].every(entry => entry.getBoundingClientRect().height >= 24 && entry.getBoundingClientRect().height <= 28), 'all seven default operations fit one short 24–28px row')
  assert(stage.querySelectorAll('.execution-stage-entry > .execution-entry-header').length === 0, 'operations have no duplicate title rows')
  assert(stage.querySelectorAll('.execution-compact-resource').length === 2, 'both read operations remain direct static filename rows')
  assert(!stage.querySelector('details, summary, pre, [data-resource-page], .execution-retrieval-raw-content'),
    'file and directory records have no second-level disclosure, raw output or result pager')
  assert(stage.querySelectorAll('.execution-resource-page-body [data-resource-path]').length === 0, 'expanded stage mounts no captured directory entries')
  return measureDensityScene()
}

export async function checkStaticDirectoryRecords() {
  const records = directoryRecords()
  const before = records.map(record => ({ html: record.outerHTML, height: record.getBoundingClientRect().height,
    entry: record.closest('.execution-stage-entry')!.innerHTML }))
  for (const record of records) record.click()
  await frame(); await frame()
  assert(records.every((record, index) => record.outerHTML === before[index].html
    && record.closest('.execution-stage-entry')!.innerHTML === before[index].entry
    && record.getBoundingClientRect().height === before[index].height), 'clicking every directory leaves its static text, height and entry content unchanged')
  assert(!stage.querySelector('details, summary, pre, .execution-resource-page-body [data-resource-path], [data-resource-page]'),
    'directory clicks introduce no file or directory disclosure, raw text, result row or resource pager')
  assert(stage.querySelectorAll('.execution-stage-entry').length === 7, 'directory clicks retain exactly seven short operation rows')
  return measureDensityScene()
}

export function measureDensityScene() {
  const resource = stage.querySelector<HTMLButtonElement>('.execution-resource-link')!
  const icon = resource.querySelector<HTMLElement>('[data-file-icon]')!
  const filename = resource.querySelector<HTMLElement>('.execution-resource-filename')!
  const stageRect = rect(stage)
  const metadata = stage.querySelectorAll('.execution-resource-parent, .execution-resource-lines').length
  const overflow = [...stage.querySelectorAll<HTMLElement>('*')].filter(element => {
    const box = element.getBoundingClientRect()
    return box.width > 0 && box.right > stageRect.right + .5
  }).map(element => ({ className: element.className, rect: rect(element) }))
  return { locale: getLocale(), checks: [...checks], label: stage.querySelector('.execution-stage-summary')?.textContent,
    expectedReadLabel: t('taskFlow.read.active'), viewport: innerWidth, documentWidth: document.documentElement.scrollWidth,
    stage: stageRect, stageScrollWidth: stage.scrollWidth, entries: [...stage.querySelectorAll<HTMLElement>('.execution-stage-entry')].map(entry => rect(entry)),
    directoryRecords: directoryRecords().length, directoryDisclosures: stage.querySelectorAll('details').length,
    mountedResultRows: stage.querySelectorAll('.execution-resource-page-body [data-resource-path]').length,
    uiFont: document.documentElement.dataset.uiFont || 'system', buttonFont: getComputedStyle(resource).fontFamily,
    metadata, overflow, fontLoaded: document.fonts.check('24px FluxAgentSeti'),
    hover: { rect: rect(resource), iconRect: rect(icon), iconFont: getComputedStyle(icon, '::before').fontFamily,
      buttonDecoration: getComputedStyle(resource).textDecorationLine, iconDecoration: getComputedStyle(icon, '::before').textDecorationLine,
      filenameDecoration: getComputedStyle(filename).textDecorationLine, filenameThickness: getComputedStyle(filename).textDecorationThickness } }
}
