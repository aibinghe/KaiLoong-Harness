import type { HomeTaskTemplate } from '../homeTaskTypes'
import { t } from '@fluxagent/i18n'

/** Built-in examples need no project access or network request. */
export const FLUXBOT_DEFAULT_TEMPLATES: HomeTaskTemplate[] = [
  ['compass', t('home.starter.compass.title'), t('home.starter.compass.caption'), t('home.starter.compass.prompt')],
  ['code', t('home.starter.code.title'), t('home.starter.code.caption'), t('home.starter.code.prompt')],
  ['bug', t('home.starter.bug.title'), t('home.starter.bug.caption'), t('home.starter.bug.prompt')],
  ['palette', t('home.starter.palette.title'), t('home.starter.palette.caption'), t('home.starter.palette.prompt')],
  ['test', t('home.starter.test.title'), t('home.starter.test.caption'), t('home.starter.test.prompt')],
  ['gauge', t('home.starter.gauge.title'), t('home.starter.gauge.caption'), t('home.starter.gauge.prompt')],
  ['book', t('home.starter.book.title'), t('home.starter.book.caption'), t('home.starter.book.prompt')],
  ['shield', t('home.starter.shield.title'), t('home.starter.shield.caption'), t('home.starter.shield.prompt')],
  ['git', t('home.starter.git.title'), t('home.starter.git.caption'), t('home.starter.git.prompt')],
  ['database', t('home.starter.database.title'), t('home.starter.database.caption'), t('home.starter.database.prompt')],
  ['wrench', t('home.starter.wrench.title'), t('home.starter.wrench.caption'), t('home.starter.wrench.prompt')],
  ['rocket', t('home.starter.rocket.title'), t('home.starter.rocket.caption'), t('home.starter.rocket.prompt')],
].map(([icon, title, description, prompt]) => ({ icon: icon as HomeTaskTemplate['icon'], title, description, prompt, sources: [] }))
