import path from 'node:path'
import fs from 'node:fs'
import type { Document } from '@langchain/classic/document'
import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import type {
  EmbedInquiry,
  IndexedDocument,
  RagPassageSource,
  RagToolDetails,
  ValidFileExtension,
} from '@/types/rag'
import { RAG_PREPARE_EMBEDDING_MODEL } from '@/types/agentCapabilities'
import {
  executeToolInRenderer,
  jsonSchemaParameters,
  textResult,
  type SkillSource,
} from '../piCustomTools.ts'
import { loadPi } from '../piRuntime.ts'
import { ragAccess } from '../ragAccess.ts'
import { documentExtension, indexedDocument } from '../documentIndex.ts'
import { mountedFolderSandboxPath } from '@/lib/mountedFolders'
import { realFileInside } from '../hostPathContainment.ts'
import { ATTACHMENTS_DIR, SANDBOX_ATTACHMENTS_DIR } from '../workspaceAttachments.ts'
import type { AgentCapability, CapabilityHost } from './types.ts'

// ── rag capability ───────────────────────────────────────────────────────────
//
// Semantic search over workspace documents: split + embed each file on first
// use (langchain worker), then return the k best-matching passages as the tool
// result. The agent's alternative — `read` — pulls the
// whole file into context, which is exactly what this avoids. Chunks are never
// injected into the system prompt (that is the chat pipeline's shape). Splits are
// shared with indexing on attach (documentIndex.ts); chunk embeddings are
// disk-cached by the langchain worker, namespaced per embedding model.

const RAG_TOOL_DESCRIPTION =
  'Semantic search over one or more large documents in the workspace (pdf, docx, doc, md, txt). ' +
  "Pass a list of file paths and a question; it returns the k best-matching passages across the merged documents, each labelled with its source file and page or line numbers. Use it to answer questions about documents too large to read into context in full. Prefer 'read' for small files. " +
  'The first call on a file indexes it and can take a while; later calls are fast. ' +
  "For documents in a Mounted Folder, 'find' them there first, then pass their paths; it takes files, not folders."

// Mirrors piToolOperations.SANDBOX_WORKDIR, where a game's workspace is mounted when the host
// names no other mount. Defined here so this module stays free of piToolOperations' imports.
const SANDBOX_WORKDIR = '/workspace'

const RAG_SKILL: SkillSource = {
  name: 'document-search',
  description:
    'Find answers inside large workspace documents (PDF, Word, Markdown, text) with the `rag` tool instead of reading them whole.',
  body: [
    '`read` loads a whole file into context — fine for code, wrong for a 300-page PDF.',
    'For questions about big documents, call `rag` with a list of file paths',
    '(workspace-relative like "report.pdf", the absolute form other tools show, or a',
    'file in a Mounted Folder) and the question; it returns the best-matching',
    'passages, each labelled with the file it came from.',
    '',
    '- Pass multiple files to search across them at once; the top-k passages are',
    '  ranked over the merged document set.',
    '- The first call on a file indexes it (slow on big PDFs); later calls return fast.',
    '  Do not re-call with the same query to "check" the result.',
    '- Raise `k` (default 5, max 20) when you need broader coverage of the documents.',
    '- Passages carry page numbers for PDFs and line ranges for text — cite them.',
    '- Unsupported file types (code, images, …) are not indexable; use `read` instead.',
    '- Invalid files are skipped with a note; the rest are still searched.',
  ].join('\n'),
}

const RAG_INPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    files: {
      type: 'array',
      items: { type: 'string' },
      description:
        'Paths of the documents to search — workspace-relative ("report.pdf"), the absolute form other tools show, or a file in a Mounted Folder. Pass one or more files (not folders); they are searched as a merged set.',
    },
    query: {
      type: 'string',
      description: 'The question or topic to find passages about.',
    },
    k: {
      type: 'integer',
      description: 'How many passages to return across all documents (default 5, max 20).',
    },
  },
  required: ['files', 'query'],
}

const DEFAULT_K = 5
const MAX_K = 20
/** Chunks are model context; a runaway k must not eat the window. */
const MAX_RESULT_CHARS = 20_000

type RagToolParams = {
  files?: unknown
  query?: unknown
  k?: unknown
}

type DocumentRoot = { sandboxPath: string; hostPath: string }

function documentRoots(host: CapabilityHost): DocumentRoot[] {
  return [
    { sandboxPath: host.workspaceMount ?? SANDBOX_WORKDIR, hostPath: host.workspaceDir },
    ...(host.attachmentsDir
      ? [
          {
            sandboxPath: host.attachmentsMount ?? SANDBOX_ATTACHMENTS_DIR,
            hostPath: host.attachmentsDir,
          },
        ]
      : []),
    ...(host.mountedFolders ?? []).map((folder) => ({
      sandboxPath: mountedFolderSandboxPath(folder),
      hostPath: folder.hostPath,
    })),
  ]
}

/**
 * Resolve a model-provided path to a host file inside the workspace or a Mounted Folder.
 * A sandbox path (the workspace mount or `/mnt/<name>/…`) must stay inside that one root (by realpath);
 * relative paths are workspace-relative; a real host path may sit in any root.
 */
function resolveDocumentFile(roots: readonly DocumentRoot[], inputPath: string): string | null {
  const found = resolveInRoots(roots, inputPath)
  // A Session attachment named the way it was before it left the Workspace.
  const legacy = inputPath.startsWith(`${ATTACHMENTS_DIR}/`)
  if (found || !legacy || !roots.some((root) => root.sandboxPath === SANDBOX_ATTACHMENTS_DIR)) {
    return found
  }
  return resolveInRoots(roots, `/${inputPath}`)
}

function resolveInRoots(roots: readonly DocumentRoot[], inputPath: string): string | null {
  if (!inputPath) return null
  const [workspace] = roots
  const sandboxPath = path.isAbsolute(inputPath)
    ? inputPath
    : `${workspace.sandboxPath}/${inputPath}`
  const sandboxRoot = roots
    .filter((root) => sandboxPath.startsWith(root.sandboxPath + '/'))
    .sort((a, b) => b.sandboxPath.length - a.sandboxPath.length)[0]
  if (sandboxRoot) {
    return realFileInside(
      sandboxRoot.hostPath,
      sandboxPath.slice(sandboxRoot.sandboxPath.length + 1),
    )
  }
  if (!path.isAbsolute(inputPath)) return null
  for (const root of roots) {
    const real = realFileInside(root.hostPath, inputPath)
    if (real) return real
  }
  return null
}

function chunkLocation(metadata: Document['metadata']): string | undefined {
  const loc = (metadata as Record<string, unknown> | undefined)?.loc as
    Record<string, unknown> | undefined
  const page = typeof loc?.pageNumber === 'number' ? `page ${loc.pageNumber}` : undefined
  const lines = loc?.lines as { from?: number; to?: number } | undefined
  const lineRange =
    lines && typeof lines.from === 'number'
      ? `lines ${lines.from}-${typeof lines.to === 'number' ? lines.to : lines.from}`
      : undefined
  const where = [page, lineRange].filter(Boolean).join(', ')
  return where || undefined
}

function userFileLabel(input: string, workspaceMount: string): string {
  if (input.startsWith(workspaceMount + '/')) return input.slice(workspaceMount.length + 1)
  return input
}

const DECLINED_TEXT =
  'The user declined the embedding model download, so documents cannot be indexed. ' +
  "Read the documents with 'read' instead."

const CANCELLED_TEXT = 'Document search was cancelled.'

function abortError(): Error {
  const error = new Error(CANCELLED_TEXT)
  error.name = 'AbortError'
  return error
}

function isAbort(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  if ((error as { name?: string }).name === 'AbortError') return true
  return error instanceof Error && error.message === 'Tool execution aborted.'
}

/** Settle on abort. The langchain worker has no cancel, so a split may still finish. */
async function untilAbort<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work
  if (signal.aborted) {
    void work.catch(() => {})
    throw abortError()
  }
  return await new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError())
    signal.addEventListener('abort', onAbort, { once: true })
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

function coerceFileList(raw: unknown): string[] {
  if (typeof raw === 'string') return raw.trim() ? [raw.trim()] : []
  if (!Array.isArray(raw)) return []
  return raw
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter((s) => s.length > 0)
}

/** The passages that fit the result, in rank order. */
function shownChunks(chunks: Document[]): Document[] {
  const shown: Document[] = []
  let used = 0
  for (const chunk of chunks) {
    const content = chunk.pageContent.trim()
    if (!content) continue
    if (used > 0 && used + content.length > MAX_RESULT_CHARS) break
    used += content.length
    shown.push(chunk)
  }
  return shown
}

function chunkFileLabel(chunk: Document, labelForSource: Map<string, string>): string | undefined {
  const source = (chunk.metadata as Record<string, unknown> | undefined)?.source
  return typeof source === 'string'
    ? (labelForSource.get(source) ?? path.basename(source))
    : undefined
}

function passageSources(
  chunks: Document[],
  labelForSource: Map<string, string>,
): RagPassageSource[] {
  return shownChunks(chunks).flatMap((chunk) => {
    const file = chunkFileLabel(chunk, labelForSource)
    if (!file) return []
    const loc = (chunk.metadata as Record<string, unknown> | undefined)?.loc as
      Record<string, unknown> | undefined
    const lines = loc?.lines as { from?: number; to?: number } | undefined
    return [
      {
        file,
        ...(typeof loc?.pageNumber === 'number' ? { page: loc.pageNumber } : {}),
        ...(lines && typeof lines.from === 'number'
          ? {
              lines: { from: lines.from, to: typeof lines.to === 'number' ? lines.to : lines.from },
            }
          : {}),
      },
    ]
  })
}

function formatChunks(
  chunks: Document[],
  labelForSource: Map<string, string>,
  k: number,
  documentCount: number,
): string {
  const blocks: string[] = []
  let shown = 0
  for (const chunk of shownChunks(chunks)) {
    const content = chunk.pageContent.trim()
    shown += 1
    const where = chunkLocation(chunk.metadata)
    const fileLabel = chunkFileLabel(chunk, labelForSource)
    let detail: string
    if (fileLabel && where) detail = ` — ${fileLabel} (${where})`
    else if (fileLabel) detail = ` — ${fileLabel}`
    else if (where) detail = ` (${where})`
    else detail = ''
    const header = `── passage ${shown}${detail} ──`
    blocks.push(`${header}\n${content}`)
  }
  const truncated =
    shown < chunks.length ? '\n\n(more passages matched but were left out to fit the context)' : ''
  const docWord = documentCount === 1 ? 'document' : 'documents'
  return `${shown} passage(s) from ${documentCount} ${docWord} (k=${k}):\n\n${blocks.join('\n\n')}${truncated}`
}

async function buildRagTool(host: CapabilityHost): Promise<ToolDefinition[]> {
  const pi = await loadPi()
  const roots = documentRoots(host)

  // Session-scoped: built once per session, dies with its tools.
  const preparedDownloads = new Set<string>()
  const declinedDownloads = new Set<string>()

  return [
    pi.defineTool({
      name: 'rag',
      label: 'rag',
      description: RAG_TOOL_DESCRIPTION,
      parameters: jsonSchemaParameters(RAG_INPUT_SCHEMA),
      execute: async (toolCallId, params, signal) => {
        const { files, query, k: rawK } = (params ?? {}) as RagToolParams
        const question = typeof query === 'string' ? query.trim() : ''
        const parsedK = Math.trunc(Number(rawK ?? DEFAULT_K))
        const k = Math.min(MAX_K, Math.max(1, Number.isNaN(parsedK) ? DEFAULT_K : parsedK))
        const embeddingModel = host.embeddingModel
        const embeddingBackend = host.embeddingBackend ?? 'llamaCPP'

        const fileList = coerceFileList(files)
        if (fileList.length === 0 || !question) {
          return textResult('Provide a non-empty "files" list and a "query".')
        }
        if (!embeddingModel) {
          return textResult(
            'No embedding model is configured for this session, so documents cannot be indexed. ' +
              'Answer from what you can read directly.',
          )
        }

        // Resolve + validate every file before prompting for the embedding model,
        // so a batch of invalid paths never triggers a download dialog.
        const skipped: string[] = []
        const valid: {
          input: string
          realPath: string
          extension: ValidFileExtension
          mtimeMs: number
        }[] = []
        const seenPaths = new Set<string>()
        for (const input of fileList) {
          const realPath = resolveDocumentFile(roots, input)
          if (!realPath) {
            skipped.push(`"${input}" — not a file in the workspace folder or a Mounted Folder`)
            continue
          }
          if (seenPaths.has(realPath)) continue
          seenPaths.add(realPath)
          const extension = documentExtension(realPath)
          if (!extension) {
            skipped.push(`"${input}" — not an indexable document (pdf, docx, doc, md, txt)`)
            continue
          }
          let mtimeMs = 0
          try {
            mtimeMs = fs.statSync(realPath).mtimeMs
          } catch {
            skipped.push(`"${input}" — could not read the file`)
            continue
          }
          valid.push({ input, realPath, extension, mtimeMs })
        }

        if (valid.length === 0) {
          return textResult(
            `No documents could be searched. Skipped:\n${skipped.map((s) => `  - ${s}`).join('\n')}\n\nRead the files with 'read' instead.`,
          )
        }

        try {
          const serverKey = `${embeddingBackend}/${embeddingModel}`
          if (declinedDownloads.has(serverKey)) return textResult(DECLINED_TEXT)
          if (!preparedDownloads.has(serverKey)) {
            // The renderer owns the download policy (shared dialog), so a
            // missing embedding model is prompted for on first actual use —
            // the same UX as chat and media. A decline is remembered for the
            // session; a failed download can be retried on the next call.
            const prep = (await untilAbort(
              executeToolInRenderer(
                host.sessionId,
                RAG_PREPARE_EMBEDDING_MODEL,
                { model: embeddingModel, backend: embeddingBackend },
                toolCallId,
                signal ?? undefined,
              ),
              signal,
            )) as { status?: unknown; error?: unknown } | null
            if (prep?.status === 'declined') {
              declinedDownloads.add(serverKey)
              return textResult(DECLINED_TEXT)
            }
            if (prep?.status !== 'ready') {
              const reason =
                typeof prep?.error === 'string' && prep.error ? prep.error : 'download failed'
              return textResult(
                `The embedding model "${embeddingModel}" could not be downloaded (${reason}). ` +
                  "Read the documents with 'read' instead.",
              )
            }
            preparedDownloads.add(serverKey)
          }

          const ragList: IndexedDocument[] = []
          const labelForSource = new Map<string, string>()
          for (const { input, realPath, extension, mtimeMs } of valid) {
            let doc: IndexedDocument
            try {
              doc = await untilAbort(indexedDocument(realPath, extension, mtimeMs), signal)
            } catch (error) {
              if (isAbort(error)) throw error
              skipped.push(
                `"${input}" — ingest failed: ${error instanceof Error ? error.message : String(error)}`,
              )
              continue
            }
            if (!doc.splitDB || doc.splitDB.length === 0) {
              skipped.push(`"${input}" — no indexable text content`)
              continue
            }
            ragList.push({ ...doc, isChecked: true })
            labelForSource.set(realPath, userFileLabel(input, roots[0].sandboxPath))
          }

          if (ragList.length === 0) {
            return textResult(
              `No documents could be indexed for this query. Skipped:\n${skipped.map((s) => `  - ${s}`).join('\n')}`,
            )
          }

          let baseUrl: string
          try {
            // Every retrieval: a media call stops this server, and the next
            // start comes back on a different port.
            baseUrl = await untilAbort(
              ragAccess().ensureEmbeddingServer(embeddingBackend, embeddingModel),
              signal,
            )
          } catch (error) {
            if (isAbort(error)) throw error
            return textResult(
              `Could not start the embedding model "${embeddingModel}" ` +
                `(${error instanceof Error ? error.message : String(error)}). ` +
                "Read the documents with 'read' instead.",
            )
          }

          const inquiry: EmbedInquiry = {
            prompt: question,
            ragList,
            backendBaseUrl: baseUrl,
            embeddingModel,
            maxResults: k,
            useGroupRetrieval: false,
          }
          const chunks = await untilAbort(ragAccess().retrieve(inquiry), signal)
          if (chunks.length === 0) {
            const tail =
              skipped.length > 0 ? `\n\nSkipped:\n${skipped.map((s) => `  - ${s}`).join('\n')}` : ''
            return textResult(`No passage matched the query.${tail}`)
          }
          const body = formatChunks(chunks, labelForSource, k, ragList.length)
          const tail =
            skipped.length > 0 ? `\n\nSkipped:\n${skipped.map((s) => `  - ${s}`).join('\n')}` : ''
          const details: RagToolDetails = { sources: passageSources(chunks, labelForSource) }
          return { content: [{ type: 'text' as const, text: `${body}${tail}` }], details }
        } catch (error) {
          if (isAbort(error)) return textResult(CANCELLED_TEXT)
          return textResult(
            `Document search failed: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
      },
    }) as ToolDefinition,
  ]
}

export const ragCapability: AgentCapability = {
  id: 'rag',
  label: 'Document search',
  summary:
    'Answer questions about large workspace documents (PDF, Word, Markdown, text) by searching them semantically instead of reading them whole. Pass one or more files to search across them as a merged set.',
  skills: [RAG_SKILL],
  buildTools: buildRagTool,
  requestable: true,
  unavailableReason: (host) =>
    host.embeddingModel
      ? undefined
      : 'No embedding model selected — pick one in the Attributes tab to enable it.',
  lazyEligible: true,
}

export const testables = {
  DEFAULT_K,
  MAX_K,
  MAX_RESULT_CHARS,
  resolveDocumentFile,
  coerceFileList,
  userFileLabel,
  formatChunks,
  chunkLocation,
}
