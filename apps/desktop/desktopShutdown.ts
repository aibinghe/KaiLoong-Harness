import { collectShutdownStage, throwIfShutdownFailed, type ShutdownStageResult } from '@fluxagent/workbench'

export async function shutdownDesktopResources(resources: {
  runtime(): unknown
  activity(): unknown
  terminals(): unknown
  conversations(): unknown
  overlay(): unknown
  remote(): unknown
}, timeoutMs = 15_000): Promise<void> {
  const report: ShutdownStageResult[] = []
  for (const resource of ['runtime', 'activity', 'terminals', 'conversations', 'overlay', 'remote'] as const) {
    await collectShutdownStage(report, `desktop:${resource}`, resources[resource], timeoutMs)
  }
  throwIfShutdownFailed('Desktop shutdown incomplete', report)
}
