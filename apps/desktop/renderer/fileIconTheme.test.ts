import { describe, expect, it } from 'vitest'
import { resolveFileIcon } from './fileIconTheme'
import theme from './assets/file-icons/seti/vs-seti-icon-theme.json'

describe('VS Code Seti file icons', () => {
  it('recognizes source, document, configuration and media files', () => {
    for (const [path, id] of [
      ['monacoWorker.d.ts', '_typescript'], ['main.tsx', '_react'], ['main.js', '_javascript'],
      ['server.py', '_python'], ['main.rs', '_rust'], ['View.swift', '_swift'],
      ['notes.md', '_markdown'], ['README.md', '_info'], ['package.json', '_json'],
      ['tsconfig.json', '_tsconfig'], ['.gitignore', '_git'], ['image.png', '_image'],
    ]) expect(resolveFileIcon(path).id, path).toBe(id)
  })

  it('honors specific filenames and compound suffixes before language hints', () => {
    expect(resolveFileIcon('tsconfig.json', 'plaintext').id).toBe('_tsconfig')
    expect(resolveFileIcon('feature.spec.ts').id).toBe('_typescript_1')
    expect(resolveFileIcon('C:\\project\\README.MD').id).toBe('_info')
  })

  it('uses builtin language filename patterns and unknown file defaults', () => {
    expect(resolveFileIcon('Dockerfile.production').id).toBe('_docker')
    expect(resolveFileIcon('.env.production').id).toBe('_config')
    expect(resolveFileIcon('without-extension', 'python').id).toBe('_python')
    expect(resolveFileIcon('unknown.flux-unknown').id).toBe('_default')
  })

  it('provides font glyphs and original light and dark colors', () => {
    const resolved = resolveFileIcon('module.ts')
    expect(resolved.dark.fontCharacter).toMatch(/^\\E[0-9A-F]+$/i)
    expect(resolved.light.fontCharacter).toBe(resolved.dark.fontCharacter)
    expect(resolved.light.fontColor).not.toBe(resolved.dark.fontColor)
    const definitions = theme.iconDefinitions as Record<string, { fontCharacter: string }>
    for (const associations of [theme.fileNames, theme.fileExtensions, theme.languageIds, theme.light.fileNames, theme.light.fileExtensions, theme.light.languageIds]) {
      for (const id of Object.values(associations)) expect(definitions[id]?.fontCharacter, id).toBeTruthy()
    }
  })
})
