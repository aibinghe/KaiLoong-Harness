import chalk from 'chalk'
import type { GeekArsenalSummary } from '@fluxos/geek'
import { getLocale } from '../i18n'
import { displayWidth, padEndAnsi, truncateAnsi } from '../terminal/index.js'
import { FLUX_MARK_RED_COMPACT } from './brandMark.js'
import { cleanModelName } from './format.js'
import { pairedLine } from './layout.js'
import { fgRgb, glyphs, lerpRgb, theme, type RGB } from './theme.js'

export const GEEK_BOOT_DURATION_MS = 1_550

/** Minimum on-screen time so a fast acknowledgment still reads as a deterministic kernel bring-up. */
export const GEEK_BOOT_MIN_VISIBLE_MS = 900

export type GeekBootPhase = 'injecting' | 'awaiting' | 'acknowledged' | 'degraded' | 'failed'

export interface GeekBootRenderOptions {
  width: number
  height: number
  elapsedMs: number
  conversationId: string
  model: string
  /** Host-reported load phase; drives the readiness cascade instead of the clock. */
  phase?: GeekBootPhase | null
  /** The model's boot reply once acknowledged. */
  bootReply?: string
  /** Failure reason when `phase` is `failed`. */
  bootError?: string
}

const HEX_DIGITS = '0123456789ABCDEF'
const CRIMSON_CORE: RGB = [255, 46, 84]
const AMBER_PHOSPHOR: RGB = [251, 146, 60]
const TRACE_DIM: RGB = [96, 20, 38]

function deterministicHash(a: number, b: number, c: number): number {
  let n = (a * 374761393 + b * 668265263 + c * 2147483647) | 0
  n = ((n ^ (n >>> 13)) * 1274126177) | 0
  return (n ^ (n >>> 16)) >>> 0
}

function hexWord(seed: number): string {
  let out = '0x'
  for (let i = 0; i < 4; i++) {
    out += HEX_DIGITS[(seed >>> (i * 4)) & 0xf]!
  }
  return out
}

function decodeIdentifier(target: string, ratio: number, seed: number): string {
  if (ratio >= 1) return target
  const chars = [...target]
  const settled = Math.floor(chars.length * Math.max(0, ratio))
  return chars
    .map((ch, idx) => {
      if (ch === ' ' || ch === '·' || ch === '/' || ch === ':') return ch
      if (idx < settled) return ch
      return HEX_DIGITS[deterministicHash(idx, seed, chars.length) & 0xf]!
    })
    .join('')
}

function centerLine(content: string, width: number): string {
  const w = displayWidth(content)
  if (w >= width) return truncateAnsi(content, width, '…')
  const left = Math.floor((width - w) / 2)
  return ' '.repeat(left) + content + ' '.repeat(Math.max(0, width - w - left))
}

function phaseProgress(phase: GeekBootPhase | null | undefined, elapsedMs: number): number | null {
  switch (phase) {
    case 'injecting': return Math.min(0.38, elapsedMs / (GEEK_BOOT_DURATION_MS * 2.6))
    case 'awaiting': return Math.min(0.92, 0.38 + elapsedMs / (GEEK_BOOT_DURATION_MS * 2))
    case 'acknowledged': return 1
    case 'degraded': return 1
    case 'failed': return Math.min(0.92, 0.38 + elapsedMs / (GEEK_BOOT_DURATION_MS * 2))
    default: return null
  }
}

/** Subtle peripheral hex memory-address rail for wide monitors (pwndbg / kernel debugger aesthetic). */
function hexTraceMargin(width: number, row: number, tick: number, active: boolean, alignRight = false): string {
  if (width < 10) return ' '.repeat(Math.max(0, width))
  const addr = hexWord(((row + 1) * 0x10 + tick * 4 + (alignRight ? 0x8000 : 0)) & 0xffff)
  const paint = active ? fgRgb(TRACE_DIM, chalk.dim) : theme.muted
  const wordA = HEX_DIGITS[deterministicHash(row, tick, alignRight ? 5 : 1) & 0xf]!
    + HEX_DIGITS[deterministicHash(row, tick, alignRight ? 6 : 2) & 0xf]!
  const wordB = HEX_DIGITS[deterministicHash(row, tick, alignRight ? 7 : 3) & 0xf]!
    + HEX_DIGITS[deterministicHash(row, tick, alignRight ? 8 : 4) & 0xf]!
  const raw = width < 16 ? addr : (alignRight ? `${wordA}${wordB} ${addr}` : `${addr} ${wordA}${wordB}`)
  const rendered = paint(raw)
  if (!alignRight) return padEndAnsi(rendered, width)
  const pad = Math.max(0, width - displayWidth(rendered))
  return ' '.repeat(pad) + rendered
}

/**
 * Renders a borderless, engineering-grade Security Kernel Bring-Up Console
 * inspired by `pwndbg`, `radare2`, and Linux/UEFI subsystem telemetry:
 * - Zero legacy DOS `╔═══╗` boxes or chaotic ASCII rain
 * - Hairline architectural rules (`▔` / `─`), `▎` telemetry spine, hex-indexed `[  OK  ]` / `[ SYNC ]` checks
 * - Real-time synchronization with the host's `<geek_boot_handshake>` state machine
 */
export function renderGeekBootOverlay({
  width,
  height,
  elapsedMs,
  conversationId,
  model,
  phase = null,
  bootReply,
  bootError,
}: GeekBootRenderOptions): string[] {
  const safeW = Math.max(16, Math.floor(width))
  const safeH = Math.max(4, Math.floor(height))
  const tick = Math.max(0, Math.floor(elapsedMs / 50))
  const clockProgress = Math.max(0, Math.min(1, elapsedMs / GEEK_BOOT_DURATION_MS))
  const progress = phaseProgress(phase, elapsedMs) ?? clockProgress
  const zh = getLocale() === 'zh-CN'

  if (safeH < 10 || safeW < 46) {
    const compactTitle = theme.brandBold('◈ RED CHAT // GEEK KERNEL')
    const barWidth = Math.max(8, Math.min(24, safeW - 14))
    const filled = Math.round(barWidth * progress)
    const gauge = theme.brand('━'.repeat(filled)) + theme.muted('─'.repeat(Math.max(0, barWidth - filled)))
    const rows = Array<string>(safeH).fill('')
    const mid = Math.max(0, Math.floor(safeH / 2) - 1)
    rows[mid] = centerLine(compactTitle, safeW)
    if (mid + 1 < safeH) rows[mid + 1] = centerLine(`${gauge} ${Math.round(progress * 100)}%`, safeW)
    return rows
  }

  // Stage 1 (0..260ms): Clean precision bus scanline lock-on
  if (elapsedMs < 260) {
    const rows = Array<string>(safeH).fill('')
    const mid = Math.floor(safeH / 2)
    const ratio = elapsedMs / 260
    const ruleSpan = Math.max(12, Math.floor(Math.min(76, safeW - 6) * ratio))
    const scanRule = fgRgb(CRIMSON_CORE, chalk.redBright)('━'.repeat(ruleSpan))
    const headline = `◈ RED CHAT // GEEK KERNEL · ${decodeIdentifier('ISOLATED SECURITY RUNTIME', ratio, tick)}`
    if (mid - 1 >= 0) rows[mid - 1] = centerLine(scanRule, safeW)
    rows[mid] = centerLine(theme.brandBold(headline), safeW)
    if (mid + 1 < safeH) rows[mid + 1] = centerLine(theme.muted(`BUS SYNC · ${conversationId.slice(0, 16)}`), safeW)
    return rows
  }

  // Stage 2 & 3: Architectural Borderless Kernel Bring-Up Panel
  const panelW = Math.min(88, safeW - 4)
  const sideMargin = Math.max(0, Math.floor((safeW - panelW) / 2))
  const decodeRatio = Math.min(1, (elapsedMs - 260) / 420)
  const cascade = phase ? progress : Math.max(0, Math.min(1, (elapsedMs - 480) / 880))

  const shortId = conversationId.slice(0, 16)
  const cleanModel = cleanModelName(model || 'UNCONFIGURED')
  const topAccent = theme.brand(glyphs.paneTop.repeat(panelW))
  const thinRule = theme.muted(glyphs.rule.repeat(panelW))

  const titleLeft = `${theme.brandBold(decodeIdentifier('FLUXAGENT // RED CHAT', decodeRatio, tick))}`
  const titleRight = theme.focus('[GEEK KERNEL · @fluxos/geek]')
  const metaLine = zh
    ? `${theme.muted('SESSION')} ${theme.heading(shortId)}  ${theme.muted('·')}  ${theme.muted('MODEL')} ${theme.heading(cleanModel)}  ${theme.muted('·')}  ${theme.brand('ISOLATED DOMAIN')}`
    : `${theme.muted('SESSION')} ${theme.heading(shortId)}  ${theme.muted('·')}  ${theme.muted('MODEL')} ${theme.heading(cleanModel)}  ${theme.muted('·')}  ${theme.brand('ISOLATED DOMAIN')}`
  const domainLine = theme.muted(
    zh
      ? 'PTES 资产测绘 · CWE 源码污点审计 · OWASP WSTG · DFIR 威胁取证 · 密码与二进制逆向'
      : 'PTES RECON · CWE SAST · OWASP WSTG · DFIR & ATT&CK · CRYPTO & BINARY TRIAGE',
  )

  const headerWidth = Math.max(12, panelW - FLUX_MARK_RED_COMPACT.width - 3)
  const emblemRows = [
    `${theme.brandBold(FLUX_MARK_RED_COMPACT.rows[0]!)}   ${pairedLine(titleLeft, titleRight, headerWidth)}`,
    `${fgRgb(AMBER_PHOSPHOR, chalk.yellow)(FLUX_MARK_RED_COMPACT.rows[1]!)}   ${truncateAnsi(metaLine, headerWidth, '…')}`,
    `${theme.brandDeep(FLUX_MARK_RED_COMPACT.rows[2]!)}   ${truncateAnsi(domainLine, headerWidth, '…')}`,
  ]

  const subsystems = zh
    ? [
        ['0x01', 'KERNEL', '@fluxos/geek 隔离会话域与进程内 MCP 总线已挂载'],
        ['0x02', 'REDKIT', '8 项原生安全探针在线 (SAST / Recon / HTTP / DFIR / Codec / Forge)'],
        ['0x03', 'CORPUS', '167 条 CVE/PoC 漏洞判据索引已装载 (9 组 /kb-* 知识库)'],
        ['0x04', 'MODULES', '8 套攻防与逆向工程规程 (/sec-*) · 5 套零依赖分析脚本'],
        ['0x05', 'CHANNEL', phase === 'acknowledged'
          ? `上下文策略注入完成 · 模型握手确认 (${(bootReply ?? 'OK').replace(/\s+/g, ' ').trim().slice(0, 16)})`
          : phase === 'degraded'
            ? '上下文策略已注入 · 按降级态解锁会话'
            : phase === 'failed'
              ? `信道握手异常 · ${(bootError ?? 'failed').replace(/\s+/g, ' ').trim().slice(0, 32)}`
              : '安全研究域上下文注入与模型信道同步握手中…'],
      ] as const
    : [
        ['0x01', 'KERNEL', '@fluxos/geek isolated domain & in-process MCP bus mounted'],
        ['0x02', 'REDKIT', '8 native security probes online (SAST / Recon / HTTP / DFIR / Codec)'],
        ['0x03', 'CORPUS', '167 CVE/PoC advisories indexed across 9 /kb-* corpus modules'],
        ['0x04', 'MODULES', '8 security engineering playbooks (/sec-*) · 5 analysis scripts'],
        ['0x05', 'CHANNEL', phase === 'acknowledged'
          ? `Context policy verified · model ACK (${(bootReply ?? 'OK').replace(/\s+/g, ' ').trim().slice(0, 16)})`
          : phase === 'degraded'
            ? 'Context policy active · unlocked without explicit ACK token'
            : phase === 'failed'
              ? `Handshake fault · ${(bootError ?? 'failed').replace(/\s+/g, ' ').trim().slice(0, 32)}`
              : 'Synchronizing isolated research context & model handshake…'],
      ] as const

  const logRows = subsystems.map(([addr, name, detail], idx) => {
    const isLast = idx === subsystems.length - 1
    const threshold = (idx + 1) / (subsystems.length + 0.2)
    const done = isLast
      ? (phase === 'acknowledged' || phase === 'degraded' || (!phase && cascade >= 0.96))
      : cascade >= threshold
    const fault = isLast && phase === 'failed'
    const active = !done && !fault && cascade >= idx / (subsystems.length + 0.2)

    const badge = fault
      ? theme.error('[ FAIL ]')
      : done
        ? (isLast && phase === 'degraded' ? theme.warning('[ WARN ]') : theme.ok('[  OK  ]'))
        : active
          ? theme.focus('[ SYNC ]')
          : theme.muted('[ WAIT ]')
    const spine = done ? theme.brand(glyphs.quoteBar) : active ? theme.focus(glyphs.quoteBar) : theme.muted(glyphs.quoteBar)
    const nameCell = done
      ? theme.heading(name.padEnd(8))
      : active
        ? theme.focusBold(name.padEnd(8))
        : theme.muted(name.padEnd(8))
    const detailCell = fault
      ? theme.error(detail)
      : done
        ? detail
        : active
          ? theme.focus(detail)
          : theme.muted(detail)
    return truncateAnsi(`${spine} ${theme.muted(addr)}  ${badge}  ${nameCell}  ${detailCell}`, panelW, '…')
  })

  const stateLabels: Record<GeekBootPhase, string> = {
    injecting: 'STATE // INJECTING',
    awaiting: 'STATE // HANDSHAKE',
    acknowledged: 'STATE // ARMED',
    degraded: 'STATE // ARMED (DEGRADED)',
    failed: 'STATE // FAULT',
  }
  const stateRaw = phase ? stateLabels[phase] : (progress >= 0.98 ? 'STATE // ARMED' : 'STATE // BRING-UP')
  const stateStyled = phase === 'acknowledged' || (!phase && progress >= 0.98)
    ? theme.ok(stateRaw)
    : phase === 'failed'
      ? theme.error(stateRaw)
      : theme.focusBold(stateRaw)

  const pctText = `${String(Math.round(progress * 100)).padStart(3)}%`
  const gaugeBudget = Math.max(12, panelW - displayWidth(stateRaw) - pctText.length - 6)
  const filled = Math.round(gaugeBudget * progress)
  const sweepColor = lerpRgb(CRIMSON_CORE, AMBER_PHOSPHOR, (Math.sin(tick * 0.5) + 1) / 2)
  const bar = fgRgb(sweepColor, chalk.redBright)('━'.repeat(filled)) + theme.muted('─'.repeat(Math.max(0, gaugeBudget - filled)))
  const footerBar = pairedLine(`${stateStyled}  ${bar}`, theme.brandBold(pctText), panelW)

  const hintLine = zh
    ? theme.muted('◈ 独立安全工程终端初始化中 · 按 Esc 或空格键直接进入工作台')
    : theme.muted('◈ Initializing isolated security console · press Esc or Space to enter')

  const panelRows: string[] = [
    topAccent,
    ...emblemRows.map(line => padEndAnsi(truncateAnsi(line, panelW, '…'), panelW)),
    thinRule,
    ...logRows.map(line => padEndAnsi(line, panelW)),
    thinRule,
    padEndAnsi(footerBar, panelW),
    '',
    centerLine(hintLine, panelW),
  ]

  const startTop = Math.max(0, Math.floor((safeH - panelRows.length) / 2))
  const out: string[] = []
  for (let r = 0; r < safeH; r++) {
    const idx = r - startTop
    if (idx >= 0 && idx < panelRows.length) {
      const core = panelRows[idx]!
      if (sideMargin >= 14 && idx > 0 && idx < panelRows.length - 2) {
        const rightSpan = Math.max(0, safeW - sideMargin - panelW)
        const leftTrace = hexTraceMargin(sideMargin - 2, r, tick, progress < 1, false)
        const rightTrace = rightSpan >= 14
          ? `  ${hexTraceMargin(rightSpan - 2, r, tick, progress < 1, true)}`
          : ' '.repeat(rightSpan)
        out.push(`${leftTrace}  ${core}${rightTrace}`)
      } else {
        out.push(' '.repeat(sideMargin) + core + ' '.repeat(Math.max(0, safeW - sideMargin - displayWidth(core))))
      }
    } else {
      out.push('')
    }
  }
  return out
}

const PROBE_SPECS_ZH: Record<string, { short: string; full: string }> = {
  redkit__arsenal_catalog: {
    short: '挂载探针与工具链盘点',
    full: '运行时安全探针、分析脚本、攻防规程与宿主机工具链盘点',
  },
  redkit__recon_probe: {
    short: 'DNS/TCP/TLS 资产测绘',
    full: 'DNS 记录枚举、TCP 端口探活、Banner 抓取与 X.509 证书链审计',
  },
  redkit__http_security_audit: {
    short: 'OWASP WSTG 响应头审计',
    full: 'OWASP WSTG 响应头、Cookie 安全属性、CORS 反射与暴露面评估',
  },
  redkit__code_sec_scan: {
    short: 'SAST 污点与凭据扫描',
    full: '源码静态污点扫描 (SAST)、硬编码凭据、弱密码学与注入检测 (CWE)',
  },
  redkit__cyber_codec: {
    short: '密码编码与 JWT 审计',
    full: '多级编码流水线、XOR/ROT 变换、JWT 签名审计、哈希与信息熵分析',
  },
  redkit__log_threat_hunt: {
    short: 'DFIR 日志威胁取证',
    full: '访问日志威胁狩猎与攻击特征提取 (SQLi/XSS/LFI/JNDI/SSRF · ATT&CK)',
  },
  redkit__detection_rule_forge: {
    short: 'Sigma/YARA/Nuclei 构建',
    full: 'Sigma、YARA 与 Nuclei 检测/验证规则构建及工作区样本实测',
  },
  redkit__run_tactical_script: {
    short: '内置安全脚本受控执行',
    full: '零依赖内置安全分析脚本源码检视、工作区导出与受控执行',
  },
}

const PROBE_SPECS_EN: Record<string, { short: string; full: string }> = {
  redkit__arsenal_catalog: {
    short: 'Runtime & host inventory',
    full: 'Inventory mounted probes, analysis scripts, playbooks & host CLI toolchain',
  },
  redkit__recon_probe: {
    short: 'DNS/TCP/TLS recon probe',
    full: 'Bounded DNS enumeration, TCP reachability, banner grab & X.509 chain audit',
  },
  redkit__http_security_audit: {
    short: 'OWASP WSTG HTTP audit',
    full: 'OWASP WSTG security headers, Cookie flags, CORS reflection & server posture',
  },
  redkit__code_sec_scan: {
    short: 'SAST taint & secret scan',
    full: 'Static SAST taint scan, hardcoded secrets, weak crypto & injection (CWE)',
  },
  redkit__cyber_codec: {
    short: 'Codec, JWT & entropy',
    full: 'Multi-stage codec pipeline, XOR/ROT, JWT audit, cryptographic hashes & entropy',
  },
  redkit__log_threat_hunt: {
    short: 'DFIR log threat hunt',
    full: 'Log forensics & threat hunting (SQLi/XSS/LFI/JNDI/SSRF · MITRE ATT&CK)',
  },
  redkit__detection_rule_forge: {
    short: 'Sigma/YARA/Nuclei forge',
    full: 'Sigma, YARA & Nuclei detection rule synthesis with live workspace validation',
  },
  redkit__run_tactical_script: {
    short: 'Sandboxed script runner',
    full: 'Inspect, export or execute bundled zero-dependency Node security scripts',
  },
}

const SCRIPT_SPECS_ZH: Record<string, string> = {
  'env-attack-surface': '宿主机运行环境、监听套接字、特权配置与凭据暴露面基线审计',
  'sbom-dep-audit': '供应链依赖树与锁文件风险审计 (npm / pnpm / PyPI / Go / Cargo)',
  'binary-elf-macho-triage': 'ELF / Mach-O / PE 二进制安全编译缓解机制、导入符号与高熵节分诊',
  'pcap-netflow-lite': 'HAR 与原始 HTTP 流量抓包凭据泄露、会话令牌及异常端点取证分析',
  'pentest-report-init': '符合 CVSS v3.1 与 OWASP 规范的结构化安全评估报告骨架生成器',
}

function pairGridRows(cells: string[], safeW: number): string[] {
  if (safeW < 92) return cells.map(cell => truncateAnsi(`  ${cell}`, safeW, '…'))
  const gap = safeW >= 140 ? 4 : 2
  const colW = Math.max(36, Math.floor((safeW - 2 - gap) / 2))
  const rows: string[] = []
  for (let i = 0; i < cells.length; i += 2) {
    const left = padEndAnsi(truncateAnsi(cells[i]!, colW, '…'), colW)
    const right = cells[i + 1] ? truncateAnsi(cells[i + 1]!, colW, '…') : ''
    rows.push(right ? `  ${left}${' '.repeat(gap)}${right}` : `  ${left}`.trimEnd())
  }
  return rows
}

/**
 * Formats `/arsenal` as a full-width, aligned Security Capability Manifest
 * separating MCP probes, analysis scripts, `/sec-*` playbooks, `/kb-*` CVE corpus, and host binaries.
 * Uses a CJK-aware 2-column grid on standard/wide terminals so the full manifest fits cleanly in one viewport
 * while scaling across wide monitors (`112`..`213+` cols).
 */
export function renderGeekArsenalManifest(
  arsenal: GeekArsenalSummary,
  conversationId: string,
  width: number,
): string {
  const zh = getLocale() === 'zh-CN'
  const safeW = Math.max(48, width)
  const wideSpec = safeW >= 148
  const playbooks = arsenal.skills.filter(skill => !skill.command.startsWith('/kb-'))
  const corpus = arsenal.skills.filter(skill => skill.command.startsWith('/kb-'))
  const totalBins = arsenal.hostBinaries.available.length + arsenal.hostBinaries.missing.length

  const summaryLine = zh
    ? `内核模块: ${arsenal.kernelModule} (${arsenal.codename})  ·  隔离域: ${conversationId.slice(0, 16)}  ·  挂载: ${arsenal.tools.length} 探针 / ${arsenal.scripts.length} 脚本 / ${playbooks.length} 规程 / ${corpus.length} CVE 库`
    : `Kernel: ${arsenal.kernelModule} (${arsenal.codename})  ·  Session: ${conversationId.slice(0, 16)}  ·  Mounted: ${arsenal.tools.length} probes / ${arsenal.scripts.length} scripts / ${playbooks.length} playbooks / ${corpus.length} CVE corpus`

  const probeSpecs = zh ? PROBE_SPECS_ZH : PROBE_SPECS_EN
  const probeNameW = wideSpec ? 29 : 27
  const probeCells = arsenal.tools.map(tool => {
    const spec = probeSpecs[tool]
    const desc = spec ? (wideSpec || safeW < 92 ? spec.full : spec.short) : ''
    return `◈ ${tool.padEnd(probeNameW)} ${desc}`
  })
  const probeRows = pairGridRows(probeCells, safeW)

  const scriptColW = 25
  const catColW = 15
  const scriptRows = arsenal.scripts.map(script => {
    const cat = `[${script.category}]`.padEnd(catColW)
    const localizedTitle = zh ? (SCRIPT_SPECS_ZH[script.id] ?? script.title) : script.title
    const detail = safeW >= 116 ? `${localizedTitle}  ${script.argsHint}` : localizedTitle
    return truncateAnsi(`  ▪ ${script.id.padEnd(scriptColW)} ${cat} ${detail}`, safeW, '…')
  })

  const cmdColW = wideSpec ? 20 : 18
  const playbookCells = playbooks.map(skill =>
    `▸ ${skill.command.padEnd(cmdColW)} ${wideSpec || safeW < 92 ? skill.description : skill.name}`,
  )
  const playbookRows = pairGridRows(playbookCells, safeW)

  const corpusCells = corpus.map(skill =>
    `▫ ${skill.command.padEnd(cmdColW)} ${wideSpec ? `${skill.name} — ${skill.description}` : skill.name}`,
  )
  const corpusRows = pairGridRows(corpusCells, safeW)

  const readyList = arsenal.hostBinaries.available.length ? arsenal.hostBinaries.available.join(', ') : '—'

  return [
    truncateAnsi(summaryLine, safeW, '…'),
    '',
    zh
      ? `内置 RedKit 安全探针 (In-Process MCP Probes · ${arsenal.tools.length} 项):`
      : `Built-in RedKit Probes (In-Process MCP · ${arsenal.tools.length}):`,
    ...probeRows,
    '',
    zh
      ? `零依赖安全分析脚本 (.fluxagent/redkit/scripts/ · ${arsenal.scripts.length} 套):`
      : `Zero-Dependency Analysis Scripts (.fluxagent/redkit/scripts/ · ${arsenal.scripts.length}):`,
    ...scriptRows,
    '',
    zh
      ? `攻防与逆向工程规程 (Security Engineering Playbooks · ${playbooks.length} 组):`
      : `Security Engineering Playbooks (${playbooks.length}):`,
    ...playbookRows,
    '',
    zh
      ? `本地漏洞情报与 PoC 知识库 (CVE & PoC Corpus · ${corpus.length} 组 / 167 条目):`
      : `Vulnerability & PoC Corpus (${corpus.length} modules / 167 entries):`,
    ...corpusRows,
    '',
    truncateAnsi(
      zh
        ? `宿主机安全工具链 (${arsenal.hostBinaries.available.length}/${totalBins} 已就绪): ${readyList}`
        : `Host Security Toolchain (${arsenal.hostBinaries.available.length}/${totalBins} ready): ${readyList}`,
      safeW,
      '…',
    ),
  ].join('\n')
}
