import { extractReasoningMiddleware, wrapLanguageModel, type LanguageModel } from 'ai'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { appLoggerInstance } from '../observability/logger'
import { fetchCloudUpstream } from '../adapters/cloudUpstream'
import { llmServerMtpArmed } from '../adapters/llmServerSnapshot'
import { openAiApiBase } from '@/lib/inferenceApiBase'
import { cloudReasoningRequestBody } from '@/lib/cloudReasoning'
import {
  cloudThinkingCacheKey,
  cloudThinkingStripsFor,
  resetCloudRejectionMemoryForTest,
  stripBodyKeys,
  type CloudThinkingDirection,
} from './cloudRejectionMemory'
import {
  reportCloudThinkingRecovery,
  reportCloudThinkingRejectionExhausted,
  runThinkingRecovery,
} from './cloudThinkingRecovery'
import type { ChatModelConfig } from '@/types/chatIpc'

// ── Main-side chat model factory (docs/architecture-target.md §7, step 6) ────
//
// Port of src/lib/chatModel.ts, config-driven: the renderer resolves backend
// selection, sampling and thinking kwargs at submit time and ships them on the
// turn request, and main builds the language model from that data. The
// endpoint is re-rooted onto the LATEST backend URL on every call — a
// llama-server relaunch moves ports, and pi-ai's stamped-URL lesson (see
// piLocalEndpoint.ts) applies to the AI SDK just the same.
//
// Also tracks in-flight inference streams for its whole lifetime (dispatch →
// body drained), the main-side twin of the renderer counter the image tools
// consult before freeing the GPU (waitForInferenceIdle → chat:inferenceIdle).

const appLogger = appLoggerInstance

export type ChatReadinessArgs = NonNullable<ChatModelConfig['readiness']>

export type ChatModelDeps = {
  /** Live API base for a local backend (llmServerBaseUrl), or null when down. */
  llmApiBase: (backend: 'llamaCPP' | 'openVINO') => string | undefined
  /** Relaunch a local backend (the relaunch-and-retry path). Throws on failure. */
  ensureBackendReadiness: (args: ChatReadinessArgs) => Promise<void>
  /** Decrypt one provider's stored API key. The plaintext stays in main. */
  readCloudProviderKey: (providerId: string) => string | null
}

let chatModelDeps: ChatModelDeps | null = null

export function setChatModelDeps(deps: ChatModelDeps): void {
  chatModelDeps = deps
}

export function resetChatModelDepsForTest(): void {
  chatModelDeps = null
  activeInferenceStreams = 0
  resetCloudRejectionMemoryForTest()
}

// ── In-flight inference stream tracking ────────────────────────────────────────

let activeInferenceStreams = 0

export function chatInferenceStreamsActive(): number {
  return activeInferenceStreams
}

function beginInferenceStream(): void {
  activeInferenceStreams++
}

function endInferenceStream(): void {
  if (activeInferenceStreams > 0) activeInferenceStreams--
}

/**
 * Builds the AI SDK language model for one chat turn. Reads nothing but the
 * request's config; the returned model resolves its endpoint per request so a
 * mid-turn relaunch (new port) or backend switch (/v1 ⇄ /v3) is honored.
 */
export function createMainChatModel(config: ChatModelConfig): LanguageModel {
  if (!chatModelDeps) throw new Error('Chat model deps not wired')
  const deps = chatModelDeps
  const isLocal = config.backend === 'llamaCPP' || config.backend === 'openVINO'

  // Set per request by `transformRequestBody`: the thinking parameters it added
  // on its own guess (as opposed to the user's explicit off-param), so the
  // fetch below can strip exactly those if the server rejects them.
  let autoReasoningParams: Record<string, unknown> | undefined

  function resolveApiBase(): string | undefined {
    if (config.backend !== 'cloud') {
      const live = deps.llmApiBase(config.backend)
      return live ? openAiApiBase(live) : undefined
    }
    const upstream = config.cloud?.upstreamBaseUrl
    if (upstream) return openAiApiBase(upstream)
    return config.baseUrl ? openAiApiBase(config.baseUrl) : undefined
  }

  const base = createOpenAICompatible({
    name: 'model',
    baseURL: `${resolveApiBase() ?? config.baseUrl}/`,
    includeUsage: true,
    transformRequestBody: (args) => {
      let body: Record<string, unknown> = args
      if (config.omitModelInBody) {
        body = { ...body }
        delete body.model
      }
      if (config.timingsPerToken) {
        body = { ...body, timings_per_token: true }
      }
      if (config.samplingRequestBody) {
        body = { ...body, ...config.samplingRequestBody }
      }
      if (config.backend === 'cloud' && config.cloudReasoning !== undefined) {
        // The off-selection — the model's own word or the provider's bundle —
        // from lib/cloudReasoning, which keeps this in step with what an agent
        // turn of the same model sends. The field is set only for gate-passing
        // models: `false` is a toggled-off one, and carries the explicit
        // disable its hybrid models need or they keep thinking by default.
        const rawReasoningBody = cloudReasoningRequestBody({
          model: config.modelId,
          upstreamBaseUrl: config.cloud?.upstreamBaseUrl ?? config.baseUrl ?? '',
          enabled: config.cloudReasoning,
          thinkingOff: config.cloudThinkingOff,
        })
        // A turn's parameters are our guess unless they carry the user's own
        // word: an on-turn is always auto (no manual ask exists), an off-turn
        // only without the Edit-Capabilities mechanism. The provider's checkbox
        // bundle is a guess too — its default is ours, not the user's — so it
        // passes through the 400-retry below and is trimmed to whatever this
        // server already accepted. A word never does: it goes out and fails
        // visibly if the server disagrees.
        const guessed =
          config.cloudReasoning === true || config.cloudThinkingOff?.kind !== 'mechanism'
        const rejectionKey =
          config.cloud?.providerId !== undefined
            ? cloudThinkingCacheKey(config.cloud.providerId, config.modelId)
            : undefined
        // What the server already rejected is pre-applied — to guesses only,
        // per direction: a remembered off-rejection must never strip the ask,
        // and the user's own word must not be trimmed either way.
        const cached =
          rejectionKey !== undefined
            ? cloudThinkingStripsFor(rejectionKey, config.cloudReasoning === true ? 'ask' : 'off')
            : []
        const reasoningBody = guessed ? stripBodyKeys(rawReasoningBody, cached) : rawReasoningBody
        autoReasoningParams =
          guessed && Object.keys(reasoningBody).length > 0 ? reasoningBody : undefined
        // The one line that says what actually went on the wire — the first
        // thing to read when a toggle does not seem to bite.
        appLogger.info(
          `[chatModel] cloud reasoning ${config.cloudReasoning ? 'on' : 'off'} for ` +
            `${config.modelId} (off ${JSON.stringify(config.cloudThinkingOff) ?? 'auto'}): ` +
            (Object.keys(reasoningBody).length > 0
              ? JSON.stringify(reasoningBody)
              : 'no parameters sent'),
          'electron-backend',
        )
        body = {
          ...body,
          ...reasoningBody,
        }
      }
      if (
        config.backend === 'openVINO' &&
        body.num_assistant_tokens !== undefined &&
        !llmServerMtpArmed('openVINO')
      ) {
        body = { ...body }
        delete body.num_assistant_tokens
      }
      const kwargs = {
        ...(body.chat_template_kwargs as Record<string, unknown> | undefined),
        ...(config.chatTemplateKwargs ?? {}),
      }
      if (Object.keys(kwargs).length > 0) {
        body = { ...body, chat_template_kwargs: kwargs }
      }
      return body
    },
    fetch: async (url, init) => {
      const doFetch = async (initOverride?: RequestInit): Promise<Response> => {
        const requestUrl = new URL(url as string)
        // Re-root onto the latest API base each call (port AND /vN path).
        const latestApiBase = resolveApiBase()
        if (latestApiBase) {
          const apiBase = new URL(latestApiBase)
          const endpointMatch = requestUrl.pathname.match(/\/v\d+\/(.+)$/)
          const endpoint = endpointMatch ? endpointMatch[1] : requestUrl.pathname.replace(/^\//, '')
          const basePath = apiBase.pathname.replace(/\/$/, '')
          requestUrl.protocol = apiBase.protocol
          requestUrl.hostname = apiBase.hostname
          requestUrl.port = apiBase.port
          requestUrl.pathname = `${basePath}/${endpoint}`
        }
        const effectiveInit = initOverride ?? init
        if (config.backend === 'cloud' && config.cloud) {
          return await fetchCloudUpstream({
            providerId: config.cloud.providerId,
            baseUrl: config.cloud.upstreamBaseUrl ?? '',
            authStyle: config.cloud.authStyle,
            url: requestUrl.toString(),
            init: effectiveInit,
            getKey: deps.readCloudProviderKey,
          })
        }
        return await globalThis.fetch(requestUrl.toString(), effectiveInit)
      }

      // A local inference server briefly answers with a transient error right
      // after it (re)starts, before its routes are mounted (see chatModel.ts
      // for the two observed shapes). Re-issue until it clears or the budget
      // elapses; only these exact signals, so a persistent 4xx is never masked.
      const isTransientRestartSignal = (status: number, body: string): boolean => {
        const lower = body.toLowerCase()
        if (status === 400 && lower.includes('invalid request url')) return true
        if (status === 404 && lower.includes('graph definition') && lower.includes('not found')) {
          return true
        }
        return false
      }
      const doFetchWithRouteRetry = async (): Promise<Response> => {
        const retryDelayMs = 400
        const retryBudgetMs = 20_000
        const deadline = Date.now() + retryBudgetMs
        let response = await doFetch()
        while (!response.ok && isLocal) {
          let body: string
          try {
            body = await response.clone().text()
          } catch {
            break
          }
          if (!isTransientRestartSignal(response.status, body)) break
          if (Date.now() >= deadline) break
          await new Promise((resolve) => setTimeout(resolve, retryDelayMs))
          response = await doFetch()
        }
        return response
      }

      // Track one attempt as an in-flight inference stream for its whole
      // lifetime — dispatch until the body is fully read, cancelled or
      // errored — so the GPU-swap paths can wait for idle before stopping the
      // chat backend mid-stream.
      const runTracked = async (): Promise<Response> => {
        beginInferenceStream()
        let response: Response
        try {
          response = await doFetchWithRouteRetry()
          // A server that answers our thinking parameters with a 400 must not
          // lose the whole chat turn to that guess. The staged retry in
          // cloudThinkingRecovery decides whether the failure is about the
          // parameters at all, what to strip in which order, and reports what
          // it learned (same-run cache + the `cloud-thinking-learned` event,
          // whose renderer handler writes the durable Edit-Capabilities state).
          // An explicit off-mechanism never passes through here.
          if (
            !response.ok &&
            autoReasoningParams &&
            init?.body &&
            config.cloud?.providerId !== undefined
          ) {
            const direction: CloudThinkingDirection = config.cloudReasoning === true ? 'ask' : 'off'
            const outcome = await runThinkingRecovery({
              response,
              requestBody: init.body,
              sentKeys: Object.keys(autoReasoningParams),
              refetch: (body) => doFetch({ ...init, body }),
            })
            if (outcome.outcome === 'recovered') {
              reportCloudThinkingRecovery({
                providerId: config.cloud.providerId,
                modelId: config.modelId,
                direction,
                sentKeys: Object.keys(autoReasoningParams),
                strippedKeys: outcome.strippedKeys,
              })
              response = outcome.response
            } else if (outcome.outcome === 'exhausted') {
              reportCloudThinkingRejectionExhausted({
                providerId: config.cloud.providerId,
                modelId: config.modelId,
                direction,
                sentKeys: Object.keys(autoReasoningParams),
              })
            }
          }
        } catch (error) {
          endInferenceStream()
          throw error
        }
        if (!response.ok) {
          response
            .clone()
            .text()
            .then((body) =>
              appLogger.error(
                `[inference] backend responded ${response.status} ${response.statusText}: ${
                  body?.trim() || '(empty body)'
                } (backend=${config.backend})`,
                'electron-backend',
              ),
            )
            .catch(() => {})
        }
        if (!response.body) {
          endInferenceStream()
          return response
        }
        let settled = false
        const settle = () => {
          if (settled) return
          settled = true
          endInferenceStream()
        }
        const reader = response.body.getReader()
        const tracked = new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              const { done, value } = await reader.read()
              if (done) {
                settle()
                controller.close()
                return
              }
              controller.enqueue(value)
            } catch (error) {
              settle()
              controller.error(error)
            }
          },
          cancel(reason) {
            settle()
            return reader.cancel(reason)
          },
        })
        return new Response(tracked, {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        })
      }

      try {
        return await runTracked()
      } catch (error) {
        if (init?.signal?.aborted) throw error
        if (!isLocal || !config.readiness) throw error
        appLogger.warn(
          `Inference request failed; relaunching backend and retrying once: ${String(error)}`,
          'electron-backend',
        )
        await deps.ensureBackendReadiness(config.readiness)
        return await runTracked()
      }
    },
  }).chatModel(config.backend === 'cloud' ? config.modelId : config.modelId.split('/').join('---'))

  // Cloud providers inline reasoning in the text stream; extract it into
  // reasoning parts so the UI renders it as collapsible thinking.
  if (config.backend !== 'cloud' || !config.extractReasoning) return base
  return wrapLanguageModel({
    model: base,
    middleware: extractReasoningMiddleware({ tagName: 'think' }),
  })
}
