import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect, vi } from 'vitest'
import type { FluxAgentConfig } from '@fluxagent/workbench'
import { generateHomeTaskTemplates, parseHomeTaskTemplates } from './homeTaskGenerator'
import { readHomeProjectDocuments, homeMemorySources } from './homeTaskContext'

const sources = [{ id: 'project', label: '项目', text: '一个桌面开发项目' }]
const templates = ['继续开发', '验证交互', '检查性能'].map((title, index) => ({ title, description: '对应项目的具体下一步', icon: ['code', 'test', 'gauge'][index], prompt: '完成项目任务并检查结果', sources: ['project'] }))
const output = JSON.stringify({ templates })
const config = { provider: 'custom', apiKey: 'test', baseUrl: 'https://example.invalid/v1', model: 'fixture-model', maxTokens: 4000,
  modelCapabilities: { supportedEndpoints: ['chat/completions'] } } as FluxAgentConfig

describe('project task generation', () => {
  it('rejects invented source references, icons, duplicate titles and incomplete output', () => {
    expect(parseHomeTaskTemplates(output, sources)).toHaveLength(3)
    for (const change of [{ sources: ['other-project'] }, { icon: '<svg>' }, { prompt: '' }, { title: templates[1].title }]) {
      expect(() => parseHomeTaskTemplates(JSON.stringify({ templates: [{ ...templates[0], ...change }, ...templates.slice(1)] }), sources)).toThrow()
    }
    expect(() => parseHomeTaskTemplates('{"templates":[]}', sources)).toThrow()
  })
  it('uses protocol adapters and supplies retrieved context as data without tools', async () => {
    const request = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: output } }] })))
    expect(await generateHomeTaskTemplates(config, sources, request)).toHaveLength(3)
    const [url, options] = request.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://example.invalid/v1/chat/completions')
    const body = JSON.parse(options.body as string)
    expect(body.model).toBe('fixture-model')
    expect(body.tools).toBeUndefined()
    expect(body.messages[1].content).toContain('retrievedProjectSources')
    expect(options.signal).toBeInstanceOf(AbortSignal)
  })
  it('extracts a JSON envelope from explanatory text while validating the full schema', () => {
    expect(parseHomeTaskTemplates('以下是项目建议：\n```json\n' + output + '\n```', sources)).toHaveLength(3)
    expect(() => parseHomeTaskTemplates('说明：{"templates":[]}', sources)).toThrow()
  })
  it('parses a gateway SSE response through the existing protocol adapter', async () => {
    const body = `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: output }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`
    const request = vi.fn(async () => new Response(body, { headers: { 'content-type': 'text/event-stream' } }))
    expect(await generateHomeTaskTemplates(config, sources, request)).toHaveLength(3)
  })
  it('preserves upstream failures and never manufactures fixed templates', async () => {
    const request = vi.fn(async () => new Response('{"error":{"message":"额度不足"}}', { status: 429 }))
    await expect(generateHomeTaskTemplates(config, sources, request)).rejects.toThrow('额度不足')
    expect(request).toHaveBeenCalledTimes(1)
  })
  it('bounds document reads and skips symlinks outside the project', async () => {
    const root = await mkdtemp(join(tmpdir(), 'home-template-context-'))
    try {
      const project = join(root, 'project'); await mkdir(project)
      await writeFile(join(root, 'private.md'), 'outside-secret')
      await symlink(join(root, 'private.md'), join(project, 'PROJECT_MEMORY.md'))
      await writeFile(join(project, 'README.md'), 'x'.repeat(100_000))
      const docs = await readHomeProjectDocuments(project)
      expect(docs.some(doc => doc.text.includes('outside-secret'))).toBe(false)
      expect(docs.find(doc => doc.label === 'README.md')?.text.length).toBe(4000)
    } finally { await rm(root, { recursive: true, force: true }) }
  })
  it('uses only active project memories', () => {
    const memory = { items: [
      { id: 'a', scope: 'workspace_private', status: 'active', kind: 'todo', text: 'implement' },
      { id: 'b', scope: 'global', status: 'active', kind: 'preference', text: 'global' },
      { id: 'c', scope: 'workspace_shared', status: 'stale', kind: 'todo', text: 'stale' },
    ] } as Parameters<typeof homeMemorySources>[0]
    expect(homeMemorySources(memory).map(item => item.id)).toEqual(['memory:a'])
  })
})
