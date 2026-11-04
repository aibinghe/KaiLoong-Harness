/** Curated product icon roles: model output never supplies SVG or HTML. */
export const HOME_TASK_ICONS = [
  'compass', 'layers', 'code', 'bug', 'test', 'shield', 'palette', 'layout',
  'git', 'rocket', 'database', 'workflow', 'book', 'search', 'gauge', 'wrench',
  'terminal', 'package', 'plug', 'globe', 'file', 'spark', 'history', 'checklist',
] as const
export type HomeTaskIcon = typeof HOME_TASK_ICONS[number]
export interface HomeTaskTemplate {
  title: string
  description: string
  icon: HomeTaskIcon
  prompt: string
  sources: string[]
}
export interface HomeTaskSource { id: string; label: string; text: string }
export interface HomeTaskTemplates {
  workspacePath: string
  model: string
  generatedAt: number
  templates: HomeTaskTemplate[]
  sources: Array<Pick<HomeTaskSource, 'id' | 'label'>>
}
