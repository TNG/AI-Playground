import type { ChannelConfirmation } from '@/assets/js/permissions/remoteTurnPort'
import type { AgentAnswerOrigin } from '@/types/agentIpc'
import { channelQuestionTemplates } from '@/lib/channelQuestionWording'
import type { ChannelAdapter } from './adapter'
import type { ChannelQuestion, ChannelQuestionRegistry } from './channelQuestions'
import type { ChannelKind } from './types'

export type ChannelConfirmationDeps = {
  questions: ChannelQuestionRegistry
  adapterFor: (kind: ChannelKind) => ChannelAdapter | null
  /** The Channels that are on. */
  channels: () => readonly ChannelKind[]
}

/** A yes/no on the Answer's Channel (typed replies too), else on every Channel (buttons only). */
export function createChannelConfirmations(deps: ChannelConfirmationDeps) {
  return function askChannelConfirmation(input: {
    summaryMarkdown: string
    answer?: AgentAnswerOrigin
  }): ChannelConfirmation | null {
    const origin = input.answer
    const text = channelQuestionTemplates()
    const asked: ChannelQuestion[] = []
    for (const kind of deps.channels()) {
      if (origin && kind !== origin.channel) continue
      const adapter = deps.adapterFor(kind)
      if (!adapter) continue
      asked.push(
        deps.questions.ask({
          adapter,
          meta: origin?.replyTo ? { threadTs: origin.replyTo } : undefined,
          summaryMarkdown: input.summaryMarkdown,
          typedReply: !!origin,
          labels: text,
        }),
      )
    }
    if (asked.length === 0) return null
    const answer = Promise.race(
      asked.map((question) => question.answer.then((tap) => ({ question, tap }))),
    ).then(({ question, tap }) => {
      for (const other of asked) {
        if (other !== question) deps.questions.settle(other.id, tap, text.answeredElsewhere)
      }
      return tap
    })
    return {
      answer,
      settle: (value, note) => {
        for (const question of asked) deps.questions.settle(question.id, value, note)
      },
    }
  }
}
