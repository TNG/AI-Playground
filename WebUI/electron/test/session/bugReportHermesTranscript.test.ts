import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  collectHermesTranscripts,
  hermesCliRunner,
  type HermesCliRunner,
} from '../../session/bugReportHermesTranscript'

const HOME = '/home/reporter'
const PIXEL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function exportedSession(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    source: 'api_server',
    model: 'Qwen3.5-9B-Q4_K_M.gguf',
    parent_session_id: null,
    started_at: 1765443034.6,
    ended_at: null,
    end_reason: null,
    message_count: 4,
    messages: [
      {
        id: 1,
        session_id: id,
        role: 'user',
        content: [
          { type: 'text', text: 'Summarize this page and describe the picture' },
          { type: 'image_url', image_url: { url: PIXEL } },
        ],
        timestamp: 1765443034.7,
        active: 1,
        compacted: 0,
      },
      {
        id: 2,
        session_id: id,
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'web_extract', arguments: '{"urls":["https://example.com"]}' },
          },
        ],
        timestamp: 1765443040.1,
        active: 1,
        compacted: 0,
      },
      {
        id: 3,
        session_id: id,
        role: 'tool',
        tool_call_id: 'call_1',
        tool_name: 'web_extract',
        content: `{"error":"SSLError: certificate verify failed (cache ${HOME}/Library/Caches/hermes)"}`,
        timestamp: 1765443045.9,
        active: 1,
        compacted: 0,
      },
    ],
    timings: { source: 'message_timestamps' },
    ...overrides,
  }
}

function writeExport(sessions: Record<string, ReturnType<typeof exportedSession>>) {
  return vi.fn<HermesCliRunner>(async (args) => {
    const id = args[args.indexOf('--session-id') + 1]
    const session = sessions[id]
    if (!session) throw new Error(`No session '${id}'. Run: hermes sessions list to find the id.`)
    await fs.writeFile(args[2], `${JSON.stringify(session)}\n`)
  })
}

describe('Hermes transcripts in a Bug Report', () => {
  it('exports each Hermes harness session redacted, without inline media or home paths', async () => {
    const id = 'aipg-agent-1111'
    const run = writeExport({ [id]: exportedSession(id) })

    const transcripts = await collectHermesTranscripts([id], run, { homeDirectory: HOME })

    expect(run).toHaveBeenCalledTimes(1)
    const args = run.mock.calls[0][0]
    expect(args.slice(0, 2)).toEqual(['sessions', 'export'])
    expect(args.slice(3)).toEqual(['--format', 'jsonl', '--session-id', id, '--redact'])

    expect(transcripts.entries.map((entry) => entry.entry)).toEqual([`session/hermes/${id}.jsonl`])
    const text = transcripts.entries[0].data.toString('utf8')
    expect(text).not.toContain('base64')
    expect(text).not.toContain(HOME)
    const [line] = text.trim().split('\n')
    const session = JSON.parse(line)
    expect(session.messages[0].content[1].image_url.url).toBe('[inline media removed]')
    expect(session.messages[2].content).toBe(
      '{"error":"SSLError: certificate verify failed (cache ~/Library/Caches/hermes)"}',
    )
    expect(transcripts.included).toEqual([{ id, continuations: [] }])
    expect(transcripts.failed).toEqual([])
  })

  it('notes a failing export and an unknown session and still exports the rest', async () => {
    const known = 'aipg-agent-2222'
    const unknown = 'aipg-agent-3333'
    const exported = writeExport({ [known]: exportedSession(known) })
    const run = vi.fn<HermesCliRunner>(async (args, signal) => {
      if (args.includes('aipg-agent-0000')) {
        throw new Error(`Traceback (most recent call last):\n  File "${HOME}/hermes/cli.py"`)
      }
      return exported(args, signal)
    })

    const transcripts = await collectHermesTranscripts(['aipg-agent-0000', known, unknown], run, {
      homeDirectory: HOME,
    })

    expect(transcripts.included).toEqual([{ id: known, continuations: [] }])
    expect(transcripts.entries.map((entry) => entry.entry)).toEqual([
      `session/hermes/${known}.jsonl`,
    ])
    expect(transcripts.failed).toEqual([
      { id: 'aipg-agent-0000', reason: 'export failed: Traceback (most recent call last):' },
      { id: unknown, reason: 'not found in Hermes' },
    ])
  })

  it('gives up on an export that outlives its timeout and aborts it', async () => {
    const aborted: boolean[] = []
    const run = vi.fn<HermesCliRunner>(
      (_args, signal) =>
        new Promise<void>((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            aborted.push(true)
            reject(new Error('The operation was aborted'))
          })
        }),
    )

    const transcripts = await collectHermesTranscripts(['aipg-agent-4444'], run, {
      homeDirectory: HOME,
      timeoutMs: 20,
    })

    expect(aborted).toEqual([true])
    expect(transcripts.entries).toEqual([])
    expect(transcripts.failed).toEqual([
      { id: 'aipg-agent-4444', reason: 'timed out after 0.02 s' },
    ])
  })

  it('follows a compressed session onto its continuations', async () => {
    const root = 'aipg-agent-5555'
    const middle = '20261209_101500_ab12cd'
    const tip = '20261209_103000_ef34gh'
    const exported = writeExport({
      [root]: exportedSession(root, { end_reason: 'compression', ended_at: 1765444000 }),
      [middle]: exportedSession(middle, {
        parent_session_id: root,
        end_reason: 'compression',
        ended_at: 1765445000,
      }),
      [tip]: exportedSession(tip, { parent_session_id: middle }),
    })
    const run = vi.fn<HermesCliRunner>(async (args, signal) => {
      if (!args.includes('--lineage')) return exported(args, signal)
      expect(args).toEqual(
        expect.arrayContaining(['--format', 'md', '--lineage', 'logical', '--session-id', root]),
      )
      const manifest = { session_id: tip, lineage_session_ids: [root, middle, tip], format: 'md' }
      await fs.mkdir(args[2], { recursive: true })
      await fs.writeFile(path.join(args[2], 'manifest.jsonl'), `${JSON.stringify(manifest)}\n`)
    })

    const transcripts = await collectHermesTranscripts([root], run, { homeDirectory: HOME })

    expect(transcripts.included).toEqual([{ id: root, continuations: [middle, tip] }])
    expect(transcripts.entries.map((entry) => entry.entry)).toEqual([
      `session/hermes/${root}.jsonl`,
      `session/hermes/${middle}.jsonl`,
      `session/hermes/${tip}.jsonl`,
    ])
    expect(transcripts.failed).toEqual([])
  })

  it('does not look for continuations of a session that was not compressed', async () => {
    const id = 'aipg-agent-6666'
    const run = writeExport({ [id]: exportedSession(id, { end_reason: 'user_exit' }) })

    await collectHermesTranscripts([id], run, { homeDirectory: HOME })

    expect(run).toHaveBeenCalledTimes(1)
  })

  it('treats an export that wrote nothing as an unknown session', async () => {
    const run = vi.fn<HermesCliRunner>(async () => undefined)

    const transcripts = await collectHermesTranscripts(['aipg-agent-7777'], run, {
      homeDirectory: HOME,
    })

    expect(transcripts.failed).toEqual([{ id: 'aipg-agent-7777', reason: 'not found in Hermes' }])
  })

  it('reports a missing Hermes command as an export failure', async () => {
    const run = hermesCliRunner({
      bin: path.join(HOME, 'no-such-venv', 'bin', 'hermes'),
      env: process.env,
      cwd: HOME,
    })

    const transcripts = await collectHermesTranscripts(['aipg-agent-8888'], run, {
      homeDirectory: HOME,
    })

    expect(transcripts.failed).toEqual([
      { id: 'aipg-agent-8888', reason: 'export failed: Hermes command not found' },
    ])
  })
})
