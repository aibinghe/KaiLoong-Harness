import { resolveFileIcon } from './fileIconTheme'
import { icon } from './workbenchIcons'
import './fileIcons.css'

export function createFileIcon(path: string, directory = false): HTMLElement {
  const element = document.createElement('span')
  element.setAttribute('aria-hidden', 'true')
  if (directory) {
    element.innerHTML = icon('folder')
    return element
  }
  const resolved = resolveFileIcon(path)
  if (resolved.id === '_default') {
    element.innerHTML = icon('file')
    return element
  }
  element.className = 'file-type-icon'
  element.dataset.fileIcon = resolved.id
  element.style.setProperty('--file-icon-dark-glyph', JSON.stringify(String.fromCodePoint(parseInt(resolved.dark.fontCharacter.slice(1), 16))))
  element.style.setProperty('--file-icon-light-glyph', JSON.stringify(String.fromCodePoint(parseInt(resolved.light.fontCharacter.slice(1), 16))))
  element.style.setProperty('--file-icon-dark-color', resolved.dark.fontColor || 'currentColor')
  element.style.setProperty('--file-icon-light-color', resolved.light.fontColor || 'currentColor')
  return element
}
