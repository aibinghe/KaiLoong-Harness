import { displayWidth, truncateAnsi } from '../terminal'

/** One cell grid for all terminal chrome; content never determines the root height. */
export interface ScreenGeometry {
  headerHeight: number
  bodyHeight: number
  footerTop: number
  footerHeight: number
  editorHeight: number
  editorTop: number
  topRule: number
  bottomRule: number
  activityRow: number | null
  metadataRow: number
}

export function screenGeometry(rows: number, draftRows: number): ScreenGeometry {
  const height = Math.max(1, rows)
  const editorHeight = Math.max(1, Math.min(draftRows, 6, Math.max(1, Math.floor(height / 2) - 4)))
  const activity = height >= 12
  const footerHeight = Math.min(height, editorHeight + (activity ? 4 : 3))
  const footerTop = height - footerHeight
  const headerHeight = Math.min(height >= 16 ? 2 : 1, Math.max(0, footerTop - 1))
  const topRule = footerTop + Number(activity)
  return {
    headerHeight, bodyHeight: Math.max(0, footerTop - headerHeight), footerTop, footerHeight, editorHeight,
    editorTop: topRule + 1, topRule, bottomRule: topRule + 1 + editorHeight,
    activityRow: activity ? footerTop : null, metadataRow: height - 1,
  }
}

/** Right-hand hints disappear as a unit; key names are never chopped into misleading fragments. */
export function pairedLine(left: string, right: string, width: number): string {
  const gap = width - displayWidth(left) - displayWidth(right)
  if (!right || gap < 3) return truncateAnsi(left, width, '…')
  return left + ' '.repeat(gap) + right
}

export function fittingHint(candidates: readonly string[], width: number): string {
  return candidates.find(candidate => displayWidth(candidate) <= width) ?? ''
}
