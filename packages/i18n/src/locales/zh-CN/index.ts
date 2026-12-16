import type { MessageKey } from '../en/index'
import { commonZhCN } from './common'
import { settingsAndModelsZhCN } from './settingsAndModels'
import { desktopAndRemoteZhCN } from './desktopAndRemote'
import { profilesAndAccountZhCN } from './profilesAndAccount'
import { workbenchShellZhCN } from './workbenchShell'
import { rendererAndFlowZhCN } from './rendererAndFlow'

export const zhCN = {
  ...commonZhCN,
  ...settingsAndModelsZhCN,
  ...desktopAndRemoteZhCN,
  ...profilesAndAccountZhCN,
  ...workbenchShellZhCN,
  ...rendererAndFlowZhCN,
} satisfies Record<MessageKey, string>
