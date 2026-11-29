import type { ProductAccount } from '../accountTypes'
import { t } from '@fluxagent/i18n'
import { brandIcon } from '@fluxagent/renderer/brandIcons'

type Identity = Pick<ProductAccount, 'displayName' | 'avatarDataUrl'>
const nameCharacters = new Intl.Segmenter()
const pictographicInitial = /[\p{Extended_Pictographic}\p{Emoji_Presentation}\uFE0F\u20E3]/u

export function profileColor(_profile: Identity): string { return 'var(--accent)' }

export function profileAvatarMarkup(profile: Identity): string {
  if (profile.avatarDataUrl && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/u.test(profile.avatarDataUrl)) {
    return `<img src="${profile.avatarDataUrl}" alt="" draggable="false">`
  }
  const firstCharacter = nameCharacters.segment(profile.displayName.trim()).containing(0)?.segment
  if (firstCharacter && pictographicInitial.test(firstCharacter)) {
    return brandIcon('user', { class: 'profile-avatar-symbol', width: 18, height: 18 })
  }
  const initial = firstCharacter?.toLocaleUpperCase() || t('userProfile.avatar.initial')
  return initial.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!)
}
