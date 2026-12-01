import { describe, expect, it } from 'vitest'
import { sessionTimelineItems } from './sessionTimeline'

type Items = ReturnType<typeof sessionTimelineItems>

/** The actions a hidden trailing turn must not move onto the turn before it. */
const DESTRUCTIVE = ['regenerate', 'delete'] as const

function actionsOf(items: Items, kind: string, at: number): string[] {
  const turn = items.filter((item) => item.kind === kind)[at]
  expect(turn, `expected a ${kind} turn at ${at}`).toBeTruthy()
  return (turn as { footer: { actions: string[] } }).footer.actions
}

/** Edit moved off the footer onto the prompt bubble itself. */
function editableOf(items: Items, kind: string, at: number): boolean {
  const turn = items.filter((item) => item.kind === kind)[at]
  expect(turn, `expected a ${kind} turn at ${at}`).toBeTruthy()
  return !!(turn as { prompt?: { editable?: boolean } }).prompt?.editable
}

function agentRows(
  harness: string,
  promptId: string,
  answerId: string,
  text: string,
  turnId: string,
): unknown[] {
  const tag = { agentTurn: { presetName: 'Assistant', harnessSessionId: harness } }
  return [
    {
      id: promptId,
      role: 'user',
      createdAt: 1,
      parts: [{ type: 'text', text }],
      metadata: tag,
    },
    {
      id: answerId,
      role: 'assistant',
      createdAt: 2,
      parts: [{ type: 'text', text: `answer ${text}` }],
      metadata: { ...tag, harnessTurnId: turnId },
    },
  ]
}

function chatRows(promptId: string, answerId: string, text: string, answerText: string): unknown[] {
  return [
    {
      id: promptId,
      role: 'user',
      createdAt: 1,
      parts: [{ type: 'text', text }],
      metadata: { chatTurn: true },
    },
    {
      id: answerId,
      role: 'assistant',
      createdAt: 2,
      ...(answerText ? { parts: [{ type: 'text', text: answerText }] } : { parts: [] }),
      metadata: { chatTurn: true },
    },
  ]
}

function mediaRows(promptId: string, answerId: string, text: string): unknown[] {
  return [
    {
      id: promptId,
      role: 'user',
      createdAt: 1,
      parts: [{ type: 'text', text }],
    },
    {
      id: answerId,
      role: 'assistant',
      createdAt: 2,
      parts: [
        {
          type: 'data-media',
          data: {
            runId: 'run-1',
            mode: 'imageGen',
            preset: 'Flux',
            status: 'completed',
            items: [
              {
                type: 'image',
                id: 'image-1',
                state: 'done',
                mode: 'imageGen',
                imageUrl: 'aipg-media://image-1.png',
                settings: { prompt: text, seed: 1 },
              },
            ],
          },
        },
      ],
    },
  ]
}

/** The hidden carrier an accepted enable's re-run arrives on. */
function enableRetryRows(
  harness: string,
  carrierId: string,
  answerId: string,
  note: string,
  turnId: string,
): unknown[] {
  const tag = { agentTurn: { presetName: 'Assistant', harnessSessionId: harness } }
  return [
    {
      id: carrierId,
      role: 'user',
      createdAt: 3,
      parts: [{ type: 'text', text: note }],
      metadata: { ...tag, enableRetry: true },
    },
    {
      id: answerId,
      role: 'assistant',
      createdAt: 4,
      parts: [{ type: 'text', text: 'the re-run answer' }],
      metadata: { ...tag, harnessTurnId: turnId },
    },
  ]
}

describe('an enable retry keeps writing in the turn that accepted the offer', () => {
  const NOTE = 'The user enabled Text To Speech, and this message re-runs their request'

  it('groups the re-run answer into the enabling turn and never shows the note', () => {
    const rows = [
      ...agentRows('h1', 'u1', 'a1', 'read this aloud', 't1'),
      ...enableRetryRows('h1', 'u2', 'a2', NOTE, 't2'),
    ]
    const items = sessionTimelineItems(rows, {})
    const agents = items.filter((item) => item.kind === 'agent')
    expect(agents).toHaveLength(1)
    const turn = agents[0] as { prompt?: { text?: string }; answers: { id: string }[] }
    expect(turn.prompt?.text).toBe('read this aloud')
    expect(turn.answers.map((answer) => answer.id)).toEqual(['a1', 'a2'])
  })

  it('falls back to a prompt-less turn when another harness interleaved, still without the note', () => {
    const rows = [
      ...agentRows('h1', 'u1', 'a1', 'read this aloud', 't1'),
      ...agentRows('h2', 'u9', 'a9', 'meanwhile elsewhere', 't9'),
      ...enableRetryRows('h1', 'u2', 'a2', NOTE, 't2'),
    ]
    const items = sessionTimelineItems(rows, {})
    const agents = items.filter((item) => item.kind === 'agent')
    expect(agents).toHaveLength(3)
    const continued = agents[2] as { prompt?: { text?: string }; answers: { id: string }[] }
    expect(continued.prompt).toBeUndefined()
    expect(continued.answers.map((answer) => answer.id)).toEqual(['a2'])
    for (const item of items) {
      const prompt = (item as { prompt?: { text?: string } }).prompt?.text
      if (prompt === undefined) continue
      expect(prompt).not.toContain('re-runs their request')
    }
  })
})

describe('sessionTimelineItems destructive actions at the visible end', () => {
  it('offers regenerate, edit and delete on the last agent turn', () => {
    const rows = [
      ...agentRows('h1', 'u1', 'a1', 'first question', 't1'),
      ...agentRows('h1', 'u2', 'a2', 'second question', 't2'),
    ]
    const items = sessionTimelineItems(rows, {})
    const actions = actionsOf(items, 'agent', 1)
    for (const action of DESTRUCTIVE) expect(actions).toContain(action)
    expect(editableOf(items, 'agent', 1)).toBe(true)
  })

  it('strips regenerate, edit and delete from agent turns that are not the last one', () => {
    const rows = [
      ...agentRows('h1', 'u1', 'a1', 'first question', 't1'),
      ...agentRows('h1', 'u2', 'a2', 'second question', 't2'),
    ]
    const items = sessionTimelineItems(rows, {})
    const actions = actionsOf(items, 'agent', 0)
    for (const action of DESTRUCTIVE) expect(actions).not.toContain(action)
    expect(editableOf(items, 'agent', 0)).toBe(false)
  })

  it('withholds the actions from the last visible agent turn when a hidden turn trails it', () => {
    // Hiding took the trailing turn out of what the view passes; the file's end lies further on.
    const rows = agentRows('h1', 'u1', 'a1', 'first question', 't1')
    const items = sessionTimelineItems(rows, {}, {}, false)
    const actions = actionsOf(items, 'agent', 0)
    for (const action of DESTRUCTIVE) expect(actions).not.toContain(action)
    expect(actions).toContain('copy')
    expect(actions).toContain('hide')
    expect(editableOf(items, 'agent', 0)).toBe(false)
  })

  it('offers regenerate, edit and delete on the last chat turn', () => {
    const rows = chatRows('u1', 'a1', 'first question', 'answer first question')
    const items = sessionTimelineItems(rows, {})
    const actions = actionsOf(items, 'chat', 0)
    for (const action of DESTRUCTIVE) expect(actions).toContain(action)
    expect(editableOf(items, 'chat', 0)).toBe(true)
  })

  it('withholds the actions from the last visible chat turn when a hidden turn trails it', () => {
    const rows = chatRows('u1', 'a1', 'first question', 'answer first question')
    const items = sessionTimelineItems(rows, {}, {}, false)
    const actions = actionsOf(items, 'chat', 0)
    for (const action of DESTRUCTIVE) expect(actions).not.toContain(action)
    expect(actions).toContain('copy')
    expect(actions).toContain('hide')
    expect(editableOf(items, 'chat', 0)).toBe(false)
  })

  it('still deletes a failed empty chat answer at the true end, but not before a hidden tail', () => {
    const rows = chatRows('u1', 'a1', 'first question', '')

    const atTrueEnd = actionsOf(sessionTimelineItems(rows, {}), 'chat', 0)
    expect(atTrueEnd).toContain('delete')

    const beforeHiddenTail = actionsOf(sessionTimelineItems(rows, {}, {}, false), 'chat', 0)
    expect(beforeHiddenTail).not.toContain('delete')
  })

  it('offers regenerate, edit and delete on the last media turn', () => {
    const rows = mediaRows('u1', 'a1', 'a castle')
    const items = sessionTimelineItems(rows, {})
    const actions = actionsOf(items, 'media', 0)
    for (const action of DESTRUCTIVE) expect(actions).toContain(action)
    expect(editableOf(items, 'media', 0)).toBe(true)
  })

  it('withholds the actions from the last visible media turn when a hidden turn trails it', () => {
    const rows = mediaRows('u1', 'a1', 'a castle')
    const items = sessionTimelineItems(rows, {}, {}, false)
    const actions = actionsOf(items, 'media', 0)
    for (const action of DESTRUCTIVE) expect(actions).not.toContain(action)
    expect(actions).toContain('hide')
    expect(editableOf(items, 'media', 0)).toBe(false)
  })
})
