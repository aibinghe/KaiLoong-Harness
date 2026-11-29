type DesktopTerminalStatus = 'running' | 'stopping' | 'exited' | 'error'

export interface DesktopTerminalSession {
  id: string
  pid: number
  title: string
  shell: string
  cwd: string
  workspaceId?: string
  status: DesktopTerminalStatus
  cols: number
  rows: number
  createdAt: number
  updatedAt: number
  exitCode?: number
  exitSignal?: number
  error?: string
}

export interface DesktopTerminalChunk {
  seq: number
  data: string
}

export interface DesktopTerminalBuffer {
  session: DesktopTerminalSession
  chunks: DesktopTerminalChunk[]
  omittedChars: number
}

export type DesktopTerminalEvent =
  | { type: 'data'; sessionId: string; seq: number; data: string }
  | { type: 'status'; session: DesktopTerminalSession }
  | { type: 'removed'; sessionId: string }
