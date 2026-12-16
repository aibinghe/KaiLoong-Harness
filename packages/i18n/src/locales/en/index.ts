import { commonEn } from './common'
import { settingsAndModelsEn } from './settingsAndModels'
import { desktopAndRemoteEn } from './desktopAndRemote'
import { profilesAndAccountEn } from './profilesAndAccount'
import { workbenchShellEn } from './workbenchShell'
import { rendererAndFlowEn } from './rendererAndFlow'

export const en = {
  ...commonEn,
  ...settingsAndModelsEn,
  ...desktopAndRemoteEn,
  ...profilesAndAccountEn,
  ...workbenchShellEn,
  ...rendererAndFlowEn,
} as const

export type MessageKey = keyof typeof en
