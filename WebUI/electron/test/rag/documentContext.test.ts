import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DocumentContextRequest } from '@/types/agentIpc'
import { PHISON_KM_RAG_PREFIX } from '@/types/phisonKmRag'
import { augmentSystemPrompt } from '@/lib/ragSources'

vi.mock('../../observability/logger.ts', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const { retrieveDocumentContext, setDocumentContextDeps, resetDocumentContextDepsForTest } =
  await import('../../rag/documentContext')

const request: DocumentContextRequest = {
  documentHashes: ['hash-a'],
  useGroupRetrieval: false,
  embeddingServiceName: 'llamacpp-backend',
  embeddingModel: 'bge',
  maxResults: 8,
  perDocResults: 5,
}
const query = 'what is the warranty'

const matchedDoc = {
  hash: 'hash-a',
  filename: 'warranty.pdf',
  filepath: '/docs/warranty.pdf',
  type: 'pdf',
  isChecked: true,
  splitDB: [],
}

function wire(overrides: Record<string, unknown> = {}) {
  const ensureEmbeddingServerReady = vi.fn(async () => {})
  const getEmbeddingServerUrl = vi.fn(async () => 'http://127.0.0.1:39200')
  const embed = vi.fn(async () => [
    {
      pageContent: 'two years parts',
      metadata: { source: '/docs/warranty.pdf', loc: { lines: { from: 3, to: 5 } } },
    },
  ])
  const loadDocuments = vi.fn(async () => [matchedDoc, { hash: 'other', splitDB: [] }])
  setDocumentContextDeps({
    ensureEmbeddingServerReady,
    getEmbeddingServerUrl,
    embed,
    loadDocuments,
    ...overrides,
  })
  return { ensureEmbeddingServerReady, getEmbeddingServerUrl, embed, loadDocuments }
}

describe('retrieveDocumentContext', () => {
  beforeEach(() => {
    resetDocumentContextDepsForTest()
  })

  afterEach(() => {
    resetDocumentContextDepsForTest()
  })

  it('matches hashes, embeds, and formats sources', async () => {
    const d = wire()
    const context = await retrieveDocumentContext(request, query)

    expect(d.ensureEmbeddingServerReady).toHaveBeenCalledWith('llamacpp-backend', 'bge')
    expect(d.embed).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: query,
        backendBaseUrl: 'http://127.0.0.1:39200',
        embeddingModel: 'bge',
        ragList: [matchedDoc],
      }),
    )
    expect(context?.sourceText).toBe('warranty.pdf (Lines 3-5)')
    const prompt = augmentSystemPrompt('Be brief.', context!.pageContents, false)
    expect(prompt).toContain('two years parts')
    expect(prompt.startsWith('Be brief.')).toBe(true)
  })

  it('leads the prompt with the KM prefix when group retrieval is on', async () => {
    wire()
    const context = await retrieveDocumentContext({ ...request, useGroupRetrieval: true }, query)
    expect(context!.useGroupRetrieval).toBe(true)
    expect(
      augmentSystemPrompt('Be brief.', context!.pageContents, true).startsWith(
        PHISON_KM_RAG_PREFIX,
      ),
    ).toBe(true)
  })

  it('has no context when the embedding URL is missing', async () => {
    const d = wire({ getEmbeddingServerUrl: vi.fn(async () => null) })
    expect(await retrieveDocumentContext(request, query)).toBeNull()
    expect(d.embed).not.toHaveBeenCalled()
  })

  it('has no context when no document hashes match', async () => {
    const d = wire({ loadDocuments: vi.fn(async () => [{ hash: 'nope' }]) })
    expect(await retrieveDocumentContext(request, query)).toBeNull()
    expect(d.embed).not.toHaveBeenCalled()
  })

  it('has no context when embed throws, so the turn still answers', async () => {
    wire({
      embed: vi.fn(async () => {
        throw new Error('langchain down')
      }),
    })
    await expect(retrieveDocumentContext(request, query)).resolves.toBeNull()
  })

  it('searches nothing for an aborted turn or an empty prompt', async () => {
    const d = wire()
    expect(await retrieveDocumentContext(request, query, AbortSignal.abort())).toBeNull()
    expect(await retrieveDocumentContext(request, '  ')).toBeNull()
    expect(d.ensureEmbeddingServerReady).not.toHaveBeenCalled()
  })
})
