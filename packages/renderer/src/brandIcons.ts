/** FluxAgent's functional icons: a 24px grid, consistent strokes and complete object contours. */
export type BrandIconNode = [string, Record<string, string | number>]
const path = (d: string, attributes: Record<string, string | number> = {}): BrandIconNode => ['path', { d, ...attributes }]
const rect = (x: number, y: number, width: number, height: number, rx = 2, attributes: Record<string, string | number> = {}): BrandIconNode => ['rect', { x, y, width, height, rx, ...attributes }]
const circle = (cx: number, cy: number, r: number, attributes: Record<string, string | number> = {}): BrandIconNode => ['circle', { cx, cy, r, ...attributes }]
const solid = { fill: 'currentColor', stroke: 'none' }
const frame = () => rect(3.5, 3.5, 17, 17, 2.5)
const monitor = () => rect(3.5, 4, 17, 13, 2)
const monitorStand = () => path('M12 17v4M8 21h8')
const sheet = () => path('M14 3.5H8A3.5 3.5 0 0 0 4.5 7v10A3.5 3.5 0 0 0 8 20.5h8a3.5 3.5 0 0 0 3.5-3.5V9L14 3.5Zm0 0V7a2 2 0 0 0 2 2h3.5')
const shield = () => path('M12 3.5 19.5 6v5.1c0 4.4-2.7 7.7-7.5 9.4-4.8-1.7-7.5-5-7.5-9.4V6L12 3.5Z')

const icons = {
  settings: [path('M5 4.5V7m0 6.5v6M12 4.5V12m0 6.5v1M19 3.5V5m0 6.5v8'), rect(2.8, 7, 4.4, 6.5, 2.2), rect(9.8, 12, 4.4, 6.5, 2.2), rect(16.8, 5, 4.4, 6.5, 2.2)],
  appearance: [path('M12 4h5a3.5 3.5 0 0 1 3.5 3.5v9A3.5 3.5 0 0 1 17 20h-5Z', { ...solid, opacity: .3 }), rect(3.5, 4, 17, 16, 3.5), path('M12 4v16')],
  personalization: [circle(7.5, 7.5, 3), path('M2.5 19v-1.5A4.5 4.5 0 0 1 7 13h1a4.5 4.5 0 0 1 4.5 4.5V19'), path('M14 8.5h1.5m3 0h3M14 15.5h3m3 0h1.5'), circle(17, 8.5, 1.5), circle(18.5, 15.5, 1.5)],
  spark: [path('M10 3c.8 4.8 2.2 6.2 7 7-4.8.8-6.2 2.2-7 7-.8-4.8-2.2-6.2-7-7 4.8-.8 6.2-2.2 7-7Z'), path('M19 14c.4 2.5 1 3.1 3 3.5-2 .4-2.6 1-3 3.5-.4-2.5-1-3.1-3-3.5 2-.4 2.6-1 3-3.5Z')],
  keyboard: [rect(3.5, 5, 17, 14, 2.5), path('M7.5 9h.1m4.4 0h.1m4.4 0h.1M7.5 12h.1m4.4 0h.1m4.4 0h.1'), rect(8, 15, 8, 1.8, .9, solid)],
  info: [circle(12, 12, 9), circle(12, 7.5, 1, solid), path('M12 11v6')],
  signout: [path('M10 3.5H7A3.5 3.5 0 0 0 3.5 7v10A3.5 3.5 0 0 0 7 20.5h3M10 12h10m-4-4 4 4-4 4')],
  disconnect: [monitor(), monitorStand(), path('m9 7.5 6 6m0-6-6 6')],
  user: [circle(12, 8, 4), path('M4.5 20.5v-1a5 5 0 0 1 5-5h5a5 5 0 0 1 5 5v1')],
  model: [path('m12 3 8.5 4.5v9L12 21 3.5 16.5v-9L12 3Zm-8.5 4.5L12 12l8.5-4.5M12 12v9')],
  shield: [shield(), circle(12, 10, 2), path('M12 12v4')],
  approvalAsk: [path('M8 4.5H7A3.5 3.5 0 0 0 3.5 8v9A3.5 3.5 0 0 0 7 20.5h10a3.5 3.5 0 0 0 3.5-3.5V8A3.5 3.5 0 0 0 17 4.5h-1'), rect(8, 2.8, 8, 4.5, 2.2), path('m8 13 2.5 2.5L16 10')],
  approvalAgent: [shield(), path('m8.2 11.9 2.7 2.7 5-5')],
  approvalFull: [shield(), rect(10.8, 7.2, 2.4, 6, 1.2, solid), circle(12, 16.4, 1.2, solid)],
  memory: [path('M12 6c-2.5-2-5.7-2.5-9-1v13c3.3-1.4 6.5-1 9 1 2.5-2 5.7-2.4 9-1V5c-3.3-1.5-6.5-1-9 1Zm0 0v13'), path('M6 9h3M6 13h2M15 9h3M15 13h2')],
  brain: [path('M12 6C12 2 6 2 6 6c-4 0-4.5 5-1.5 7-2 4 1 8 4.5 7 1.5 1 3 0 3-2 0 2 1.5 3 3 2 3.5 1 6.5-3 4.5-7 3-2 2.5-7-1.5-7 0-4-6-4-6 0Z'), path('M12 6v12M6 6c0 2 1 3 3 3M18 6c0 2-1 3-3 3M4.5 13c2-1 4 0 4.5 2M19.5 13c-2-1-4 0-4.5 2')],
  lightbulb: [path('M12 3a7 7 0 0 1 4.9 12c-.7.7-1.2 1.6-1.4 2.5h-7c-.2-.9-.7-1.8-1.4-2.5A7 7 0 0 1 12 3Z'), path('M9.5 21h5')],
  pencil: [path('M12 20h9'), path('M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z')],
  plugin: [rect(3.5, 7, 10, 10, 5), rect(10.5, 7, 10, 10, 5), path('M10 10h4M10 14h4')],
  computer: [monitor(), monitorStand()],
  phone: [rect(6, 2.5, 12, 19, 2.5), path('M10 5.5h4M10 17.5h4')],
  storage: [path('M4 6.5C4 2.5 20 2.5 20 6.5v11c0 4-16 4-16 0v-11Zm0 0c0 4 16 4 16 0M4 12c0 4 16 4 16 0')],
  folder: [path('M3 8.5V6a2 2 0 0 1 2-2h4.2a2 2 0 0 1 1.4.6L12 6h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8.5Z'), path('M3 9h18')],
  folderOpen: [path('M3 18V6a2 2 0 0 1 2-2h4.2a2 2 0 0 1 1.4.6L12 6h6a2 2 0 0 1 2 2v2'), path('m3.2 18.5 3.4-7A2.5 2.5 0 0 1 8.9 10h11.9c1.2 0 2 1.2 1.4 2.3l-3.3 6.2a2.8 2.8 0 0 1-2.5 1.5H5a2 2 0 0 1-1.8-1.5Z')],
  file: [sheet(), path('M8 13h8M8 16.5h5')],
  fileSearch: [sheet(), circle(10.5, 13, 3), path('m13 15.5 3 3')],
  edit: [path('M11 4H7A3.5 3.5 0 0 0 3.5 7.5v9A3.5 3.5 0 0 0 7 20h9a3.5 3.5 0 0 0 3.5-3.5V13'), path('m9 15 1-4 7.8-7.8a2.1 2.1 0 0 1 3 3L13 14l-4 1Zm7-10 3 3')],
  newConversation: [path('M10 4H7A3.5 3.5 0 0 0 3.5 7.5v9A3.5 3.5 0 0 0 7 20h9a3.5 3.5 0 0 0 3.5-3.5V14'), path('m9 14 1-4 7-7a2.1 2.1 0 0 1 3 3l-7 7-4 1Z'), path('M7.5 17h6')],
  search: [circle(10.5, 10.5, 7), path('m15.5 15.5 5 5')],
  terminal: [frame(), path('m7 8 4 4-4 4'), rect(13.3, 14.4, 4.7, 1.8, .9, solid)],
  git: [rect(4.5, 3, 4.5, 6, 2.25), rect(4.5, 15, 4.5, 6, 2.25), rect(15, 4.5, 4.5, 6, 2.25), path('M6.75 9v6M9 12h3.5a4.75 4.75 0 0 0 4.75-1.5')],
  list: [rect(3.5, 4, 3.2, 4, 1.6, solid), rect(3.5, 10, 3.2, 4, 1.6, solid), rect(3.5, 16, 3.2, 4, 1.6, solid), path('M10 6h10M10 12h10M10 18h7')],
  question: [circle(12, 12, 9), path('M9 8.5a3 3 0 0 1 6 0c0 2-3 2-3 4.2'), circle(12, 16.8, 1, solid)],
  bell: [path('M18 8A6 6 0 0 0 6 8c0 7-3 7-3 9h18c0-2-3-2-3-9Z'), path('M10 20a2 2 0 0 0 4 0')],
  agent: [rect(9, 2.5, 6, 6, 2), rect(2.5, 15, 6, 6, 2), rect(15.5, 15, 6, 6, 2), path('M12 8.5V12H5.5v3M12 12h6.5v3')],
  globe: [circle(12, 12, 9), path('M3 12h18M9.5 3.5c-3 5-3 12 0 17M14.5 3.5c3 5 3 12 0 17')],
  tool: [path('M14.5 3.5a6 6 0 0 0-7 7L3.8 15a3.4 3.4 0 0 0 4.8 4.8l4.5-4.7a6 6 0 0 0 7.4-7.3l-4 3-3-3 3-4.3Z'), circle(6.5, 17.3, .8, solid)],
  check: [path('m5 12.5 4.5 4.5L19 7')],
  copy: [path('M15.5 7.5V6A3 3 0 0 0 12.5 3H6A3 3 0 0 0 3 6v6.5A3 3 0 0 0 6 15.5h1.5'), rect(7.5, 7.5, 13.5, 13.5, 4), path('M11.5 12h5M11.5 15.5h3')],
  alert: [path('M10 4.5a2.3 2.3 0 0 1 4 0l7 12a2.3 2.3 0 0 1-2 3.5H5a2.3 2.3 0 0 1-2-3.5l7-12Z'), rect(10.8, 8, 2.4, 5.5, 1.2, solid), circle(12, 16.6, 1.1, solid)],
  external: [path('M10 4H7A3.5 3.5 0 0 0 3.5 7.5v9A3.5 3.5 0 0 0 7 20h9a3.5 3.5 0 0 0 3.5-3.5V14M13 3.5h7.5V11M20 4l-9 9')],
  refresh: [path('M19.5 11a7.7 7.7 0 0 0-13.3-4.5L3.5 9M3.5 4v5h5M4.5 13a7.7 7.7 0 0 0 13.3 4.5l2.7-2.5M20.5 20v-5h-5')],
  chevron: [path('m9 6 6 6-6 6')],
  chevronDown: [path('m6 9 6 6 6-6')],
  back: [path('M20 12H4m6-6-6 6 6 6')],
  forward: [path('M4 12h16m-6-6 6 6-6 6')],
  close: [path('m7 7 10 10M17 7 7 17')],
  plus: [path('M12 4v16M4 12h16')],
  more: [circle(5, 12, 1.2, solid), circle(12, 12, 1.2, solid), circle(19, 12, 1.2, solid)],
  minus: [path('M4 12h16')],
  download: [path('M12 3.5v12M7 10.5l5 5 5-5M3.5 16v1A3.5 3.5 0 0 0 7 20.5h10a3.5 3.5 0 0 0 3.5-3.5v-1')],
  upDown: [path('m5 8 4-4 4 4M9 4v13m2-1 4 4 4-4M15 20V7')],
  enter: [path('M20.5 4.5V10a3 3 0 0 1-3 3h-14m5-5-5 5 5 5')],
  sidebarCollapse: [frame(), path('M9 3.5v17m7-12-3.5 3.5 3.5 3.5')],
  sidebarExpand: [frame(), path('M9 3.5v17m4-12 3.5 3.5-3.5 3.5')],
  panel: [frame(), path('M15 3.5v17'), rect(17.4, 8.2, 1.7, 7.6, .85, solid)],
  grid: [rect(3, 3, 7, 7, 1.5), rect(14, 3, 7, 7, 1.5), rect(3, 14, 7, 7, 1.5), rect(14, 14, 7, 7, 1.5)],
  overview: [rect(3.5, 3.5, 6.5, 17, 1.5), rect(14, 3.5, 6.5, 7, 1.5), rect(14, 14, 6.5, 6.5, 1.5)],
  chat: [path('M5.5 3.5h13a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H9l-5.5 2v-16a2 2 0 0 1 2-2Z'), path('M7.5 9h9M7.5 13h6')],
  calendar: [rect(3.5, 5, 17, 15.5, 4), path('M7.5 2.5v5M16.5 2.5v5M3.5 10h17M7.5 13.5h3M14 13.5h2M7.5 17h2')],
  workflow: [rect(3, 9, 5, 6, 1.5), rect(16, 3, 5, 6, 1.5), rect(16, 15, 5, 6, 1.5), path('M8 12h4V6h4m-4 6v6h4')],
  history: [path('M3.5 9H9M3.5 9V3.5M4.5 8a8.5 8.5 0 1 1 0 8'), path('M12 7v5l3.5 2')],
  paperclip: [path('m8 13 7-7a3.2 3.2 0 1 1 4.5 4.5l-8.8 8.8a5 5 0 0 1-7-7L12.5 3'), path('m7.8 15.2 7-7')],
  paste: [path('M8 4.5H7A3.5 3.5 0 0 0 3.5 8v9A3.5 3.5 0 0 0 7 20.5h10a3.5 3.5 0 0 0 3.5-3.5V8A3.5 3.5 0 0 0 17 4.5h-1'), rect(8, 2.8, 8, 4.5, 2.2), path('M8 12h8M8 16h5')],
  plug: [path('M7 3v5M17 3v5M5 8h14v3a7 7 0 0 1-14 0V8ZM12 18v3')],
  changeAdd: [circle(12, 12, 8.5, { opacity: .3 }), path('M12 7v10M7 12h10')],
  changeDelete: [circle(12, 12, 8.5, { opacity: .3 }), path('M7 12h10')],
  changeModify: [path('M5 16v4h4L20 9a2.8 2.8 0 0 0-4-4L5 16Zm9-9 4 4')],
  arrow: [path('M20.5 3.5 11 13M20.5 3.5 15 20l-4-7-7-4 16.5-5.5Z')],
  sendUp: [path('M12 20V4M6 10l6-6 6 6')],
  activity: [path('M3 13h4l2.5-7 5 12 2.5-7h4')],
  browser: [frame(), path('M3.5 9h17M7 6.3h8')],
  image: [frame(), circle(8.5, 8.5, 1.3, solid), path('m4.5 17 5-5 4 4 3-3 4 4')],
  camera: [path('M8 5l1.5-2h5L16 5h3a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h3Z'), circle(12, 12.5, 3.5)],
  code: [path('m8 7-5 5 5 5M16 7l5 5-5 5'), path('m13.5 4-3 16')],
  archive: [rect(3.5, 3, 17, 5, 2.5), path('M5 8v9.5A3.5 3.5 0 0 0 8.5 21h7a3.5 3.5 0 0 0 3.5-3.5V8M9 13h6')],
  table: [frame(), path('M3.5 10h17M10 10v10.5')],
  slides: [rect(3.5, 3.5, 17, 13, 2), path('M12 16.5V21M8 21h8M8 8h8M8 12h4')],
  layers: [path('m12 3 9 4.5-9 4.5-9-4.5L12 3Zm-8.5 9L12 16.5l8.5-4.5M3.5 16.5 12 21l8.5-4.5')],
  preview: [monitor(), monitorStand(), path('m10 8 5 3-5 3V8Z')],
  expand: [path('M8 3.5H3.5V8M16 20.5h4.5V16M3.5 3.5l6 6M20.5 20.5l-6-6')],
  contract: [path('M9 4v5H4M15 20v-5h5M9 9 3.5 3.5M15 15l5.5 5.5')],
  stop: [rect(6, 6, 12, 12, 2)],
  pause: [path('M8.5 6v12M15.5 6v12')],
  pauseBlock: [rect(6, 6, 12, 12, 2, solid)],
  play: [path('M8 5.8c0-1 .8-1.5 1.7-1l9 5.8c1 .7 1 2.1 0 2.8l-9 5.8c-.9.5-1.7 0-1.7-1V5.8Z')],
  trash: [path('M4 6.5h16M9 6.5V4a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 4v2.5M6 6.5l.7 11A3 3 0 0 0 9.7 20.5h4.6a3 3 0 0 0 3-3l.7-11M12 10v7')],
  compass: [circle(12, 12, 9), path('m15.6 7.4-2.2 6-6 2.2 2.2-6 6-2.2Z'), circle(12, 12, 1, solid)],
  bug: [rect(6.5, 7, 11, 14, 5.5), path('M9 7V4M15 7V4M3 10l3.5 2M3 16h3.5M21 10l-3.5 2M21 16h-3.5M12 7v14M6.5 12h11')],
  test: [path('m3 11 4 4 6-7M10.5 15.5l3.5 3.5L22 9')],
  layout: [frame(), path('M3.5 9h17M10 9v11.5')],
  rocket: [path('M10 6c4-3 8-3.5 11-3-0.5 5-2 8-6 11l-5-8Zm0 0L5 7l-2 6 7-1m5 2 2 5-6 2v-7'), circle(16.2, 7.5, 1.7), path('m6 17-3 4M8 19l-1 2')],
  gauge: [path('M4.5 18a9 9 0 1 1 15 0H4.5ZM12 6v2M6 10l1.5 1M18 10l-1.5 1'), path('m12 15 3.5-5'), circle(12, 15, 1, solid)],
  package: [path('m12 3 8.5 4.5v9L12 21 3.5 16.5v-9L12 3Zm-8.5 4.5L12 12l8.5-4.5M12 12v9M8 5l8.5 4.5'), path('M16.5 9.5v5')],
} satisfies Record<string, BrandIconNode[]>

export type BrandIconName = keyof typeof icons
export const brandIconNames = Object.freeze(Object.keys(icons) as BrandIconName[])
export function brandIconNodes(name: BrandIconName): readonly BrandIconNode[] { return icons[name] }

export function artifactIconName(kind: string): BrandIconName {
  switch (kind) {
    case 'image': return 'image'
    case 'presentation': return 'slides'
    case 'spreadsheet':
    case 'data': return 'table'
    case 'code': return 'code'
    case 'archive': return 'archive'
    default: return 'file'
  }
}

const attributeName = (name: string) => name === 'className' ? 'class' : name === 'viewBox' ? name : name.replace(/[A-Z]/g, character => `-${character.toLowerCase()}`)
const escape = (value: string | number) => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!)
function attributes(name: BrandIconName, extra: Record<string, string | number>) {
  const normalized = Object.fromEntries(Object.entries(extra).map(([key, value]) => [attributeName(key), value]))
  return { xmlns: 'http://www.w3.org/2000/svg', width: 24, height: 24, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.7,
    'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false', ...normalized,
    class: `flux-icon ${normalized.class || ''}`.trim(), 'data-flux-icon': name }
}
function markupAttributes(values: Record<string, string | number>): string {
  return Object.entries(values).map(([key, value]) => `${attributeName(key)}="${escape(value)}"`).join(' ')
}
export function brandIcon(name: BrandIconName, extra: Record<string, string | number> = {}): string {
  return `<svg ${markupAttributes(attributes(name, extra))}>${icons[name].map(([tag, values]) => `<${tag} ${markupAttributes(values)}/>`).join('')}</svg>`
}
export function createBrandIcon(name: BrandIconName, extra: Record<string, string | number> = {}): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  for (const [key, value] of Object.entries(attributes(name, extra))) svg.setAttribute(attributeName(key), String(value))
  for (const [tag, values] of icons[name]) {
    const child = document.createElementNS('http://www.w3.org/2000/svg', tag)
    for (const [key, value] of Object.entries(values)) child.setAttribute(attributeName(key), String(value))
    svg.append(child)
  }
  return svg
}
