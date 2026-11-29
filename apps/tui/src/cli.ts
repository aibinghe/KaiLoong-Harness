import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ApprovalPolicy } from '@fluxos/contracts/agentTypes'
import { t } from './i18n'
import { runHeadless, type OutputFormat } from './headless'
import { TerminalHost } from './host/terminalHost'
import { NativeTerminalRenderer, TerminalSession } from './terminal'
import { TerminalApp, type StartupAction } from './ui/terminalApp'

function version(): string {
  try {
    return (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version
  } catch {
    return 'unknown'
  }
}

interface PrintOptions {
  prompt: string
  format: OutputFormat
  approval?: ApprovalPolicy
}

const FORMATS: ReadonlySet<string> = new Set<OutputFormat>(['text', 'json'])
const POLICIES: ReadonlySet<string> = new Set<ApprovalPolicy>(['ask', 'agent', 'full'])

export function parseArguments(argv: readonly string[]): { action: StartupAction; print?: PrintOptions } | { exit: string; code: number } {
  let action: StartupAction = 'new'
  let print: { prompt: string } | undefined
  let format: string | undefined
  let approval: string | undefined
  const usageError = (message: string) => ({ exit: `${message}\n\n${t('cli.usage')}`, code: 2 })
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]!
    const [flag, inline] = argument.startsWith('--') && argument.includes('=') ? [argument.slice(0, argument.indexOf('=')), argument.slice(argument.indexOf('=') + 1)] : [argument, undefined]
    const value = () => inline ?? (argv[index + 1] !== undefined && !argv[index + 1]!.startsWith('-') ? argv[++index] : undefined)
    if (flag === '-c' || flag === '--continue') action = 'continue'
    else if (flag === '-r' || flag === '--resume') action = 'resume'
    else if (flag === '-p' || flag === '--print') print = { prompt: value() ?? '' }
    else if (flag === '--output-format') format = value() ?? ''
    else if (flag === '--approval') approval = value() ?? ''
    else if (flag === '-h' || flag === '--help') return { exit: t('cli.usage'), code: 0 }
    else if (flag === '-v' || flag === '--version') return { exit: `FluxAgent ${version()}`, code: 0 }
    else return usageError(t('cli.unknownOption', { option: argument }))
  }
  if (!print) {
    if (format !== undefined) return usageError(t('cli.printOnly', { option: '--output-format' }))
    if (approval !== undefined) return usageError(t('cli.printOnly', { option: '--approval' }))
    return { action }
  }
  if (format !== undefined && !FORMATS.has(format)) return usageError(t('cli.invalidValue', { option: '--output-format', value: format }))
  if (approval !== undefined && !POLICIES.has(approval)) return usageError(t('cli.invalidValue', { option: '--approval', value: approval }))
  return { action, print: { prompt: print.prompt, format: (format ?? 'text') as OutputFormat, ...(approval ? { approval: approval as ApprovalPolicy } : {}) } }
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return ''
  let text = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) text += chunk
  return text
}

async function printMode(action: StartupAction, options: PrintOptions): Promise<number> {
  const piped = (await readStdin()).trim()
  const prompt = [options.prompt.trim(), piped].filter(Boolean).join('\n\n')
  if (!prompt) {
    process.stderr.write(`${t('print.noPrompt')}\n`)
    return 2
  }
  const host = await TerminalHost.open({ workspacePath: process.cwd() })
  let interrupt!: () => void
  const interrupted = new Promise<void>(resolve => { interrupt = resolve })
  process.once('SIGINT', interrupt)
  try {
    return await runHeadless({
      host, prompt, format: options.format, continueLatest: action === 'continue', approval: options.approval,
      stdout: process.stdout, stderr: process.stderr, interrupted,
    })
  } finally {
    process.removeListener('SIGINT', interrupt)
    await host.dispose()
  }
}

async function main(): Promise<number> {
  const parsed = parseArguments(process.argv.slice(2))
  if ('exit' in parsed) {
    ;(parsed.code === 0 ? process.stdout : process.stderr).write(`${parsed.exit}\n`)
    return parsed.code
  }
  if (parsed.print) return printMode(parsed.action, parsed.print)
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    process.stderr.write(`${t('error.notTty')}\n`)
    return 2
  }

  const host = await TerminalHost.open({ workspacePath: process.cwd() })
  let disposed = false
  const dispose = async () => {
    if (disposed) return
    disposed = true
    await host.dispose()
  }
  const renderer = new NativeTerminalRenderer({ output: process.stdout, fps: 30 })
  let finish!: () => void
  const done = new Promise<void>(resolve => { finish = resolve })
  let presentedApproval: string | undefined
  let session!: TerminalSession
  const app = new TerminalApp({
    host, startup: parsed.action, version: version(), columns: process.stdout.columns, rows: process.stdout.rows,
    onFrame: (frame, signature) => {
      renderer.render(frame)
      if (!signature) { presentedApproval = undefined; return }
      if (signature === presentedApproval) return true
      // Present a new consent subject before accepting an action for it.
      renderer.flush()
      const shown = renderer.isPresented(frame)
      if (shown) presentedApproval = signature
      return shown
    },
    onExit: () => finish(),
    onInvalidate: () => renderer.invalidate(),
    onOsc52: sequence => {
      if (process.env.SSH_TTY || process.env.SSH_CONNECTION || process.env.TERM_PROGRAM !== 'Apple_Terminal') {
        process.stdout.write(sequence)
      }
    },
    onExternalEditor: initialDraft => session.suspendAround(() => {
      const dir = mkdtempSync(join(tmpdir(), 'fluxagent-edit-'))
      const file = join(dir, 'prompt.md')
      try {
        writeFileSync(file, initialDraft, 'utf8')
        const rawCmd = (process.env.VISUAL || process.env.EDITOR || 'vi').trim()
        const res = spawnSync(process.env.SHELL || '/bin/sh', ['-c', `${rawCmd} "$1"`, 'fluxagent-editor', file], {
          stdio: 'inherit',
        })
        if (res.status !== 0) return null
        return readFileSync(file, 'utf8')
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }),
  })
  session = new TerminalSession({
    input: process.stdin, output: process.stdout,
    onInput: data => app.write(data),
    onResize: (columns, rows) => { renderer.invalidate(); app.resize(columns, rows) },
    mouseTracking: true,
    probeBackground: !process.env.FLUXAGENT_THEME && !process.env.COLORFGBG && process.env.TERM !== 'dumb',
    onResume: () => { renderer.invalidate(); app.resize(process.stdout.columns, process.stdout.rows) },
    onInterrupt: () => finish(),
  })
  try {
    session.start()
    app.start()
    await done
  } finally {
    app.dispose()
    renderer.dispose()
    session.stop()
    await dispose()
  }
  return 0
}

main().then(code => process.exit(code), error => {
  process.stderr.write(`${t('error.prefix', { message: error instanceof Error ? error.stack || error.message : String(error) })}\n`)
  process.exit(1)
})
