import { t, type MessageKey } from '../i18n'
import type { SkillCommand } from '../host/terminalHost'

export interface TerminalCommand {
  name: string
  description: string
  /** Present when the command emphasizes a skill instead of running a built-in action. */
  skill?: string
}

const BUILTIN: ReadonlyArray<{ name: string; description: MessageKey }> = [
  { name: 'new', description: 'command.new' },
  { name: 'resume', description: 'command.resume' },
  { name: 'rename', description: 'command.rename' },
  { name: 'plan', description: 'command.plan' },
  { name: 'vibe', description: 'command.vibe' },
  { name: 'model', description: 'command.model' },
  { name: 'permissions', description: 'command.permissions' },
  { name: 'compact', description: 'command.compact' },
  { name: 'todos', description: 'command.todos' },
  { name: 'bashes', description: 'command.bashes' },
  { name: 'memory', description: 'command.memory' },
  { name: 'init', description: 'command.init' },
  { name: 'mcp', description: 'command.mcp' },
  { name: 'cost', description: 'command.cost' },
  { name: 'rewind', description: 'command.rewind' },
  { name: 'vim', description: 'command.vim' },
  { name: 'statusline', description: 'command.statusline' },
  { name: 'help', description: 'command.help' },
  { name: 'exit', description: 'command.exit' },
]

const BUILTIN_NAMES = new Set(BUILTIN.map(command => command.name))

/** Built-in commands first; skill commands follow unless a built-in already owns the name. */
export function matchCommands(prefix: string, skills: readonly SkillCommand[] = []): TerminalCommand[] {
  const needle = prefix.toLowerCase()
  const commands: TerminalCommand[] = [
    ...BUILTIN.map(command => ({ name: command.name, description: t(command.description) })),
    ...skills.filter(skill => !BUILTIN_NAMES.has(skill.command.toLowerCase()))
      .map(skill => ({ name: skill.command, description: skill.description || skill.name, skill: skill.id })),
  ]
  return commands.filter(command => command.name.toLowerCase().startsWith(needle))
}

export function parseCommand(raw: string): { name: string; args: string } {
  const match = /^\/(\S+)\s*([\s\S]*)$/.exec(raw.trim())
  return { name: (match?.[1] ?? '').toLowerCase(), args: (match?.[2] ?? '').trim() }
}
