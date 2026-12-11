import { describe, expect, it } from 'vitest'
import { createChannelConfirmations } from '../../../src/assets/js/store/channels/channelConfirmation'
import { createChannelQuestionRegistry } from '../../../src/assets/js/store/channels/channelQuestions'
import type { ChannelAdapter } from '../../../src/assets/js/store/channels/adapter'
import type {
  ChannelKind,
  InboundMeta,
  KeyboardButton,
} from '../../../src/assets/js/store/channels/types'

type Sent = { text: string; buttons: KeyboardButton[][]; meta?: InboundMeta; messageId: number }

function fakeChannel(kind: ChannelKind) {
  const prompts: Sent[] = []
  const edits: { messageId: number; text: string }[] = []
  const adapter = {
    kind,
    formatMarkdown: (md: string) => md,
    formatRichSnippet: (html: string) => html,
    keyboard: async (text: string, buttons: KeyboardButton[][], meta?: InboundMeta) => {
      const messageId = prompts.length + 1
      prompts.push({ text, buttons, meta, messageId })
      return { ok: true, ref: { messageId } }
    },
    editKeyboardMessage: async (ref: { messageId?: number }, text: string) => {
      edits.push({ messageId: ref.messageId!, text })
      return { ok: true }
    },
    reply: async () => ({ ok: true }),
  } as unknown as ChannelAdapter
  const tap = (label: 'Confirm' | 'Cancel') =>
    prompts[0].buttons.flat().find((b) => b.text.includes(label))!.callbackData
  return { adapter, prompts, edits, tap }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

function setUp(active: ChannelKind[]) {
  const questions = createChannelQuestionRegistry({ log: () => {} })
  const telegram = fakeChannel('telegram')
  const slack = fakeChannel('slack')
  const byKind: Partial<Record<ChannelKind, ChannelAdapter>> = {
    telegram: telegram.adapter,
    slack: slack.adapter,
  }
  const ask = createChannelConfirmations({
    questions,
    adapterFor: (kind) => byKind[kind] ?? null,
    channels: () => active,
  })
  return { questions, telegram, slack, ask }
}

describe('an Enable Request asked on Channels', () => {
  it("asks only on the Answer's Channel, under the Answer, and takes a typed reply", async () => {
    const { questions, telegram, slack, ask } = setUp(['telegram', 'slack'])
    const asked = ask({
      summaryMarkdown: 'Switch on Web access?',
      answer: { channel: 'slack', replyTo: '171.2' },
    })
    await flush()

    expect(telegram.prompts).toHaveLength(0)
    expect(slack.prompts).toEqual([
      expect.objectContaining({ text: 'Switch on Web access?', meta: { threadTs: '171.2' } }),
    ])
    expect(questions.handleInbound(slack.adapter, { text: 'yes' })).toBe(true)
    expect(await asked!.answer).toBe(true)
  })

  it('asks nowhere when the Answer’s Channel is no longer on', () => {
    const { ask } = setUp(['telegram'])
    expect(ask({ summaryMarkdown: 'Switch on?', answer: { channel: 'slack' } })).toBeNull()
  })

  it('asks on every Channel without an Answer; the first tap wins and closes the others', async () => {
    const { questions, telegram, slack, ask } = setUp(['telegram', 'slack'])
    const asked = ask({ summaryMarkdown: 'Switch on Web access?' })
    await flush()
    expect(telegram.prompts).toHaveLength(1)
    expect(slack.prompts).toHaveLength(1)

    questions.handleInbound(slack.adapter, { callback: slack.tap('Cancel') })

    expect(await asked!.answer).toBe(false)
    await flush()
    expect(telegram.edits).toEqual([
      { messageId: 1, text: 'Switch on Web access?\n\n✔ Answered in another Channel.' },
    ])
  })

  it('does not take a typed reply when no Answer asked', async () => {
    const { questions, telegram, ask } = setUp(['telegram'])
    ask({ summaryMarkdown: 'Switch on?' })
    await flush()
    expect(questions.handleInbound(telegram.adapter, { text: 'no thanks' })).toBe(false)
  })

  it('settles every copy with the note it is given', async () => {
    const { telegram, slack, ask } = setUp(['telegram', 'slack'])
    const asked = ask({ summaryMarkdown: 'Switch on?' })
    await flush()

    asked!.settle(true, '✔ Answered in AI Playground.')
    await flush()

    for (const channel of [telegram, slack]) {
      expect(channel.edits).toEqual([
        { messageId: 1, text: 'Switch on?\n\n✔ Answered in AI Playground.' },
      ])
    }
  })

  it('asks nowhere with no Channel on', () => {
    expect(setUp([]).ask({ summaryMarkdown: 'Switch on?' })).toBeNull()
  })
})
