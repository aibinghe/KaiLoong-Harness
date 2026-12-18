import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)

export function sha(data) { return createHash('sha256').update(data).digest('hex') }
export function readJson(path) { return JSON.parse(readFileSync(path, 'utf8')) }
export function writeJson(path, value) { writeFileSync(path, JSON.stringify(value, null, 2) + '\n') }

const packageInputs = [
  ...['agentEngine.js', 'runtime/agentRuntime.js'].map(path => '@kailoongos/agent-runtime/dist/' + path),
  '@kailoongos/conversations/dist/conversations/conversationRepositoryV2.js',
  '@kailoongos/models/dist/config.js',
  '@kailoongos/profiles/dist/profileStorageLayout.js',
  '@fluxagent/workbench/dist/workbench/workbenchRuntime.js',
]
export function prepareApp(bundle, scratch, cached) {
  const app = resolve(bundle)
  const archive = join(app, 'Contents/Resources/app.asar')
  const verify = spawnSync('codesign', ['--verify', '--deep', '--strict', app], { encoding: 'utf8' })
  assert.equal(verify.status, 0, verify.error?.message ?? verify.stderr)
  const { extractAll, extractFile } = require('@electron/asar')
  const asarSha256 = sha(readFileSync(archive))
  const root = cached ? resolve(cached) : scratch
  if (cached) {
    assert.equal(readJson(join(root, 'benchmark-package.json')).asarSha256, asarSha256, 'Cached extraction does not match the app')
  } else {
    mkdirSync(root, { recursive: true })
    extractAll(archive, root)
  }
  // An extraction made by another driver can lose the mode of unpacked binaries.
  const verifiedExecutables = {}
  const unpacked = archive + '.unpacked'
  if (existsSync(unpacked)) {
    for (const path of readdirSync(unpacked, { recursive: true })) {
      const originalPath = join(unpacked, path)
      const original = lstatSync(originalPath)
      if (!original.isFile() || !(original.mode & 0o111)) continue
      const extracted = join(root, path)
      const mode = original.mode & 0o777
      const hash = sha(readFileSync(originalPath))
      const extractedStat = lstatSync(extracted)
      assert(extractedStat.isFile(), 'Expected an extracted executable file at ' + path)
      assert.equal(sha(readFileSync(extracted)), hash, 'Mismatched executable ' + path)
      if ((extractedStat.mode & 0o777) !== mode) chmodSync(extracted, mode)
      verifiedExecutables[path] = { sha256: hash, mode }
    }
  }
  const verifiedInputs = Object.fromEntries(packageInputs.map(path => {
    const modulePath = 'node_modules/' + path
    const expected = sha(extractFile(archive, modulePath))
    assert.equal(sha(readFileSync(join(root, modulePath))), expected, 'Mismatched module ' + path)
    return [path, expected]
  }))
  if (!cached) writeJson(join(root, 'benchmark-package.json'), { asarSha256, verifiedInputs, verifiedExecutables })
  return { app, root, asarSha256, verifiedInputs, verifiedExecutables }
}

export async function openEvaluationWorkbench({ packageRoot, model, output, profileId, workspaceName, toolNames, register = () => {} }) {
  const load = path => import(pathToFileURL(join(packageRoot, 'node_modules', path)).href)
  const [{ WorkbenchRuntime }, { createProfileStorageLayout, ensureProfileStorageLayout }, { ConversationRepositoryV2 },
    { configureActiveProfilePaths }, { createEmptyConfig, loadConfig }, { summarizeModelRequests }] = await Promise.all([
      load('@fluxagent/workbench/dist/workbench/workbenchRuntime.js'),
      load('@kailoongos/profiles/dist/profileStorageLayout.js'),
      load('@kailoongos/conversations/dist/conversations/conversationRepositoryV2.js'),
      load('@kailoongos/platform/dist/profilePaths.js'),
      load('@kailoongos/models/dist/config.js'),
      load('@kailoongos/contracts/dist/modelUsage.js'),
    ])
  const profileHome = join(homedir(), '.fluxagent')
  const actualProfileId = readJson(join(profileHome, 'profiles.json')).activeProfileId
  configureActiveProfilePaths({ configRoot: join(profileHome, 'profiles', actualProfileId, 'config'),
    conversationsRoot: join(output, 'unused'), userSkillsRoot: join(output, 'unused-skills'), globalMcpSettingsPath: join(output, 'unused-mcp.json') })
  const connection = await loadConfig()
  assert(connection.apiKey && connection.baseUrl, 'No configured model connection')
  const profile = createProfileStorageLayout(join(output, 'data'), join(output, 'device'), profileId)
  ensureProfileStorageLayout(profile)
  configureActiveProfilePaths({ configRoot: profile.configRoot, conversationsRoot: profile.conversationsRoot,
    userSkillsRoot: profile.userSkillsRoot, globalMcpSettingsPath: join(profile.configRoot, 'mcp.json') })
  const config = {
    ...createEmptyConfig(),
    provider: connection.provider, baseUrl: connection.baseUrl, apiKey: connection.apiKey, model,
    reasoning: connection.reasoning, maxOutputTokens: connection.maxOutputTokens, contextWindow: connection.contextWindow,
    modelCapabilities: connection.modelCapabilities, approvalPolicy: 'agent', capabilityProfile: 'workspace-write',
    gitEnabled: false, memoryPolicy: { ...createEmptyConfig().memoryPolicy, backgroundConsolidation: false },
  }
  const workspace = join(output, 'workspace')
  const workbench = new WorkbenchRuntime({ workspacePath: workspace, workspaceName,
    storagePath: join(output, 'storage'), runtimeStoragePath: join(output, 'runtime'), profileStorage: profile,
    config, connectMcp: false, workspaceTools: { allowed: toolNames, register } })
  return { workbench, profile, workspace, config, ConversationRepositoryV2, summarizeModelRequests }
}
