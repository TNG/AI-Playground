# Local inference

> Keep current: when you change behavior described here, update this file in the same commit.

How a local chat or agent turn reaches llama.cpp or OVMS: what the model catalog may declare, how
sampling and thinking reach the request body, which `llama-server` flags a model asks for, and the
request plumbing Pi needs so local agent turns behave like chat turns. VRAM fitting is covered in
[vram-fit.md](vram-fit.md); planning-phase thinking in [game-agent.md](game-agent.md).

## Document context (aiDAPTIV, Phison KM)

Every conversational preset runs on Pi (see [Pi agent requests](#pi-agent-requests)); there is no
chat turn engine. Assistant searches its attached documents with the `rag` tool. A preset with
`enableRAG` (aiDAPTIV) keeps a global document list instead (`textInference.ragList`), and its
turns ship `documentContext` (`buildDocumentContextRequest`, `src/lib/documentContextRequest.ts`).

1. After the turn's admit and model load, `piTurnRunner` searches the checked documents with the
   prompt (`electron/rag/documentContext.ts`).
2. A `before_provider_request` extension (`electron/agent/piDocumentContext.ts`) writes the matches
   into the system prompt of every request the turn makes.
3. The sources ride the reply's metadata as Source Docs (`ragSource`).

- The matches never enter the session's records — Pi would diff a changed system prompt into a
  message further down, forfeiting the KV cache.
- Under Phison KM the whole merged group leads the prompt (`phisonKmContextPrefix`), byte-identical
  to what the warmup prefilled (`electron/chat/phisonKmWarmup.ts`), so the KV cache is reused; the
  warmup's `chat_template_kwargs` come from the same `chatTemplateKwargs()` the turn sends.
- A KM turn offers no tools — Qwen3.5's template renders the tool list ahead of the system text
  and gpt-oss flags tools in its header, so a warmup sent at upload time, which cannot know the
  turn's tools, would share almost nothing with the question. An answer's metrics line names its
  prompt-cache hits.
- llama-server picks the warmed slot only when the shared prefix is a tenth of the prompt, so a
  tiny document is not reused even when it matches.

**Testing KM without a Phison SSD.** In developer mode the prompt bar offers `aiDAPTIV (test)`
(`src/lib/devKmPreset.ts`): KM on the standard llama.cpp build with Qwen3.5-4B, the build gate
lifted for that preset alone (`simulatesPhison` in `phisonKmRag.ts`). `e2e/phison-km.spec.ts`
drives it — context floor, upload → pre-read with Send held, an answer with Source Docs, and the
question's first call reusing the pre-read prefix. It cannot cover aiDAPTIV's own build, its SSD
offload, or its speed.

## Model catalog

`WebUI/external/models.json` is parsed with `ModelSchema` (`src/types/shared.ts`). Entries become
renderer models in `store/models.ts` (`refreshModels`), `store/textInference.ts` (`llmModels`) and
the model library (`src/assets/js/models/library.ts`, `store/modelLibrary.ts`).

- A new catalog field must be added to `ModelSchema` and copied through each of those builders —
  Zod strips unknown keys and every builder copies field by field, so it silently vanishes.
- `llamaCppArgs` and `inferenceDefaults` are per model, not per preset — they describe what that
  model's server and template need, and must not leak into another model's turns.

## Sampling and thinking

`inferenceDefaults` holds the publisher's recommendation: top-level keys are the base, `thinking` /
`instruct` override per mode, `reasoningEffort` names the default depth.
`src/lib/samplingDefaults.ts` resolves the profile (`resolveSampling`), maps it to wire names
(`toRequestBody`) and builds `chat_template_kwargs` (`chatTemplateKwargs`). `textInference` exposes
the result as `samplingRequestBody`; agent turns get the same via `buildSamplingParams` in
`store/agentModeTurn.ts`.

- `temperature` and `reasoningEffort` become defaults of user-facing settings, replaced only while
  the setting still equals the value last adopted (`isAdoptable`) — a preset's own temperature or a
  user's choice survives model switches and thinking toggles.
- The profile re-resolves on model change and on the thinking state — hybrid-thinking models want
  different numbers per mode.
- `top_p`, `top_k`, `min_p` and penalties have no UI and ride the request body only.
- `temperature` is left out of `toRequestBody` — the slider reaches the request on its own, and a
  stale model default must not override it.
- Dialects differ: llama.cpp gets `repeat_penalty` + `min_p`, OVMS `repetition_penalty` and no
  `min_p` — the same knob under the name each server actually reads.
- Cloud turns get no recommended sampling — providers reject parameters they do not model, and the
  recommendation was written for the local weights.
- `enable_thinking` is always stated when the model has a toggle — Qwen3 thinks by default and
  gemma4 does not, so silence means different things per family.
- `reasoning_effort` is sent only when the turn thinks — a turn without a trace has nothing to size.
- Reasoning effort travels with the model, not the preset, and is set for the agent case (Qwen3.8
  recommends `low`) — an agent pays for thinking on every step, chat once per reply.
- Hermes' own `reasoning_effort` (its default `medium`, or a level picked in its dashboard) is
  dropped for local models and reaches only cloud ones — Qwen4's template rejects levels it does
  not take, and the model's recommended effort already rides `chat_template_kwargs`.

## llama-server flags

`llamaCppArgs` is a parameter string in the backend-settings syntax. It rides
`ensureBackendReadiness` beside `contextSize` and is assembled in
`electron/adapters/backends/llamaCppBackendService.ts`.

- Model flags go through `sanitizeUserLlamaCppParameters` like the user's — the catalog can be
  refreshed from a remote repo, so it must not be able to bind off loopback.
- `buildLlmServerArgs` puts model flags before the user's and `--host 127.0.0.1` last —
  llama-server lets the later flag win, so the user still overrides and nothing leaves loopback.
- A change of `llamaCppArgs` relaunches the server — flags are baked into the command line.
- `splitParameterString` (`src/lib/parameterString.ts`) tokenizes like a shell — a flag value can
  be a quoted sentence (`--reasoning-budget-message`), and `spawn` has no shell to strip quotes.
- Only llama.cpp reads it — OVMS has a different command line.

### Speculative decoding and reasoning budget

- MTP-carrying GGUFs set `--spec-type draft-mtp` — llama-server otherwise loads and discards the
  MTP layers; drafting off them roughly doubled Qwen3.8-27B decode on Arc B390 for ~3 GB and no
  second model.
- The Qwen3.8-27B entries (and Qwen4-35B-A3B) omit `--spec-default` — on Qwen3.8 it adds an n-gram
  drafter that, at ~87% MTP acceptance, drafted more and was accepted less, even on edit-heavy
  turns. Qwen3.5-9B-MTP and Qwen3.6-35B-A3B still use it; measure per model before changing.
- Compare drafter configurations on llama.cpp's draft/accept counters, not wall time — timings
  swing ±30% between identical runs on the same box.
- Don't use `ngram-simple` or `ngram-map-k4v` — both were slower than no speculation and changed
  output at temperature 0.
- Qwen3.8 entries cap thinking with `--reasoning-budget 2048` plus a message telling the model to
  act — `reasoning_effort: low` alone still let it write a whole game inside one thinking block.
- The budget lives in `llamaCppArgs`, not the request — llama-server ignores `reasoning_budget` in
  the body, and a per-model flag never reaches another model's turns.
- Don't add `--reasoning-preserve` — Pi already resends every stored thinking block as
  `reasoning_content`, and Qwen3.8's template keeps them when `preserve_thinking` is unset, which
  is exactly what the flag's default leaves it.
- Qwen3.6's llama.cpp entries set `--chat-template-kwargs '{"preserve_thinking":true}'`, or its
  template drops earlier thinking and every message re-reads the conversation; OVMS can't take it.
- Qwen3.5 and gpt-oss drop earlier thinking with no switch and aren't trained to keep it; leave them.
- `buildLlmServerArgs` merges every `--chat-template-kwargs` into one (later keys win), since
  llama-server keeps only the last and a user's own would drop the model's.

### Prompt-prefix stability

- Never rewrite history mid-prompt (dropping reasoning, re-summarizing, renumbering tool ids) — it
  moves the KV-cache divergence point to the front; at ~130 tok/s prefill (27B on Arc B390) a
  smaller rewritten prompt took longer than the full one that reused its cache.
- Hermes re-sorts tool-call argument keys; the proxy swaps each call's original string back by id
  when it parses to the same JSON (`toolCallArguments.ts`), so a written file isn't re-read.
- The Hermes proxy pins its llama.cpp requests to slot 0 (`id_slot`), so a message sent while a
  stopped request is still cancelling waits for that slot instead of re-reading in an empty one.
- AIPG's Hermes config turns the after-turn background review off for every model
  (`auxiliary.background_review.enabled: false`): an invisible extra turn over the whole
  conversation that ran for minutes per step locally. Memories and skills are saved only when the
  model does so in the turn.
- Only requests that declare tools are pinned: Hermes' conversation, its background review and
  its retries do; titles, compression summaries and vision/approval calls (`call_llm`) don't, so
  they never replace slot 0. With `-np 1` they still evict it. All Hermes Sessions share slot 0.
- A thinking-off retry ("continue where you left off") belongs to the conversation: unpinned, it
  re-reads the whole prompt in another slot, and the shared KV cache then purges slot 0 as well.
- The proxy logs one `LLM proxy completion:` line per request (slot, output cap, thinking), since
  Hermes marks no request with its purpose.
- llama-server runs with `--no-cache-idle-slots`, or any request empties the idle slots a pinned
  request expects; Hermes pins only while the live server has it (`llmServerKeepsIdleSlots`).
- A media swap saves filled idle slots to `userData/llm-slot-cache` and the next start restores
  them (`llamaSlotCarryOver.ts`): 48k tokens restore in under 1 s instead of a ~5 min re-read.
- Slot files are keyed by the full launch line and device, so any flag change discards them;
  app start clears the folder, so it holds at most one server's slots (~4.8 GB at 99k tokens).
- Slot files stay until the next server start, not the media run's end: a turn ending on an image
  restarts the server only with the next message.
- Since b12977 a slot file also holds the context checkpoints and MTP draft state, so a request
  that diverges inside the restored tokens rolls back to a checkpoint; 99k tokens restore in ~10 s.
- Non-debug llama-server lines go to `llama-server-YYYY-MM-DD.log` (50 MiB total) for the Bug
  Report, since slot choice and cache reuse are info lines the app log drops.

## Pi agent requests

Local agent turns run on Pi (`electron/agent/`). The model is registered by `piModelRuntime.ts`
(`reasoning: false`, `input` from vision support); the session is built in
`piSessionLifecycle.ts`, which installs per-request `before_provider_request` extensions.

- Sampling is merged by the extension in `piSampling.ts`, not taken from `Model.samplingParams` —
  Pi's agent path ignores that field; the model carries it only for pi-ai's own builders.
- The sampling bag is read through a callback — a change between two steps of one turn (thinking
  switched off by the planning phase) reaches the very next request.
- Compaction and branch-summary requests get `enable_thinking: false` — the summary needs no
  reasoning and Pi holds the turn open until it finishes.
- `copySamplingParams` (`piModelRuntime.ts`) copies the bag per session and adds
  `timings_per_token` on llama.cpp — the planning phase mutates it, and the turn config is the
  session-reuse key; timings feed the metrics footer and `piCallTiming.ts`.
- Hermes turns get the same footer metrics: its LLM proxy times each completion (streamed or JSON)
  with `callTiming.ts`'s `callTimer`, and the runner's compute window starts when the run is
  submitted, so gateway start-up is left out, as Pi's footer leaves out session setup.
- Hermes targets go through `copySamplingParams` with their backend, so llama.cpp gets
  `timings_per_token` there too.
- A finished turn's target keeps serving the dashboard without its `onUsage`/`onCallTimings`
  callbacks, so later dashboard chats don't report into that turn. A dashboard chat sent while a
  turn runs still does: the proxy can't tell it from the turn's own calls, and it's rare enough to
  accept.
- Hermes call speeds stay out of Laminar: Hermes has no spans, and `recordAgentCallStats` would
  stamp them on the next Pi span.
- OVMS `num_assistant_tokens` is dropped while MTP is not armed (`llmServerMtpArmed`) — a server
  launched without the draft graph fails requests that ask for drafted tokens.
- Test sampling against request bodies recorded by a fake server
  (`electron/test/agent/agentSampling.test.ts`) — only the wire proves Pi forwarded anything.
- Under Shared Use without tool calling, `agentMode:startTurn` runs a chat preset with
  `withholdTools` and `piToolWithholding.ts` strips the tools from each of its requests, as the
  chat engine did; presets with `requiresToolCalling` and Hermes turns are refused. The flag is set
  per turn, not per session — a reused session keeps its tools for turns outside Shared Use.

### Endpoint per request

- A local model's `baseUrl` is an accessor (`withLiveEndpoint`, `piLocalEndpoint.ts`) resolved
  from `llmServerBaseUrl` (`electron/adapters/llmServerSnapshot.ts`) — pi-ai reads the URL off the
  model per request, and a media run restarts the LLM server mid-turn, possibly on another port.
- Never cache the URL in session state or the session key — a moved port is the same model and
  must not rebuild a live session; `piCallTiming.ts` asks per request too.
- `allocateLlmPort` takes the previous port back when it is free — `get-port` will not return a
  port it just handed out, so a restart would otherwise always move.

## Context window

- OVMS on NPU caps `contextSize` with `npuPromptLen()` (8192, `src/types/shared.ts`) — it compiles
  a static graph for `--max_prompt_len` and cannot pay for agent-sized windows up front.
- OpenVINO on GPU ignores `contextSize` — its KV cache is dynamic, so the gauge uses the model's
  max context.
- `effectiveContextWindow` (`textInference`) applies the same rules — the context gauge must show
  what the turn actually gets.
- On NPU, Text to Speech and transcription tools are opt-in (`isToolEnabled(..., { onNpu })`,
  `src/lib/builtinToolEnablement.ts`) — their schemas are over 40% of the default tool prompt.

### Compaction and output budget (agent)

- `piCompaction.ts` scales Pi's compaction to the window: reserve ≤ ¼ window (cap 16k), keep ≤ ⅓
  (cap 20k), keep + reserve + slack under the window — Pi's defaults assume ~36k+, and on 32k keep
  sits above the trigger so the next request still overflows `n_ctx`.
- `outputTokenBudget` caps a step at the smallest of the target (32k local, 16k cloud), half the
  window, and what is left after a compact — a `write` carries a whole file, and Pi refuses a
  truncated tool call.
- `piOutputBudget.ts` re-sizes `max_tokens` per local request with the window-scaled slack, floored
  at 512 — pi-ai subtracts a fixed 4096, so at 8k a ~4k prompt gets one token and the step ends
  empty with no error.
- The Hermes proxy sizes that cap with the chars per token measured on the conversation's last
  prompt (`usage.prompt_tokens`, `promptMeasure.ts`): the flat 4 overcounted its prompts by a third,
  so just below Hermes' compression point (75%) a thinking model got 512 tokens, spent them
  thinking, and Hermes' thinking-off retry followed. llama-server never rejects a fitting prompt
  for its `max_tokens`; it stops at the window's end.
