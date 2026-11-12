import type { MessageKey } from '../i18n'

export interface TerminalCommand {
  name: string
  description: MessageKey
}

const COMMANDS: readonly TerminalCommand[] = [
  { name: 'new', description: 'command.new' },
  { name: 'resume', description: 'command.resume' },
  { name: 'rename', description: 'command.rename' },
  { name: 'plan', description: 'command.plan' },
  { name: 'vibe', description: 'command.vibe' },
  { name: 'model', description: 'command.model' },
  { name: 'permissions', description: 'command.permissions' },
  { name: 'compact', description: 'command.compact' },
  { name: 'todos', description: 'command.todos' },
  { name: 'help', description: 'command.help' },
  { name: 'exit', description: 'command.exit' },
]

export function matchCommands(prefix: string): TerminalCommand[] {
  const needle = prefix.toLowerCase()
  return COMMANDS.filter(command => command.name.startsWith(needle))
}

export function parseCommand(raw: string): { name: string; args: string } {
  const match = /^\/(\S+)\s*([\s\S]*)$/.exec(raw.trim())
  return { name: (match?.[1] ?? '').toLowerCase(), args: (match?.[2] ?? '').trim() }
}
