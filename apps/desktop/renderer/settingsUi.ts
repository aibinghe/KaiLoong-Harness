import { brandIcon, type BrandIconName } from '@fluxagent/renderer/brandIcons'

const icons: Record<string, BrandIconName> = {
  user: 'user', settings: 'settings', appearance: 'appearance', personalization: 'personalization', model: 'model', shield: 'shield',
  memory: 'memory', plugin: 'plugin', computer: 'computer', phone: 'phone', storage: 'storage', keyboard: 'keyboard',
  info: 'info', signout: 'signout', chevron: 'chevron', back: 'back', close: 'close', search: 'search',
  check: 'check', copy: 'copy', refresh: 'refresh', terminal: 'terminal', globe: 'globe', tool: 'tool',
  code: 'code', plug: 'plug', preview: 'preview', layout: 'layout', folder: 'folder',
}
export function settingsIcon(name: string): string {
  return brandIcon(icons[name] || 'info', { class: 'ui-icon', 'aria-hidden': 'true', focusable: 'false', 'stroke-width': 1.7 })
}
export function escapeSettings(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!)
}
export function settingRow(id: string, title: string, description: string, control: string, layout: 'inline' | 'stacked' = 'inline'): string {
  return `<div class="setting-row setting-row--${layout}" data-setting-row="${id}"><div class="setting-copy"><label id="setting-label-${id}" for="setting-${id}">${title}</label><p id="setting-description-${id}">${description}</p></div><div class="setting-control">${control}</div></div>`
}
export function settingSelect(id: string, value: string, choices: [string, string][], disabled = false): string {
  return `<select class="ui-select" id="setting-${id}" data-setting="${id}" aria-labelledby="setting-label-${id}" aria-describedby="setting-description-${id}" ${disabled ? 'disabled' : ''}>${choices.map(([key, label]) => `<option value="${escapeSettings(key)}" ${key === value ? 'selected' : ''}>${escapeSettings(label)}</option>`).join('')}</select>`
}
export function settingSwitch(id: string, checked: boolean): string {
  return `<button id="setting-${id}" class="setting-toggle" data-toggle="${id}" role="switch" aria-checked="${checked}" aria-labelledby="setting-label-${id}" aria-describedby="setting-description-${id}" type="button"><span></span></button>`
}
export function settingGroup(title: string, content: string): string {
  return `<section class="setting-group"><h3>${title}</h3><div class="setting-group-rows">${content}</div></section>`
}
import './ui/controls.css'
