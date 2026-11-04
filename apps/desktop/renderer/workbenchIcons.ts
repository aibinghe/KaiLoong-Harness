import type { HomeTaskIcon } from '../homeTaskTypes'
import type { ApprovalPolicy } from '@fluxos/contracts'
import { brandIcon, brandIconNames, type BrandIconName } from '@fluxagent/renderer/brandIcons'

const roleIcons: Record<string, BrandIconName> = {
  parallel: 'workflow', pluginNav: 'plugin', command: 'terminal', outputs: 'file',
  context: 'layers', account: 'user', reload: 'refresh',
}
const knownIcons = new Set<string>(brandIconNames)
const markup = new Map<string, string>()
export function icon(name: string): string {
  const cached = markup.get(name)
  if (cached) return cached
  const svg = name === 'workspace'
    ? brandIcon('folder', { class: 'workspace-folder-closed' }) + brandIcon('folderOpen', { class: 'workspace-folder-open' })
    : brandIcon(roleIcons[name] || (knownIcons.has(name) ? name as BrandIconName : 'grid'))
  const value = `<span class="icon icon-${name}" aria-hidden="true">${svg}</span>`
  markup.set(name, value)
  return value
}

export function approvalPolicyIcon(policy: ApprovalPolicy): string {
  const policies: Record<ApprovalPolicy, string> = {
    ask: icon('approvalAsk'), agent: icon('approvalAgent'), full: icon('approvalFull'),
  }
  return policies[policy]
}

const homeTaskIcons: Record<HomeTaskIcon, BrandIconName> = {
  compass: 'compass', layers: 'layers', code: 'code', bug: 'bug', test: 'test',
  shield: 'shield', palette: 'palette', layout: 'layout', git: 'git',
  rocket: 'rocket', database: 'storage', workflow: 'workflow', book: 'memory',
  search: 'search', gauge: 'gauge', wrench: 'tool', terminal: 'terminal',
  package: 'package', plug: 'plug', globe: 'globe', file: 'file', spark: 'spark',
  history: 'history', checklist: 'list',
}
export function homeTaskIcon(name: HomeTaskIcon): string {
  return `<span class="icon home-task-icon" aria-hidden="true">${brandIcon(homeTaskIcons[name])}</span>`
}
