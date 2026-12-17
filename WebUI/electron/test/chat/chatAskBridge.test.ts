import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatAskPayload } from '@/types/chatRequests'
import { createCancellation } from '@/assets/js/errors/appError'

// The renderer half of `chat:ask`: the speech engine is mocked at its seam, and
// what is under test is the answer main gets back — above all, that a declined
// model download stays a decline rather than an ordinary failure.

type Handler = (payload: ChatAskPayload) => void

const answerMock = vi.fn<(payload: unknown) => Promise<void>>()
let handler: Handler | undefined

const synthesizeClipMock = vi.fn()
const readyTranscriptionMock = vi.fn()
const transcribeMock = vi.fn()
vi.mock('@/assets/js/speech/speechIO', () => ({
  synthesizeClip: (...args: unknown[]) => synthesizeClipMock(...args),
  readyTranscriptionForInput: () => readyTranscriptionMock(),
  transcribe: (...args: unknown[]) => transcribeMock(...args),
}))
vi.mock('@/assets/js/store/channels', () => ({ useChannels: () => ({}) }))
vi.mock('@/lib/render3dThumbnail', () => ({ render3dThumbnail: vi.fn() }))

const confirmationsAskMock = vi.fn()
vi.mock('@/assets/js/store/confirmations', () => ({
  useConfirmations: () => ({ ask: (...args: unknown[]) => confirmationsAskMock(...args) }),
}))
vi.mock('@/assets/js/store/i18n', () => ({
  useI18N: () => ({
    state: {
      MEDIA_DEVICE_ASK_TITLE: 'Generate on another GPU?',
      MEDIA_DEVICE_ASK_SUMMARY:
        'This session runs on {session}, which image generation cannot use. The image will be generated on {media}.',
      MEDIA_DEVICE_ASK_REMEMBER: "Don't ask again for this device pair",
    },
  }),
}))

vi.stubGlobal('window', {
  electronAPI: {
    chat: {
      answer: answerMock,
      onAsk: (callback: Handler) => {
        handler = callback
      },
    },
  },
})

const { startChatAskBridge } = await import('@/assets/js/chat/chatAskBridge')

function ask(payload: ChatAskPayload): Promise<Record<string, unknown>> {
  handler!(payload)
  return vi.waitFor(() => {
    const reply = answerMock.mock.calls.find(
      ([answer]) => !(answer as { progress?: boolean }).progress,
    )
    if (!reply) throw new Error('no answer yet')
    return reply[0] as Record<string, unknown>
  })
}

describe('chatAskBridge', () => {
  beforeAll(() => startChatAskBridge())

  beforeEach(() => {
    answerMock.mockReset().mockResolvedValue()
    synthesizeClipMock.mockReset()
    readyTranscriptionMock.mockReset().mockResolvedValue({ downloadPrompted: false })
    transcribeMock.mockReset()
    confirmationsAskMock.mockReset()
  })

  it('answers a declined synthesis download as declined', async () => {
    synthesizeClipMock.mockRejectedValue(
      createCancellation({ userMessage: 'Kokoro speech model download was cancelled' }),
    )

    const answer = await ask({ requestId: 'r1', kind: 'speech-synthesize', text: 'hi', voice: {} })

    expect(answer).toEqual({
      requestId: 'r1',
      error: 'Kokoro speech model download was cancelled',
      declined: true,
    })
  })

  it('answers a declined transcription download as declined', async () => {
    readyTranscriptionMock.mockRejectedValue(
      createCancellation({ userMessage: 'Whisper model download was cancelled' }),
    )

    const answer = await ask({ requestId: 'r2', kind: 'speech-transcribe', audioBase64: 'QQ==' })

    expect(answer).toMatchObject({ requestId: 'r2', declined: true })
  })

  it('answers any other failure as a plain error', async () => {
    synthesizeClipMock.mockRejectedValue(new Error('disk full'))

    const answer = await ask({ requestId: 'r3', kind: 'speech-synthesize', text: 'hi', voice: {} })

    expect(answer).toEqual({ requestId: 'r3', error: 'disk full' })
  })

  it('opens an in-chat confirmation card for a media-device ask and relays the answer', async () => {
    confirmationsAskMock.mockResolvedValue({ answer: true, remember: true })

    const answer = await ask({
      requestId: 'r4',
      kind: 'confirm-media-device',
      sessionDeviceName: 'Intel(R) Arc(TM) Pro Graphics',
      mediaDeviceName: 'NVIDIA GeForce RTX 5080',
      conversationKey: 'chat-9',
    })

    expect(confirmationsAskMock).toHaveBeenCalledWith({
      conversationKey: 'chat-9',
      title: 'Generate on another GPU?',
      summaryMarkdown:
        'This session runs on **Intel(R) Arc(TM) Pro Graphics**, which image generation ' +
        'cannot use. The image will be generated on **NVIDIA GeForce RTX 5080**.',
      origin: 'desktop',
      rememberable: true,
    })
    expect(answer).toEqual({ requestId: 'r4', result: { proceed: true, remember: true } })
  })

  it('relays a declined media-device ask', async () => {
    confirmationsAskMock.mockResolvedValue({ answer: false, remember: false })

    const answer = await ask({
      requestId: 'r5',
      kind: 'confirm-media-device',
      sessionDeviceName: 'Intel(R) Arc(TM) Pro Graphics',
      mediaDeviceName: 'NVIDIA GeForce RTX 5080',
      conversationKey: 'chat-9',
    })

    expect(answer).toEqual({ requestId: 'r5', result: { proceed: false, remember: false } })
  })

  it('proceeds silently when the media-device ask has no conversation to render in', async () => {
    const answer = await ask({
      requestId: 'r6',
      kind: 'confirm-media-device',
      sessionDeviceName: 'Intel(R) Arc(TM) Pro Graphics',
      mediaDeviceName: 'NVIDIA GeForce RTX 5080',
    })

    expect(confirmationsAskMock).not.toHaveBeenCalled()
    expect(answer).toEqual({ requestId: 'r6', result: { proceed: true } })
  })
})
