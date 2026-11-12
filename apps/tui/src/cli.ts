import { readFileSync } from 'node:fs'
import { t } from './i18n'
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

export function parseArguments(argv: readonly string[]): { action: StartupAction } | { exit: string; code: number } {
  let action: StartupAction = 'new'
  for (const argument of argv) {
    if (argument === '-c' || argument === '--continue') action = 'continue'
    else if (argument === '-r' || argument === '--resume') action = 'resume'
    else if (argument === '-h' || argument === '--help') return { exit: t('cli.usage'), code: 0 }
    else if (argument === '-v' || argument === '--version') return { exit: `FluxAgent ${version()}`, code: 0 }
    else return { exit: `${t('cli.unknownOption', { option: argument })}\n\n${t('cli.usage')}`, code: 2 }
  }
  return { action }
}

async function main(): Promise<number> {
  const parsed = parseArguments(process.argv.slice(2))
  if ('exit' in parsed) {
    ;(parsed.code === 0 ? process.stdout : process.stderr).write(`${parsed.exit}\n`)
    return parsed.code
  }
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
    onExit: () => finish(), onInvalidate: () => renderer.invalidate(),
  })
  const session = new TerminalSession({
    input: process.stdin, output: process.stdout,
    onInput: data => app.write(data),
    onResize: (columns, rows) => { renderer.invalidate(); app.resize(columns, rows) },
    mouseTracking: true,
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
