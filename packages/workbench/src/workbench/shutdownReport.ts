export type ShutdownStageResult =
  | { resource: string; status: 'completed' }
  | { resource: string; status: 'failed' | 'timed_out'; error: Error }

class ShutdownTimeoutError extends Error {
  constructor(resource: string, timeoutMs: number) {
    super(`${resource} shutdown timed out after ${timeoutMs}ms; resource completion is unconfirmed`)
    this.name = 'ShutdownTimeoutError'
  }
}

/** Preserves original failures (including nested AggregateErrors) for the host. */
export class WorkbenchShutdownError extends AggregateError {
  readonly report: readonly ShutdownStageResult[]

  constructor(message: string, report: readonly ShutdownStageResult[]) {
    const failed = report.filter((step): step is Extract<ShutdownStageResult, { error: Error }> => step.status !== 'completed')
    super(failed.map(step => step.error), `${message}: ${failed.map(step => `${step.resource} (${step.status}): ${step.error.message}`).join('; ')}`)
    this.name = 'WorkbenchShutdownError'
    this.report = report.map(step => ({ ...step }))
  }
}

/** Collects a stage without preventing subsequent best-effort resource cleanup. */
export async function collectShutdownStage(
  report: ShutdownStageResult[],
  resource: string,
  cleanup: () => unknown | Promise<unknown>,
  timeoutMs?: number,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const action = Promise.resolve().then(cleanup)
    await (timeoutMs === undefined ? action : Promise.race([
      action,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ShutdownTimeoutError(resource, timeoutMs)), timeoutMs)
        timer.unref?.()
      }),
    ]))
    report.push({ resource, status: 'completed' })
  } catch (reason) {
    const error = reason instanceof Error ? reason : new Error(String(reason))
    report.push({ resource, status: error instanceof ShutdownTimeoutError ? 'timed_out' : 'failed', error })
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export function throwIfShutdownFailed(message: string, report: readonly ShutdownStageResult[]): void {
  if (report.some(step => step.status !== 'completed')) throw new WorkbenchShutdownError(message, report)
}
