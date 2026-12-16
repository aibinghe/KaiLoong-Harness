export * from '@fluxos/contracts'
export * from '@fluxos/agent-runtime'
export { DEFAULT_MAX_SWARM_PEER_MESSAGES } from '@fluxos/contracts'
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
} from '@fluxos/contracts'
export * from './workbench/index'
export * from './work/index'
export * from '@fluxos/conversations/events/index'
export * from './artifacts/artifactService'

export * from '@fluxos/extensions/plugins/pluginService'
export * from './projects/projectService'
export * from '@fluxos/profiles'
export { ConversationRepositoryV2 } from '@fluxos/conversations/conversations/conversationRepositoryV2'
export { generatedConversationTitle, normalizeConversationTitleText } from '@fluxos/presentation/conversationTitle'
export type {
  ConversationListQueryV2,
  ConversationPageV2,
  ConversationRepositoryRecoveryReceiptV2,
  ConversationRepositoryV2Options,
  ConversationSearchQueryV2,
  ConversationSearchRepositoryV2,
  ConversationSearchResultV2,
} from '@fluxos/conversations/conversations/conversationRepositoryV2'
export * from '@fluxos/extensions/workPacks/workPackCatalog'

export * from '@fluxos/models/config'
export * from '@fluxos/models/profile'
export * from '@fluxos/models/modelRegistry'
export * from '@fluxos/tools/gitService'
export * from '@fluxos/conversations'
export * from './flow/index'
export * from './commands/index'

export * from './profileArchive/index'
export * from './profileFeatureFlags'
