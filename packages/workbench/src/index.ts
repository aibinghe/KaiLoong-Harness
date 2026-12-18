export * from '@kailoongos/contracts'
export * from '@kailoongos/agent-runtime'
export { DEFAULT_MAX_SWARM_PEER_MESSAGES } from '@kailoongos/contracts'
export type {
  CreateSwarmTaskInput,
  ExecuteSwarmRunOptions,
  SwarmArtifactReceipt,
  SwarmPeerMessage,
  SwarmRunSummary,
  SwarmTask,
  SwarmTaskStatus,
  SwarmWave,
  SwarmWorkerHost,
  SwarmWorkerSpawnRequest,
  SwarmWorkerSpawnResult,
} from '@kailoongos/contracts'
export * from './workbench/index'
export * from './work/index'
export * from '@kailoongos/conversations/events/index'
export * from './artifacts/artifactService'

export * from '@kailoongos/extensions/plugins/pluginService'
export * from './projects/projectService'
export * from '@kailoongos/profiles'
export { ConversationRepositoryV2 } from '@kailoongos/conversations/conversations/conversationRepositoryV2'
export { generatedConversationTitle, normalizeConversationTitleText } from '@kailoongos/presentation/conversationTitle'
export type {
  ConversationListQueryV2,
  ConversationPageV2,
  ConversationRepositoryRecoveryReceiptV2,
  ConversationRepositoryV2Options,
  ConversationSearchQueryV2,
  ConversationSearchRepositoryV2,
  ConversationSearchResultV2,
} from '@kailoongos/conversations/conversations/conversationRepositoryV2'
export * from '@kailoongos/extensions/workPacks/workPackCatalog'

export * from '@kailoongos/models/config'
export * from '@kailoongos/models/profile'
export * from '@kailoongos/models/modelRegistry'
export * from '@kailoongos/tools/gitService'
export * from '@kailoongos/conversations'
export * from './flow/index'
export * from './commands/index'

export * from './profileArchive/index'
export * from './profileFeatureFlags'
