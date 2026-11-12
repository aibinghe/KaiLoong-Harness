/** Built CLI in a real PTY. Screens and SVGs come from actual xterm cells. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import xterm from '@xterm/headless'
import { spawn } from 'node-pty'
import stringWidth from 'string-width'
import { FakeProvider } from '../src/testing/fakeProvider'
import { setLocale, t } from '../src/i18n'

setLocale('zh-CN')

const here = dirname(fileURLToPath(import.meta.url))
const binary = resolve(here, '../dist/cli.mjs')
const artifacts = resolve(here, '../generated/pty')
const visualRoot = resolve(here, '../generated/visual-refinement/2026-11-06-alignment')
const afterFrames = join(visualRoot, 'after')
const startupRoot = resolve(here, '../generated/startup-identity/2026-11-06-alignment')
const startupAfter = join(startupRoot, 'after')
const binaryDigest = createHash('sha256').update(readFileSync(binary)).digest('hex')
const productVersion = (JSON.parse(readFileSync(resolve(here, '../package.json'), 'utf8')) as { version: string }).version
const root = mkdtempSync(join(tmpdir(), 'fluxagent-tui-native-pty-'))
const workspace = join(root, 'workspace')
mkdirSync(workspace)
mkdirSync(artifacts, { recursive: true })
mkdirSync(afterFrames, { recursive: true })
mkdirSync(startupAfter, { recursive: true })
writeFileSync(join(workspace, 'notes.txt'), 'alpha\nbeta\n')
let columns = 90
let rows = 30
const sleep = (ms: number) => new Promise(done => setTimeout(done, ms))
const provider = new FakeProvider()
const baseUrl = await provider.start()
const failures: string[] = []
const checks: Array<{ label: string; passed: boolean }> = []
const captures: Array<{ name: string; columns: number; rows: number }> = []
let raw = ''
let exitCode: number | null = null
const terminal = new xterm.Terminal({ cols: columns, rows, scrollback: 2000, allowProposedApi: true })
// The wrapper remains on the PTY to compare termios after FluxAgent exits.
const wrapper = 'before=$(stty -g); "$1" "$2"; app_status=$?; after=$(stty -g); printf "\\nFLUXAGENT_PTY_EXIT:%s\\t%s\\t%s\\n" "$app_status" "$before" "$after"; test "$before" = "$after" && test "$app_status" = 0'
const child = spawn('/bin/sh', ['-c', wrapper, 'fluxagent-pty', process.execPath, binary], {
  name: 'xterm-256color', cols: columns, rows, cwd: workspace,
  env: { ...process.env, FLUXAGENT_TUI_DATA_DIR: join(root, 'data'), FLUXAGENT_LANG: 'zh-CN', FORCE_COLOR: '1' },
})
child.onData(data => { raw += data; terminal.write(data) })
child.onExit(({ exitCode: code }) => { exitCode = code })
const drain = () => new Promise<void>(done => terminal.write('', done))
function visibleLines(): string[] {
  const buffer = terminal.buffer.active
  return Array.from({ length: rows }, (_, row) => buffer.getLine(buffer.viewportY + row)?.translateToString(true) ?? '')
}
const viewport = () => visibleLines().join('\n')
function geometry(): { upper: number; lower: number } {
  // The composer frame is the rounded box whose first row holds the `›` prompt.
  const lines = visibleLines().map(line => line.trim())
  const upper = lines.findIndex((line, row) => /^╭─{8,}╮$/.test(line) && /^│ › /.test(lines[row + 1] ?? ''))
  const lower = upper < 0 ? -1 : lines.findIndex((line, row) => row > upper && /^╰─{8,}╯$/.test(line))
  return { upper, lower }
}
const activity = () => visibleLines()[geometry().upper - 1]?.trim() ?? ''
const sameGeometry = (a: ReturnType<typeof geometry>, b: ReturnType<typeof geometry>) => a.upper === b.upper && a.lower === b.lower && a.upper >= 0
function check(label: string, passed: boolean): void {
  checks.push({ label, passed })
  if (!passed) failures.push(label)
  console.log(`${passed ? 'ok  ' : 'FAIL'} ${label}`)
}
async function waitFor(label: string, predicate: (text: string) => boolean, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    await drain()
    if (predicate(viewport())) { await sleep(70); await drain(); return }
    if (exitCode !== null) break
    await sleep(30)
  }
  throw new Error(`Timed out waiting for ${label}\n${viewport()}`)
}
async function type(text: string): Promise<void> {
  for (const character of text) { child.write(character); await sleep(3) }
  await sleep(75)
  await drain()
}
async function send(text: string): Promise<void> { await type(text); child.write('\r') }
async function key(sequence: string): Promise<void> { child.write(sequence); await sleep(110); await drain() }
async function resize(nextColumns: number, nextRows = rows): Promise<void> {
  columns = nextColumns
  rows = nextRows
  terminal.resize(columns, rows)
  child.resize(columns, rows)
  await sleep(220)
  await drain()
}
const xml = (value: string) => value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character]!)
const palette = ['#000000', '#cd0000', '#00cd00', '#cdcd00', '#0000ee', '#cd00cd', '#00cdcd', '#e5e5e5', '#7f7f7f', '#ff0000', '#00ff00', '#ffff00', '#5c5cff', '#ff00ff', '#00ffff', '#ffffff']
function paletteColor(color: number): string {
  if (color < 0) return '#000000'
  if (color < 16) return palette[color]!
  if (color >= 232) { const gray = (8 + (color - 232) * 10).toString(16).padStart(2, '0'); return `#${gray}${gray}${gray}` }
  const number = color - 16, levels = [0, 95, 135, 175, 215, 255]
  return '#' + [levels[Math.floor(number / 36)]!, levels[Math.floor(number / 6) % 6]!, levels[number % 6]!].map(value => value.toString(16).padStart(2, '0')).join('')
}
interface CapturedCell {
  x: number; y: number; text: string; width: number; fg: string; bg: string
  fgDefault: boolean; bgDefault: boolean; fgPalette: number | null; bgPalette: number | null
  bold: boolean; dim: boolean; italic: boolean; inverse: boolean
}
function frameSvg(cells: CapturedCell[], light: boolean): string {
  const foreground = light ? '#202124' : '#e6e6e6', background = light ? '#ffffff' : '#151515'
  const lightPalette = ['#202124', '#af1c24', '#276738', '#806000', '#204eaa', '#8c308c', '#006c73', '#606368', '#70757a', '#c5221f', '#188038', '#8a5b00', '#1967d2', '#a142a1', '#007b83', '#303134']
  const fragments = [`<svg xmlns="http://www.w3.org/2000/svg" width="${columns * 9 + 24}" height="${rows * 20 + 24}" viewBox="0 0 ${columns * 9 + 24} ${rows * 20 + 24}"><rect width="${columns * 9 + 24}" height="${rows * 20 + 24}" fill="${background}"/>`]
  for (const cell of cells) {
    let fg = cell.fgDefault ? foreground : light && cell.fgPalette !== null && cell.fgPalette < 16 ? lightPalette[cell.fgPalette]! : cell.fg
    let bg = cell.bgDefault ? background : light && cell.bgPalette !== null && cell.bgPalette < 16 ? lightPalette[cell.bgPalette]! : cell.bg
    if (cell.inverse) [fg, bg] = [bg, fg]
    if (bg !== background) fragments.push(`<rect x="${12 + cell.x * 9}" y="${12 + cell.y * 20}" width="${cell.width * 9}" height="20" fill="${bg}"/>`)
    if (cell.text !== ' ') fragments.push(`<text x="${12 + cell.x * 9}" y="${27 + cell.y * 20}" fill="${fg}" opacity="${cell.dim ? 0.62 : 1}" font-family="Menlo,monospace" font-size="14"${cell.bold ? ' font-weight="bold"' : ''}${cell.italic ? ' font-style="italic"' : ''}>${xml(cell.text)}</text>`)
  }
  fragments.push('</svg>')
  return fragments.join('')
}
function capture(name: string): void {
  const buffer = terminal.buffer.active
  const cells: CapturedCell[] = []
  for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) {
    const cell = buffer.getLine(buffer.viewportY + y)?.getCell(x)
    if (!cell || cell.getWidth() === 0) continue
    cells.push({ x, y, text: cell.getChars() || ' ', width: cell.getWidth(),
      fg: cell.isFgRGB() ? `#${cell.getFgColor().toString(16).padStart(6, '0')}` : paletteColor(cell.getFgColor()),
      bg: cell.isBgRGB() ? `#${cell.getBgColor().toString(16).padStart(6, '0')}` : paletteColor(cell.getBgColor()),
      fgDefault: Boolean(cell.isFgDefault()), bgDefault: Boolean(cell.isBgDefault()),
      fgPalette: cell.isFgPalette() ? cell.getFgColor() : null, bgPalette: cell.isBgPalette() ? cell.getBgColor() : null,
      bold: Boolean(cell.isBold()), dim: Boolean(cell.isDim()), italic: Boolean(cell.isItalic()), inverse: Boolean(cell.isInverse()),
    })
  }
  const frame = { name, columns, rows }
  captures.push(frame)
  for (const directory of [artifacts, afterFrames, ...(name.startsWith('startup-') ? [startupAfter] : [])]) {
    writeFileSync(join(directory, `${name}.txt`), viewport() + '\n')
    writeFileSync(join(directory, `${name}.json`), JSON.stringify({ ...frame, cursor: { x: buffer.cursorX, y: buffer.cursorY }, buffer: buffer.type, lines: visibleLines(), cells }, null, 2))
    writeFileSync(join(directory, `${name}.svg`), frameSvg(cells, false))
    writeFileSync(join(directory, `${name}.dark.svg`), frameSvg(cells, false))
    writeFileSync(join(directory, `${name}.light.svg`), frameSvg(cells, true))
  }
}

try {
  await waitFor('setup provider', text => text.includes('配置模型服务'))
  check('client owns one alternate screen', terminal.buffer.active.type === 'alternate')
  capture('01-setup-provider')
  await key('7')
  await waitFor('base URL editor', text => text.includes('服务地址'))
  await send(baseUrl)
  await waitFor('masked key editor', text => text.includes('API Key'))
  await type('pty-secret-key')
  check('API key is masked in actual terminal output', !viewport().includes('pty-secret-key') && !raw.includes('pty-secret-key'))
  capture('02-setup-key')
  await key('\r')
  await waitFor('model list', text => text.includes('fake-model-large'))
  await key('\r')
  await waitFor('main composer', text => text.includes(t('input.placeholder')))
  check('status displays the selected model', viewport().includes('fake-model'))
  capture('03-ready')
  check('empty composer has one actual editable row', geometry().lower - geometry().upper - 1 === 1)
  for (const [width, height] of [[213, 51], [80, 24], [40, 14]]) {
    await resize(width!, height!)
    await waitFor('startup identity visible', text => text.includes(t('input.placeholder')))
    check(`startup ${width}x${height} retains live model identity`, viewport().includes('fake-model'))
    check(`startup ${width}x${height} fits the actual terminal`, terminal.buffer.active.length === rows && visibleLines().every(line => stringWidth(line) <= columns - 1))
    check(`startup ${width}x${height} contains no removed welcome copy`, !/开始一个新任务|在终端里，把想法变成结果|输入任务开始。历史消息/.test(viewport()))
    if (width === 213) {
      check('wide startup displays the real product version', viewport().includes(productVersion))
      check('wide startup retains its compact own-brand identity', /[\u2800-\u28ff]/u.test(visibleLines().slice(0, 8).join('')))
      check('wide startup has no central icon or background graphic', visibleLines().slice(8, rows - 6).every(line => !line.trim()))
    }
    capture(`startup-${width}x${height}`)
  }
  for (const [width, height] of [[80, 24], [120, 40], [40, 14], [90, 30]]) {
    await resize(width!, height!)
    await waitFor('idle responsive geometry', text => text.includes(t('input.placeholder')))
    check(`idle ${width}x${height} keeps one editable row`, geometry().lower - geometry().upper - 1 === 1)
    check(`idle ${width}x${height} has no right-edge overflow`, visibleLines().every(line => stringWidth(line) <= columns - 1))
    capture(`matrix-idle-${width}x${height}`)
  }
  await key('\x1b[200~第一行多行草稿\n第二行 CJK 界\n第三行👩‍💻\x1b[201~')
  await waitFor('multiline draft', text => text.includes('第三行'))
  check('three-line draft has exactly three editable rows', geometry().lower - geometry().upper - 1 === 3)
  capture('matrix-three-line-draft')
  await key('\x03')
  await waitFor('multiline draft cleared', text => text.includes(t('input.placeholder')))
  const fixed = geometry()

  const command = 'printf "pty-output-%02d\\n" 1 2 3 4 5 6 7 8'
  provider.enqueue(
    { thinking: '先读一下文件。', toolCalls: [{ name: 'read_file', arguments: { path: 'notes.txt' } }] },
    { toolCalls: [{ name: 'run_command', arguments: { command } }] },
    { text: '## 结果\n\n文件里有 **alpha** 和 `beta`。\n\n- 第一项\n- 第二项', delayMs: 15 },
  )
  const prompt = '读一下 notes.txt 然后执行命令'
  await type(prompt)
  const typed = terminal.buffer.active
  check('hardware cursor matches CJK display cells', typed.cursorX === 5 + stringWidth(prompt) && visibleLines()[typed.cursorY]?.includes(prompt))
  check('short prompt leaves composer fixed', sameGeometry(geometry(), fixed))
  capture('04-cjk-input')
  await key('\r')
  await waitFor('approval request', text => text.includes('需要你的批准'))
  check('approval shows exact command subject', viewport().includes('$ printf'))
  check('read summary remains alongside approval', /读取[^\n]*notes\.txt[\s\S]{0,100}2\s*行/.test(viewport()))
  check('approval replaces the idle composer', !viewport().includes(t('input.locked')) && !viewport().includes(t('input.placeholder')))
  check('approval subject is not repeated in transcript', viewport().split(command).length - 1 === 1)
  capture('05-approval-allow')
  await resize(213, 51)
  check('first-message screen never paints a background brand graphic', !/[\u2800-\u28ff]/u.test(viewport()))
  check('wide first-message screen retains actual approval subject', viewport().includes('$ printf') && viewport().includes('需要你的批准'))
  capture('startup-first-message-213x51')
  for (const [width, height] of [[80, 24], [120, 40]]) {
    await resize(width!, height!)
    check(`approval ${width}x${height} exposes command and actions`, viewport().includes('$ printf') && viewport().includes('允许一次') && !viewport().includes(t('input.locked')))
    capture(`matrix-approval-${width}x${height}`)
  }
  await resize(40, 14)
  await key('\x1b[B\x1b[B\x1b[B')
  check('40x14 approval keeps selected final action visible', /❯\s*4\./.test(viewport()) && viewport().includes('拒绝'))
  capture('matrix-approval-40x14-selected-last')
  await key('\x1b[A\x1b[A\x1b[A')
  await resize(90, 30)
  await key('1')
  await waitFor('final markdown answer', text => text.includes('文件里有 alpha 和 beta。') && !activity())
  check('thinking folds after completion', viewport().includes('∴') && !viewport().includes('先读一下文件。'))
  check('tool completion preserves composer', sameGeometry(geometry(), fixed))
  check('markdown markers render correctly', viewport().includes('• 第一项') && !viewport().includes('**alpha**'))
  check('final answer appears once', viewport().split('文件里有 alpha 和 beta。').length - 1 === 1)
  check('answered approval disappears', !viewport().includes('需要你的批准'))
  check('collapsed output is bounded', viewport().includes('pty-output-01') && !viewport().includes('pty-output-08'))
  check('synchronized frame updates are emitted', raw.includes('\x1b[?2026h') && raw.includes('\x1b[?2026l'))
  capture('06-result-collapsed')
  check('successful read stays a compact summary', !/1→alpha|2→beta/.test(viewport()))
  for (let iteration = 0; iteration < 3; iteration++) {
    await key('\x0f')
    await waitFor('expanded tool output', text => text.includes('pty-output-08'))
    check(`tool expansion ${iteration + 1} updates original block`, viewport().split('pty-output-01').length - 1 === 1 && viewport().split('pty-output-08').length - 1 === 1)
    check(`tool expansion ${iteration + 1} preserves composer`, sameGeometry(geometry(), fixed))
    if (!iteration) capture('07-tool-expanded')
    await key('\x0f')
    await waitFor('collapsed tool output', text => !text.includes('pty-output-08') && text.includes('pty-output-01'))
    check(`tool collapse ${iteration + 1} has no appended detail copy`, !viewport().includes('完整输出') && sameGeometry(geometry(), fixed))
  }
  capture('08-tool-collapsed-again')
  await key('\x14')
  await waitFor('expanded thinking', text => text.includes('先读一下文件。'))
  check('thinking expands in its original location', viewport().split('先读一下文件。').length - 1 === 1 && sameGeometry(geometry(), fixed))
  await key('\x14')
  await key('\x1b[1;5F')

  provider.enqueue(
    { toolCalls: [{ name: 'run_command', arguments: { command: 'printf "VISUAL-ERROR stderr\\n" >&2\nexit 7' } }] },
    { text: 'ERROR-FINAL 退出状态已保留。', delayMs: 5 },
  )
  await send('验证失败命令的视觉层级')
  await waitFor('error command approval', text => text.includes('需要你的批准'))
  capture('matrix-error-approval')
  await key('1')
  await waitFor('error command result', text => text.includes('ERROR-FINAL') && !activity())
  check('failed command keeps exit status and stderr visible', viewport().includes('7') && viewport().includes('VISUAL-ERROR'))
  capture('matrix-error-result')

  provider.enqueue(
    { toolCalls: [{ name: 'edit_file', arguments: { path: 'notes.txt', old_content: 'alpha', new_content: 'alpha refined\nnew evidence line' } }] },
    { text: 'DIFF-FINAL 文件修改已完成。', delayMs: 5 },
  )
  await send('修改 notes.txt 并展示变更')
  await waitFor('diff approval', text => text.includes('需要你的批准'))
  capture('matrix-diff-approval')
  await key('1')
  await waitFor('diff completion', text => text.includes('DIFF-FINAL') && !activity())
  check('approved file edit preserves exact change', readFileSync(join(workspace, 'notes.txt'), 'utf8') === 'alpha refined\nnew evidence line\nbeta\n')
  capture('matrix-diff-result')

  const longAnswer = Array.from({ length: 70 }, (_, index) => `stream-row-${String(index + 1).padStart(3, '0')} 阅读锚点内容 stays stable.`).join('\n\n') + '\n\nSTREAM-FINAL-DONE'
  provider.enqueue({ text: longAnswer, delayMs: 12 })
  await send('生成长内容来验证阅读锚点')
  await waitFor('long stream is scrollable', text => text.includes('stream-row-030') && !text.includes('STREAM-FINAL-DONE'))
  await key('\x1b[5~')
  const reading = visibleLines().slice(2, fixed.upper - 1).join('\n'), receivedBefore = raw.length
  capture('09-reading-paused')
  await sleep(650)
  await drain()
  check('PageUp freezes reading while new tokens arrive', raw.length > receivedBefore && visibleLines().slice(2, fixed.upper - 1).join('\n') === reading)
  check('streaming leaves composer anchored', sameGeometry(geometry(), fixed))
  await key('\x1b[1;5F')
  await waitFor('Ctrl+End follows final output', text => text.includes('STREAM-FINAL-DONE') && !activity(), 30_000)
  check('Ctrl+End returns to latest', viewport().includes('stream-row-070') && !viewport().includes('stream-row-001'))
  check('alternate screen does not grow scrollback', terminal.buffer.active.length === rows)
  capture('10-latest-complete')
  for (const width of [60, 120, 90]) {
    await resize(width)
    await waitFor(`resize to ${width}`, text => text.includes('STREAM-FINAL-DONE') && text.includes(t('input.placeholder')))
    check(`resize ${width} keeps one fixed composer`, viewport().split(t('input.placeholder')).length - 1 === 1 && sameGeometry(geometry(), fixed))
    check(`resize ${width} has no right-edge overflow`, visibleLines().every(line => stringWidth(line) <= columns - 1))
    capture(`11-resize-${width}`)
  }

  const requestCount = provider.requests.length
  const paste = Array.from({ length: 180 }, (_, index) => `paste-${index} 中文👩‍💻\x1b[2J`).join('\n') + '\nPASTE-END'
  await key(`\x1b[200~${paste}\x1b[201~`)
  await waitFor('large paste end', text => text.includes('PASTE-END'))
  const pasted = geometry()
  check('bracketed paste never submits', provider.requests.length === requestCount)
  check('large paste stays within composer', pasted.lower - pasted.upper <= 7 && terminal.buffer.active.cursorY < pasted.lower && terminal.buffer.active.cursorY > pasted.upper)
  check('pasted terminal controls cannot escape frame', terminal.buffer.active.type === 'alternate' && pasted.upper > 0 && pasted.lower > pasted.upper && terminal.buffer.active.length === rows)
  capture('12-paste-clipped')
  await key('\x03')
  await waitFor('paste cleared', text => text.includes(t('input.placeholder')) && !text.includes('PASTE-END'))
  check('clearing paste restores composer', sameGeometry(geometry(), fixed))

  const rawBeforeAnsi = raw.length
  provider.enqueue({ text: 'SAFE-ANSI-START\x1b[2J\x1b[?1049l\x1b]8;;https://example.invalid\x07链接\x1b]8;;\x07 SAFE-ANSI-END', delayMs: 4 })
  await send('验证不可信终端控制字符')
  await waitFor('sanitized model output', text => text.includes('SAFE-ANSI-END') && !activity())
  const ansiOutput = new Set(raw.slice(rawBeforeAnsi))
  check('model cannot emit clear-screen, alternate-exit or OSC', !ansiOutput.has('\x1b[2J') && !ansiOutput.has('\x1b[?1049l') && !ansiOutput.has('\x1b]8'))
  check('sanitized model text stays visible', viewport().includes('SAFE-ANSI-START') && terminal.buffer.active.type === 'alternate')
  capture('13-safe-ansi')

  provider.enqueue(
    { toolCalls: [{ name: 'run_command', arguments: { command: 'printf denied > should-not-exist.txt' } }] },
    { text: 'DENY-FINAL 我会遵守拒绝决定。', delayMs: 4 },
  )
  await send('请求一个需要拒绝的命令')
  await waitFor('deny approval request', text => text.includes('需要你的批准'))
  await key('4')
  await waitFor('deny reason editor', text => text.includes('告诉 FluxAgent 原因'))
  await send('PTY 拒绝理由')
  await waitFor('denied run completion', text => text.includes('DENY-FINAL') && !activity())
  check('denied command never executes', !existsSync(join(workspace, 'should-not-exist.txt')))
  check('denial visible and approval removed', !viewport().includes('需要你的批准') && /拒绝|批准|permission|denied/i.test(viewport()))
  capture('14-approval-denied')

  const tableSource = '# 宽度与对齐\n\n| 文件 | 状态 | 说明 |\n| --- | --- | --- |\n| src/components/ConversationRenderer.tsx | 完成 | 中文与 very-long-unbroken-identifier-for-wrap-check-1234567890 |\n| src/terminal/viewport.ts | 检查中 | 保留阅读锚点与字素边界 |\n| docs/visual-review.md | 已验证 | TABLE-CELL-END |\n\n```ts\nconst 世界 = "wrap and indentation";\n  console.log(世界);\n```\n\nTABLE-FINAL'
  provider.enqueue({ text: tableSource, delayMs: 2 })
  await send('展示表格与代码块来验证窄屏排版')
  await waitFor('table canonical result', text => text.includes('TABLE-FINAL') && !activity())
  for (const [width, height] of [[80, 24], [120, 40], [40, 14], [90, 30]]) {
    await resize(width!, height!)
    await key('\x1b[1;5F')
    await waitFor('table retained after resize', text => text.includes('TABLE-FINAL'))
    check(`table ${width}x${height} preserves cursor frame`, terminal.buffer.active.length === rows && visibleLines().every(line => stringWidth(line) <= columns - 1))
    capture(`matrix-table-${width}x${height}`)
    if (width === 120) check('wide table retains its complete final cell and code', viewport().includes('TABLE-CELL-END') && viewport().includes('console.log'))
    if (width === 40) { await key('\x1b[5~'); capture('matrix-table-40x14-reading'); await key('\x1b[1;5F') }
  }

  await send('/new')
  await waitFor('new conversation', text => text.includes('已新建会话'))
  check('/new replaces history', !viewport().includes('DENY-FINAL') && !viewport().includes('TABLE-FINAL') && !viewport().includes('STREAM-FINAL-DONE'))
  const newNotice = visibleLines().find(line => line.trim() === t('conversation.new'))
  check('new-conversation notice starts at the transcript left edge', newNotice?.indexOf(t('conversation.new')) === 1)
  await send('/help')
  await key('\x1b[1;5H')
  const helpHeading = t('app.help').split('\n')[0]!
  await waitFor('help content', text => text.includes(helpHeading) && text.includes('/new'))
  const helpTitle = visibleLines().find(line => line.trim() === '── FluxAgent ──')
  check('help title starts at the transcript left edge', helpTitle?.indexOf('── FluxAgent') === 1)
  const helpSection = visibleLines().find(line => line.trim() === helpHeading)
  check('help section starts at the transcript left edge', helpSection?.indexOf(helpHeading) === 1)
  for (const label of ['/new', '/model', 'Enter', 'Shift+Tab', 'Ctrl+O', 'PageUp']) {
    const line = visibleLines().find(line => line.trimStart().startsWith(label))
    check(`help ${label} begins at physical column one`, line?.indexOf(label) === 1)
  }
  capture('matrix-help-left-90x30')
  for (const [width, height] of [[80, 24], [40, 14]]) {
    await resize(width!, height!)
    await key('\x1b[1;5H')
    const line = visibleLines().find(line => line.trim() === helpHeading)
    check(`help ${width}x${height} keeps the section flush left`, line?.indexOf(helpHeading) === 1)
    capture(`matrix-help-left-${width}x${height}`)
  }
  await resize(90, 30)
  await key('\x1b[1;5F')
  await send('/vibe')
  await key('\x1b[1;5F')
  const vibeNotice = t('mode.changed', { mode: t('status.mode.vibe') })
  await waitFor('mode-change notice', text => text.includes(vibeNotice))
  for (const [width, height] of [[90, 30], [80, 24], [40, 14]]) {
    await resize(width!, height!)
    await key('\x1b[1;5F')
    const line = visibleLines().find(line => line.trim() === vibeNotice)
    check(`mode notice ${width}x${height} starts at physical column one`, line?.indexOf(vibeNotice) === 1)
    capture(`matrix-notice-vibe-left-${width}x${height}`)
  }
  await resize(90, 30)
  await send('/resume')
  await waitFor('history picker', text => text.includes('历史会话') && text.includes('读一下'))
  capture('15-history-picker')
  await key('\r')
  await waitFor('restored conversation', text => text.includes('已打开') && text.includes('TABLE-FINAL'))
  check('/resume restores one owned viewport', viewport().includes('TABLE-FINAL') && terminal.buffer.active.length === rows)
  await key('\x1b[1;5H')
  await waitFor('restored first prompt', text => text.includes('读一下 notes.txt 然后执行命令'))
  check('restored original prompt appears once', visibleLines().filter(line => line === ` › ${prompt}`).length === 1)
  capture('16-restored-history-start')
  await key('\x1b[1;5F')
  await waitFor('restored latest', text => text.includes('TABLE-FINAL'))
  capture('17-restored-latest')
  await key('\x03')
  await waitFor('exit confirmation', text => text.includes('再按一次 Ctrl+C'))
  await key('\x03')
  const deadline = Date.now() + 10_000
  while (exitCode === null && Date.now() < deadline) await sleep(30)
  await drain()
  check('double Ctrl+C exits successfully', exitCode === 0)
  check('exit restores normal screen', terminal.buffer.active.type === 'normal')
  const exit = /FLUXAGENT_PTY_EXIT:(\d+)\t([^\t\r\n]+)\t([^\t\r\n]+)/.exec(raw)
  check('exact termios state restored', Boolean(exit && exit[1] === '0' && exit[2] === exit[3]))
  for (const [label, enable, disable] of [
    ['cursor', '\x1b[?25l', '\x1b[?25h'], ['paste', '\x1b[?2004h', '\x1b[?2004l'],
    ['mouse buttons', '\x1b[?1000h', '\x1b[?1000l'], ['SGR mouse', '\x1b[?1006h', '\x1b[?1006l'],
    ['alternate screen', '\x1b[?1049h', '\x1b[?1049l'],
  ]) check(`${label} protocol restored`, raw.lastIndexOf(disable!) > raw.lastIndexOf(enable!))
  check('test key absent from all terminal bytes', !raw.includes('pty-secret-key'))
} catch (caught) {
  const message = caught instanceof Error ? caught.message : String(caught)
  failures.push(message)
  console.error(message)
  capture('failure')
} finally {
  if (exitCode === null) child.kill()
  await provider.stop()
  writeFileSync(join(artifacts, 'report.json'), JSON.stringify({ passed: !failures.length, checks, failures, captures, exitCode }, null, 2))
  writeFileSync(join(artifacts, 'terminal-output.json'), JSON.stringify(raw.replaceAll('pty-secret-key', '[redacted test key]')))
  writeFileSync(join(artifacts, 'last-screen.txt'), viewport())
  const gallery = captures.map(frame => `<section><h2>${xml(frame.name)}</h2><img src="${frame.name}.svg" alt="Actual PTY cells: ${xml(frame.name)}"/></section>`).join('')
  writeFileSync(join(artifacts, 'index.html'), `<!doctype html><meta charset="utf-8"><title>FluxAgent actual PTY frames</title><style>body{background:#202126;color:#eee;font:15px system-ui;margin:32px}section{margin-bottom:40px}h2{font-size:15px;font-weight:500}img{max-width:100%;border:1px solid #45454c}</style><h1>FluxAgent actual PTY frames</h1><p>Built binary, decoded by xterm. Images are drawn from captured terminal cells.</p>${gallery}`)
  const comparison = ['03-ready', '05-approval-allow', '06-result-collapsed', '07-tool-expanded'].map(name => `<section><h2>${name}</h2><div class="pair"><figure><figcaption>Before · 90×30 · original dark mapping</figcaption><img src="before/${name}.svg" alt="Before actual PTY ${name}"/></figure><figure><figcaption>After · 90×30 · current mapping</figcaption><img class="mapped" data-dark="after/${name}.dark.svg" data-light="after/${name}.light.svg" src="after/${name}.dark.svg" alt="After actual PTY ${name}"/></figure></div></section>`).join('')
  const afterGallery = captures.map(frame => `<section><h2>${xml(frame.name)} · ${frame.columns}×${frame.rows}</h2><img class="mapped" data-dark="after/${frame.name}.dark.svg" data-light="after/${frame.name}.light.svg" src="after/${frame.name}.dark.svg" alt="Actual PTY cells ${xml(frame.name)}"/></section>`).join('')
  writeFileSync(join(visualRoot, 'report.json'), JSON.stringify({ passed: !failures.length, checks, failures, captures, exitCode, mapping: 'Actual terminal cells, explicit RGB retained; default/ANSI palette rendered with labeled dark/light display mappings, not native Terminal.app pixel screenshots.' }, null, 2))
  writeFileSync(join(visualRoot, 'index.html'), `<!doctype html><html><meta charset="utf-8"><title>FluxAgent before and after · actual PTY cells</title><style>body{background:#202126;color:#eee;font:14px system-ui;margin:32px}header{position:sticky;top:0;background:#202126;padding:12px 0;z-index:1}h1{font-size:24px}section{margin:32px 0 50px}h2{font-size:15px;font-weight:600}img{max-width:100%;display:block;border:1px solid #52545c}figure{margin:0;min-width:0}figcaption{margin:0 0 10px;color:#bbb}.pair{display:grid;grid-template-columns:1fr 1fr;gap:20px}button{padding:8px 14px;margin-right:8px;border:1px solid #777;background:transparent;color:inherit;border-radius:5px}p{max-width:100ch;line-height:1.6}@media(max-width:850px){.pair{grid-template-columns:1fr}}</style><header><h1>FluxAgent · before and after</h1><button onclick="setMapping('dark')">Dark mapping</button><button onclick="setMapping('light')">Light mapping</button><span id="mapping">Dark mapping</span></header><p>Every frame comes from the built CLI running in a real PTY and decoded by xterm. Content, cell positions, bold/dim/italic and explicit colors are retained. Dark/light buttons change only the display mapping for default foreground/background and ANSI palette colors. These are cell visualizations, not native Terminal.app pixel screenshots. Before frames are frozen from the previous run.</p><p>${checks.filter(item => item.passed).length}/${checks.length} checks passed; ${failures.length} failures. <a href="report.json">Read report</a></p>${comparison}<h1>After · full visual matrix</h1>${afterGallery}<script>function setMapping(name){document.querySelectorAll('img.mapped').forEach(image=>image.src=image.dataset[name]);document.getElementById('mapping').textContent=name==='light'?'Light mapping':'Dark mapping'}</script></html>`)
  const startupFrames = captures.filter(frame => frame.name.startsWith('startup-'))
  writeFileSync(join(startupRoot, 'report.json'), JSON.stringify({ passed: !failures.length, checks, failures, captures: startupFrames, binarySha256: binaryDigest, productVersion, mapping: 'Actual PTY cells; labeled dark/light default and ANSI palette mappings, not native Terminal.app screenshots.' }, null, 2))
  const startupPairs = startupFrames.filter(frame => !frame.name.includes('first-message')).map(frame => `<section><h2>${frame.columns}×${frame.rows}</h2><div class="pair"><figure><figcaption>Before · actual previously built binary</figcaption><img class="mapped" data-dark="before/${frame.name}.dark.svg" data-light="before/${frame.name}.light.svg" src="before/${frame.name}.dark.svg"/></figure><figure><figcaption>After · actual newly built binary</figcaption><img class="mapped" data-dark="after/${frame.name}.dark.svg" data-light="after/${frame.name}.light.svg" src="after/${frame.name}.dark.svg"/></figure></div></section>`).join('')
  const firstMessage = startupFrames.filter(frame => frame.name.includes('first-message')).map(frame => `<section><h2>After the first actual message · ${frame.columns}×${frame.rows}</h2><img class="mapped" data-dark="after/${frame.name}.dark.svg" data-light="after/${frame.name}.light.svg" src="after/${frame.name}.dark.svg"/></section>`).join('')
  writeFileSync(join(startupRoot, 'index.html'), `<!doctype html><meta charset="utf-8"><title>FluxAgent startup identity · actual PTY comparison</title><style>body{background:#202126;color:#eee;font:14px system-ui;margin:28px}header{position:sticky;top:0;background:#202126;padding:12px 0}h1{font-size:23px}h2{font-size:15px}.pair{display:grid;grid-template-columns:1fr 1fr;gap:18px}figure{margin:0;min-width:0}figcaption{margin:8px 0;color:#bbb}img{display:block;max-width:100%;border:1px solid #52545c}section{margin:32px 0}button{padding:8px 14px;background:transparent;color:inherit;border:1px solid #777;border-radius:5px;margin-right:8px}p{max-width:110ch;line-height:1.6}@media(max-width:900px){.pair{grid-template-columns:1fr}}</style><header><h1>FluxAgent startup identity · 2026-11-06</h1><button onclick="mapping('dark')">Dark mapping</button><button onclick="mapping('light')">Light mapping</button></header><p>Before and after are captured from real CLI binaries in a PTY, decoded into terminal cells. Display mappings retain cell geometry, intensity and explicit colors. Default and ANSI palette colors map to the selected dark/light display. These are terminal-cell visualizations, not native Terminal.app pixel screenshots. No reference artwork is used in the FluxAgent output.</p><p>${checks.filter(item => item.passed).length}/${checks.length} checks passed · <a href="report.json">report and binary identity</a></p>${startupPairs}${firstMessage}<script>function mapping(mode){document.querySelectorAll('img.mapped').forEach(image=>image.src=image.dataset[mode])}</script>`)
  if (process.platform === 'darwin') for (const frame of captures.filter(frame => frame.name.startsWith('matrix-') || frame.name.startsWith('startup-') || /^(03|05|06|07)-/.test(frame.name))) {
    for (const mapping of ['dark', 'light']) {
      const svg = join(afterFrames, `${frame.name}.${mapping}.svg`)
      execFileSync('/usr/bin/sips', ['-s', 'format', 'png', svg, '--out', svg.replace(/\.svg$/, '.png')], { stdio: 'ignore' })
      if (frame.name.startsWith('startup-')) {
        const startupSvg = join(startupAfter, `${frame.name}.${mapping}.svg`)
        execFileSync('/usr/bin/sips', ['-s', 'format', 'png', startupSvg, '--out', startupSvg.replace(/\.svg$/, '.png')], { stdio: 'ignore' })
      }
    }
  }
  rmSync(root, { recursive: true, force: true })
  terminal.dispose()
}
if (failures.length) {
  console.error(`\n${failures.length} check(s) failed. Evidence: ${artifacts}`)
  process.exit(1)
}
console.log(`\nPTY smoke passed: ${checks.length} checks. Actual terminal frames: ${artifacts}`)
