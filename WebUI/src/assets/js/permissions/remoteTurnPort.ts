import type { AgentAnswerOrigin } from '@/types/agentIpc'

/**
 * The thin remote-turn port (architecture-target §8.2 leftover, step 13).
 *
 * Permissions must not instantiate the Channels store: that store is the
 * rest of the renderer graph, and a consent prompt that reaches through it
 * cannot move into main. The Channels store registers `{ isActive, downloadModels }`
 * at store setup; callers that never register get a desktop-only fallback
 * (no remote turn is active).
 */

/**
 * Why an open Channel Question stops being answerable in the channel: answered or
 * declined on the desktop or on another Channel, the pause ended, the channel it was
 * asked on was turned off, or a yes elsewhere already downloads it all.
 */
export type ChannelQuestionOutcome =
  | 'answered-in-app'
  | 'answered-elsewhere'
  | 'declined-in-app'
  | 'closed'
  | 'unavailable'
  | { alreadyDownloadingFor: string }

/** An agent's download asked on Channels (docs/adr/0010); the first answer wins. */
export type DownloadChannelQuestion = {
  /** Resolves on a tap in the channel; never resolves when the channel cannot answer. */
  answer: Promise<boolean>
  /**
   * Edits the question's message into one Model Download's progress and outcome.
   * `answeredInApp` keeps that note above it, for a yes given on the desktop.
   */
  follow: (downloadId: string, options?: { answeredInApp?: boolean }) => void
  /** Takes the buttons away with a note; idempotent, and `answer` stays unresolved. */
  retire: (outcome: ChannelQuestionOutcome) => void
}

/** A yes/no asked in the channel of a remote turn; the first answer wins. */
export type ChannelConfirmation = {
  /** Resolves on a tap or typed reply; a timeout declines. */
  answer: Promise<boolean>
  /** Takes the buttons away with a note; idempotent, and `answer` stays unresolved. */
  settle: (answer: boolean, note: string) => void
}

export type RemoteTurnPort = {
  isActive: () => boolean
  downloadModels: (
    models: DownloadModelParam[],
    options?: { skipConfirmation?: boolean; signal?: AbortSignal },
  ) => Promise<void>
  /** Channels are on and at least one is enabled and verified. */
  canAskChannelQuestion: () => boolean
  askDownloadQuestion: (
    models: DownloadModelParam[],
    context: {
      label: string
      conversationKey: string
      /** Named in the question as already downloading; it asks only about `models`. */
      alreadyDownloading?: DownloadModelParam[]
      /** The channel Answer whose turn needs the download; the question goes where it was asked. */
      answer?: AgentAnswerOrigin
    },
  ) => DownloadChannelQuestion
  /**
   * A yes/no asked in the channel an Answer came from (an agent tool offering a
   * settings change). Null when no channel can take it — the caller falls back to
   * the desktop card.
   */
  askChannelConfirmation?: (input: {
    conversationKey: string
    title: string
    summaryMarkdown: string
    answer: AgentAnswerOrigin
  }) => ChannelConfirmation | null
}

const idlePort: RemoteTurnPort = {
  isActive: () => false,
  downloadModels: async () => {
    throw new Error('No remote turn is active for an in-channel download')
  },
  canAskChannelQuestion: () => false,
  askDownloadQuestion: () => ({
    answer: new Promise<boolean>(() => {}),
    follow: () => {},
    retire: () => {},
  }),
  askChannelConfirmation: () => null,
}

let registered: RemoteTurnPort | null = null

export function registerRemoteTurnPort(port: RemoteTurnPort | null): void {
  registered = port
}

export function remoteTurnPort(): RemoteTurnPort {
  return registered ?? idlePort
}
