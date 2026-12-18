import { workerData } from 'node:worker_threads'
import { ConversationRepositoryV2 } from '@kailoongos/conversations/conversations/conversationRepositoryV2'

new ConversationRepositoryV2(workerData).recoverInterruptedConversations()
