import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, existsSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { spawnSync } from 'node:child_process'
import { performance } from 'node:perf_hooks'
import { loadConfig } from '@kailoongos/models/config'
import { configureActiveProfilePaths } from '@kailoongos/platform/profilePaths'
import { createAgentRuntime } from '@kailoongos/agent-runtime/runtime/agentRuntime'
import { summarizeModelRequests } from '@kailoongos/contracts/modelUsage'
import type { AgentTurn, ModelRequestRecord } from '@kailoongos/contracts/agentTypes'
import type { PersistedConversation } from '@kailoongos/conversations/conversations/types'
import { ConversationEventLog } from '@kailoongos/conversations/events/conversationEventLog'
import { ConversationEventNormalizer } from '@kailoongos/conversations/events/conversationEventNormalizer'
import { ConversationRuntimeRepositoryV2 } from '@kailoongos/conversations/conversations/conversationRuntimeRepositoryV2'
import { liveTasks } from './tasks'

const {values}=parseArgs({args:process.argv.slice(2),options:{output:{type:'string'},task:{type:'string',default:'invoice-fix'},model:{type:'string'}},strict:true})
if(!values.output)throw new Error('Live benchmark requires an explicit --output directory')
if (!values.task || !Object.hasOwn(liveTasks, values.task)) throw new Error('Available tasks: ' + Object.keys(liveTasks).join(', '))
const task = liveTasks[values.task as keyof typeof liveTasks]
const scriptRoot = dirname(fileURLToPath(import.meta.url))
const verifierPath = join(scriptRoot, task.verifier)
const verifierCommand = task.verifierCommand ?? 'node'
const output=resolve(values.output)
if(existsSync(output))throw new Error('Output directory already exists')
mkdirSync(output,{recursive:true});const workspace=join(output,'workspace');mkdirSync(workspace)
const profileId=JSON.parse(readFileSync(join(homedir(),'.fluxagent/profiles.json'),'utf8')).activeProfileId
configureActiveProfilePaths({configRoot:join(homedir(),'.fluxagent/profiles',profileId,'config'),conversationsRoot:join(output,'config-conversations'),userSkillsRoot:join(output,'skills'),globalMcpSettingsPath:join(output,'mcp.json')})
const configured = await loadConfig()
const config = { ...configured, model: values.model?.trim() || configured.model }
if (!config.apiKey) throw new Error('No configured model credential')
const id=randomUUID();const prompt=task.prepare(workspace)
const requestedCapabilityProfile = 'workspace-write'
const runtime=createAgentRuntime({workspacePath:workspace,workspaceName:values.task,config:{...config,gitEnabled:false},conversationId:id,approvalPolicy:'full',capabilityProfile:requestedCapabilityProfile,runtimeStoragePath:join(output,'runtime'),runtimeLogsRoot:join(output,'logs'),memoryRoot:join(output,'memory'),userSkillsRoot:join(output,'skills'),connectMcp:false,delegationEnabled:false})
const normalizer=new ConversationEventNormalizer(id);const log=new ConversationEventLog(id)
const storage=join(output,'conversations-v2');const repo=new ConversationRuntimeRepositoryV2(storage,'benchmark-profile','workspace-12345678',workspace)
const conversation:PersistedConversation={id,title:task.title,workspacePath:workspace,createdAt:Date.now(),updatedAt:Date.now(),mode:'vibe',model:config.model,provider:config.provider,turnCount:0,turns:[]}
const runId=randomUUID()
for(const e of log.appendMany(normalizer.startRun({runId,objective:prompt,at:Date.now()})))repo.appendCanonical(e,conversation)
const records:ModelRequestRecord[]=[];let tools=0;const started=performance.now();let peakHeap=process.memoryUsage().heapUsed
const files=['../KaiLoongOs/packages/agent-runtime/src/agentEngine.ts','../KaiLoongOs/packages/agent-runtime/src/runtime/modelRequestTracker.ts','../KaiLoongOs/packages/conversations/src/conversations/conversationRuntimeRepositoryV2.ts']
const repository=resolve(scriptRoot,'../..')
const source=Object.fromEntries(files.map(f=>[f,createHash('sha256').update(readFileSync(join(repository,f))).digest('hex')]))
const timeoutMs = 15 * 60_000
const maxAttempts = 24
let allowedAttempts = 0
let budgetExpired = false
const environment = {
 model: config.model,
 provider: config.provider,
 routeFingerprint: createHash('sha256').update(config.baseUrl).digest('hex'),
 reasoning: config.reasoning ?? null,
 contextWindow: config.contextWindow,
 maxOutputTokens: config.maxOutputTokens ?? null,
 requestedCapabilityProfile,
 capabilityProfile: runtime.toolExecutor.getCapabilityProfile(),
 approvalPolicy: 'full',
 task: values.task,
 timeoutMs,
 maxAttempts,
 source,
 prompt,
 verifierCommand,
 verifierSha256: createHash('sha256').update(readFileSync(verifierPath)).digest('hex'),
 platform: process.platform,
 arch: process.arch,
 electron: process.versions.electron,
 node: process.versions.node,
}
writeFileSync(join(output,'environment.json'),JSON.stringify(environment,null,2))
runtime.engine.setModelRequestGuard(() => {
 if (allowedAttempts >= maxAttempts) {
  budgetExpired = true
  throw new Error('Benchmark model attempt limit reached')
 }
 allowedAttempts++
})
runtime.engine.subscribe(event=>{
 const at=Date.now()
 for(const e of log.appendMany(normalizer.normalizeAgent(event,{at})))repo.appendCanonical(e,conversation)
 if(event.type==='model:request'){
  records.push(structuredClone(event.request));appendFileSync(join(output,'model-requests.jsonl'),JSON.stringify(event.request)+'\n')
  if(event.request.status!=='running')console.log(JSON.stringify({attempt:event.request.id,status:event.request.status,usage:event.request.usage,durationMs:event.request.durationMs}))
 }
 if(event.type==='tool:result'){tools++;appendFileSync(join(output,'tool-results.jsonl'),JSON.stringify(event.toolResult)+'\n');console.log(JSON.stringify({tool:event.toolResult.name,isError:event.toolResult.isError,preview:event.toolResult.output.slice(0,160)}))}
})
const interval=setInterval(()=>{peakHeap=Math.max(peakHeap,process.memoryUsage().heapUsed);console.log(JSON.stringify({elapsedSeconds:Math.round((performance.now()-started)/1000),tools,summary:summarizeModelRequests(records)}))},15000)
let timedOut = false
const stop = setTimeout(() => {
 timedOut = true
 runtime.engine.abort()
}, timeoutMs)
try{
 let turns: AgentTurn[] = []
 let executionError: string | undefined
 try {
  turns = await runtime.engine.run(prompt, { userTurnId: runId })
 } catch (error) {
  executionError = error instanceof Error ? error.message : String(error)
 }
 await runtime.engine.waitUntilIdle()
 clearTimeout(stop)
 const elapsedMs = performance.now() - started
 const state = runtime.engine.getRunState()
 const workRun = runtime.engine.getWorkExecutionSnapshot().runs.at(-1)
 const outcome = timedOut ? 'cancelled' : executionError || budgetExpired ? 'failed'
  : workRun?.status === 'completed' || workRun?.status === 'failed' || workRun?.status === 'partial' || workRun?.status === 'cancelled'
   ? workRun.status : 'interrupted'
 conversation.turns = turns
 conversation.turnCount = turns.length
 for (const event of log.appendMany(normalizer.finishRun({ outcome, error: executionError, state, at: Date.now() }))) {
  repo.appendCanonical(event, conversation)
 }
 const live=summarizeModelRequests(records);const loaded=new ConversationRuntimeRepositoryV2(storage,'benchmark-profile','workspace-12345678',workspace).load(id)!
 const restored=summarizeModelRequests(loaded.modelRequests??[]);assert.deepEqual(restored,live)
 const child=spawnSync('node',['--import','tsx',join(repository,'scripts/kernel-benchmark.ts'),'--mode','inspect','--root',storage,'--conversation',id],{
  cwd:repository,encoding:'utf8',env:{...process.env,TSX_TSCONFIG_PATH:join(repository,'tsconfig.open-source.json')},timeout:30000,
 })
 assert.equal(child.status,0,child.stderr);assert.deepEqual(JSON.parse(child.stdout),live)
 const verification=spawnSync(verifierCommand,[verifierPath,workspace],{encoding:'utf8',timeout:45000})
 const verificationError = verification.error?.message
 writeFileSync(join(output,'verification.log'),(verification.stdout ?? '')+(verification.stderr ?? '')+(verificationError ?? ''))
 const independentlyVerified = verification.status === 0
 const report = {
  passed: outcome === 'completed' && independentlyVerified,
  outcome,
  independentlyVerified,
  completedWithFailedVerification: outcome === 'completed' && verification.status === 1,
  verificationExitCode: verification.status,
  verificationError,
  executionError,
  timedOut,
  budgetExpired,
  allowedAttempts,
  accountingMatches: true,
  freshProcessAccountingMatches: true,
  elapsedMs,
  tools,
  peakHeap,
  live,
  restored,
  source,
  completedPhase: state,
  answer: turns.filter(t => t.role === 'assistant' && !t.metadata?.internal && !t.toolCalls?.length).map(t => t.content).join('\n'),
 }
 writeFileSync(join(output,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2))
 if (!report.passed) process.exitCode = 1
}catch(error){
 writeFileSync(join(output,'failure.json'),JSON.stringify({message:error instanceof Error?error.message:String(error),summary:summarizeModelRequests(records),tools},null,2));throw error
}finally{clearInterval(interval);clearTimeout(stop);await runtime.destroy()}
