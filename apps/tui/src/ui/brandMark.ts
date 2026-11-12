/** Terminal reduction of FluxAgent's own three-plane ribbon mark.
 * Source: apps/desktop/build/brand/mark-transparent.png (1254×1254 RGBA).
 * SHA-256: 5972a10429bd067548c8f22c88d6d30a95299cbfb5ab30a06d2a7894eb2d6aaf
 * Alpha crop [148,235..1130,1043), sampled at 2×4 dots per cell with
 * 4×4 coverage samples per dot and a 0.34 threshold. These are frozen data,
 * with no runtime image I/O.
 *
 * remote-mark.svg was inspected too; its older twin-door emblem differs
 * from the desktop ribbon. This module consistently follows the desktop mark.
 */

export interface BrandMark {
  readonly width: number
  readonly height: number
  readonly rows: readonly string[]
}

export type BrandMarkVariant = 'compact' | 'tight'

export const FLUX_MARK_COMPACT: BrandMark = Object.freeze({
  width: 12,
  height: 5,
  rows: Object.freeze([
    "      ⢀⣀⣤⣴⠖⠁",
    "  ⣤⣴⣶⣿⠿⡟⠋⠁  ",
    "  ⠛⣋⣥⠖⠋⢰⣄   ",
    " ⣠⡾⠟⣵⣿⣷⣼⣿⣷⡄ ",
    "⠰⠋   ⠉⠙⠛⠿⢿⡇ ",
  ]),
})

export const FLUX_MARK_TIGHT: BrandMark = Object.freeze({
  width: 10,
  height: 4,
  rows: Object.freeze([
    "    ⣀⣀⣤⣴⠖⠁",
    " ⢰⣾⠿⣟⡿⢉   ",
    " ⢠⣴⣞⣵⣤⣸⣷⡄ ",
    "⠰⠋ ⠉⠙⠛⠿⢿⡇ ",
  ]),
})

export interface BrandMarkOptions {
  variant?: BrandMarkVariant
  maxColumns?: number
  maxRows?: number
}

const marks: Readonly<Record<BrandMarkVariant, BrandMark>> = Object.freeze({
  compact: FLUX_MARK_COMPACT,
  tight: FLUX_MARK_TIGHT,
})
const empty: readonly string[] = Object.freeze([])

/** Unstyled, deterministic cells. The startup surface owns color and placement.
 * A mark is omitted if its complete geometry does not fit; it is never clipped.
 */
export function brandMark(options: BrandMarkOptions = {}): readonly string[] {
  const mark = marks[options.variant ?? 'compact']
  const columns = options.maxColumns ?? Infinity
  const rows = options.maxRows ?? Infinity
  if (Number.isNaN(columns) || Number.isNaN(rows) || columns < mark.width || rows < mark.height) return empty
  return mark.rows
}
