import type { LanguageModelUsage, UIDataTypes, UIMessage } from 'ai'
import type { AipgTools } from '@/assets/js/tools/tools'
import type { ChatTurnEnergy } from '@/lib/chatEnergy'
import type { ComputeWindowStats } from '@/types/computeMetrics'
import type { LlamaCppTimings } from '@/types/llamaCppTimings'

export type AipgMetadata = {
  model?: string
  /** The preset that ran the turn, for the Session timeline's hint. */
  preset?: string
  timestamp?: number
  conversationTitle?: string
  timings?: LlamaCppTimings
  compute?: ComputeWindowStats
  energy?: ChatTurnEnergy
  ragSource?: string
  usage?: LanguageModelUsage
  /** In a Session's chat transcript; the Session Update main put ahead of this prompt. */
  chatTurn?: boolean
  sessionUpdate?: string
  /** A host-shell turn: its workspace cannot be rolled back, so Delete/Regenerate are withheld. */
  hostShell?: boolean
}

export type AipgUiMessage = UIMessage<AipgMetadata, UIDataTypes, AipgTools>
