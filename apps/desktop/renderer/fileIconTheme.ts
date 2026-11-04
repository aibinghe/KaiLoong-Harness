import theme from './assets/file-icons/seti/vs-seti-icon-theme.json'
import languages from './assets/file-icons/seti/languages.json'

type AssociationMap = Record<string, string>
interface IconDefinition { fontCharacter: string; fontColor?: string }
const definitions = theme.iconDefinitions as Record<string, IconDefinition>
const normalizeMap = (map: AssociationMap) => new Map(Object.entries(map).map(([key, value]) => [key.toLowerCase(), value]))
const dark = { file: theme.file, names: normalizeMap(theme.fileNames), extensions: normalizeMap(theme.fileExtensions), languages: normalizeMap(theme.languageIds) }
const light = { file: theme.light.file || theme.file,
  names: normalizeMap({ ...theme.fileNames, ...theme.light.fileNames }),
  extensions: normalizeMap({ ...theme.fileExtensions, ...theme.light.fileExtensions }),
  languages: normalizeMap({ ...theme.languageIds, ...theme.light.languageIds }) }

function glob(pattern: string): RegExp {
  let result = ''
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index]
    if (char === '*' && pattern[index + 1] === '*') {
      index++
      if (pattern[index + 1] === '/') { index++; result += '(?:.*/)?' }
      else result += '.*'
    } else if (char === '*') result += '[^/]*'
    else if (char === '?') result += '[^/]'
    else result += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${result}$`, 'i')
}

const languageNames = new Map<string, string>()
const languageExtensions = new Map<string, string>()
const languagePatterns: { pattern: RegExp; id: string; specificity: number }[] = []
for (const language of languages) {
  for (const name of language.filenames || []) languageNames.set(name.toLowerCase(), language.id)
  for (const extension of language.extensions || []) languageExtensions.set(extension.toLowerCase(), language.id)
  for (const pattern of language.filenamePatterns || []) languagePatterns.push({ pattern: glob(pattern), id: language.id, specificity: pattern.replace(/\*/g, '').length })
}
languagePatterns.sort((a, b) => b.specificity - a.specificity)

/** Uses VS Code's complete Seti associations: filename, compound suffix, then language. */
export function resolveFileIcon(path: string, languageId?: string) {
  const normalized = path.replaceAll('\\', '/').toLowerCase()
  const segments = normalized.split('/')
  const name = segments.at(-1) || normalized
  const parentName = segments.slice(-2).join('/')
  const suffixes = name.split('.').slice(1).map((_, index, parts) => parts.slice(index).join('.'))
  const language = languageId || languageNames.get(name)
    || languagePatterns.find(item => item.pattern.test(normalized) || item.pattern.test(name))?.id
    || suffixes.map(suffix => languageExtensions.get('.' + suffix)).find(Boolean)
  const match = (associations: typeof dark) => associations.names.get(parentName) || associations.names.get(name)
    || suffixes.map(suffix => associations.extensions.get(`${segments.at(-2)}/${suffix}`)).find(Boolean)
    || suffixes.map(suffix => associations.extensions.get(suffix)).find(Boolean)
    || (language && associations.languages.get(language.toLowerCase())) || associations.file
  const darkId = match(dark)
  const lightId = match(light)
  return { id: darkId, dark: definitions[darkId], light: definitions[lightId] }
}
