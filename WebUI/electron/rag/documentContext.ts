import { appLoggerInstance } from '../observability/logger'
import { extractMessage } from '@/assets/js/errors/appError'
import type { EmbedInquiry, IndexedDocument } from '@/types/rag'
import { augmentSystemPrompt, formatRagSources, type RagSourceDocument } from '@/lib/ragSources'
import type { DocumentContextRequest } from '@/types/agentIpc'

const appLogger = appLoggerInstance

/** The passages a turn's question matched in its preset's document list. */
export type DocumentContext = {
  pageContents: string[]
  useGroupRetrieval: boolean
  sourceText: string | null
}

export type DocumentContextDeps = {
  ensureEmbeddingServerReady: (serviceName: string, embeddingModel: string) => Promise<void>
  getEmbeddingServerUrl: (serviceName: string) => Promise<string | null>
  embed: (inquiry: EmbedInquiry) => Promise<RagSourceDocument[]>
  loadDocuments: () => Promise<unknown[] | null>
}

let deps: DocumentContextDeps | null = null

export function setDocumentContextDeps(next: DocumentContextDeps): void {
  deps = next
}

export function resetDocumentContextDepsForTest(): void {
  deps = null
}

function requireDeps(): DocumentContextDeps {
  if (!deps) throw new Error('Document context deps not wired')
  return deps
}

function documentsByHash(documents: unknown[], hashes: string[]): IndexedDocument[] {
  const wanted = new Set(hashes)
  const matched: IndexedDocument[] = []
  for (const item of documents) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Partial<IndexedDocument>
    if (typeof rec.hash !== 'string' || !wanted.has(rec.hash)) continue
    matched.push(item as IndexedDocument)
  }
  return matched
}

/**
 * Searches the documents after the turn's GPU admit and model load. A failure
 * leaves the turn without document context rather than failing it.
 */
export async function retrieveDocumentContext(
  request: DocumentContextRequest,
  query: string,
  abortSignal?: AbortSignal,
): Promise<DocumentContext | null> {
  if (abortSignal?.aborted || !query.trim()) return null
  try {
    const d = requireDeps()
    await d.ensureEmbeddingServerReady(request.embeddingServiceName, request.embeddingModel)
    if (abortSignal?.aborted) return null

    const embeddingUrl = await d.getEmbeddingServerUrl(request.embeddingServiceName)
    if (!embeddingUrl) {
      appLogger.warn(
        `Embedding server not ready for ${request.embeddingServiceName}; no document context`,
        'electron-backend',
      )
      return null
    }

    const section = await d.loadDocuments()
    if (!section || section.length === 0) return null
    const ragList = documentsByHash(section, request.documentHashes)
    if (ragList.length === 0) {
      appLogger.warn(
        'No documents matched the turn hashes; no document context',
        'electron-backend',
      )
      return null
    }

    const results = await d.embed({
      prompt: query,
      ragList,
      backendBaseUrl: embeddingUrl,
      embeddingModel: request.embeddingModel,
      maxResults: request.maxResults,
      useGroupRetrieval: request.useGroupRetrieval,
      perDocResults: request.perDocResults,
    })
    if (abortSignal?.aborted || !results || results.length === 0) return null

    const pageContents = results
      .map((doc) => doc.pageContent)
      .filter((text): text is string => typeof text === 'string' && text.length > 0)
    if (pageContents.length === 0) return null

    return {
      pageContents,
      useGroupRetrieval: request.useGroupRetrieval,
      sourceText: formatRagSources(results) || null,
    }
  } catch (error) {
    appLogger.warn(
      `Document search failed; continuing without it: ${extractMessage(error)}`,
      'electron-backend',
    )
    return null
  }
}

/** Under Phison KM the context leads the prompt, the prefix its warmup cached; otherwise it trails. */
export function withDocumentContext(systemPrompt: string, context: DocumentContext): string {
  return augmentSystemPrompt(systemPrompt, context.pageContents, context.useGroupRetrieval)
}
