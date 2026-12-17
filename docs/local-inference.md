# Local inference

> Keep current: when you change behavior described here, update this file in the same commit.

How a local chat or agent turn reaches llama.cpp or OVMS: what the model catalog may declare, how
sampling and thinking reach the request body, which `llama-server` flags a model asks for, and the
request plumbing Pi needs so local agent turns behave like chat turns. VRAM fitting is covered in
[vram-fit.md](vram-fit.md); planning-phase thinking in [game-agent.md](game-agent.md).

## Chat turn flow

Chat presets that are not agent presets (aiDAPTIV and the like) take this path; Assistant runs on
Pi (see [Pi agent requests](#pi-agent-requests)).

1. The renderer asks download consent (`checkModelAvailability` / `requestDownload`).
2. `store/openAiCompatibleChat.ts` resolves the turn — model config (`buildChatModelConfig` in
   `src/lib/chatModel.ts`: `samplingRequestBody`, template kwargs, `readiness`), optional RAG
   request, tool specs — and sends `chat:submitTurn`.
3. `electron/chat/turnEngine.ts` writes the user message to the conversation file first.
4. The turn is admitted as a text request on the orchestrator, then `ensureChatBackendReady` loads
   the local model when `readiness` is set.
5. RAG retrieval runs after admission, when the turn carries `rag`.
6. `streamText()` calls `/v1/chat/completions` through `electron/chat/chatModelMain.ts`, whose
   `transformRequestBody` merges sampling, `timings_per_token` and `chat_template_kwargs`.
7. Chunks cross the kernel bus as `chat-chunk` events; the assembled reply is saved at turn end.

- The user message is persisted before the GPU wait — a crash mid-turn must not lose the prompt.
- `resolveApiBase` re-reads the live server URL per request — the server can move ports mid-turn.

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
- Qwen3.6's template drops every earlier turn's thinking unless `preserve_thinking` is true, so
  each new user message re-read the conversation from the first answer (26k tokens, ~4 min for
  "say hi" on Arc). Its entries set `--chat-template-kwargs '{"preserve_thinking":true}'` (Qwen
  trained 3.6 on kept thinking and recommends it for agents); the server flag covers Pi, Hermes
  and chat at once. Qwen3.5 and gpt-oss drop it with no switch, and their models aren't trained to
  keep it, so we leave them.

### Prompt-prefix stability

- Never rewrite history mid-prompt (dropping reasoning, re-summarizing, renumbering tool ids) — it
  moves the KV-cache divergence point to the front; at ~130 tok/s prefill (27B on Arc B390) a
  smaller rewritten prompt took longer than the full one that reused its cache.
- Hermes re-sorts tool-call argument keys before resending history, so the template renders
  `write_file`'s `content` before the `path` the model wrote first and llama-server re-reads the
  whole generated file. The Hermes proxy remembers each call's arguments by id from the reply and
  swaps them back when the resent string parses to the same JSON (`toolCallArguments.ts`); a
  changed string, such as a Hermes repair, passes as sent.
- The Hermes proxy pins every llama.cpp request except session titles to slot 0 (`id_slot`).
  Hermes interrupts its background review when the user writes and sends the next request at
  once, while llama-server is still cancelling the review; an unpinned request skips that busy
  slot and re-read the whole conversation in an empty one (5–8 min at 45–56k tokens). A pinned
  request waits in llama-server's queue for the slot instead. Pi and chat requests stay unpinned;
  one landing in slot 0 moves the conversation to the prompt cache, restored on Hermes' next
  request. The `[Hermes proxy]` lines show `slot=0` and `queued≈`, the time spent waiting.
- llama-server runs with `--no-cache-idle-slots` — by default, with unified KV, any new request
  (a session title) empties every idle slot into the RAM prompt cache, and a request pinned to an
  emptied slot never reloads it, so the next Hermes turn re-read the whole conversation.
- The chat template writes array and object tool arguments back as compact JSON, so a reply that
  spread one over lines is re-read from that point; it costs a reply's tokens, not the history.
- Every non-debug llama-server line also goes to `llama-server-YYYY-MM-DD.log` beside the app log
  (UTC-stamped, 50 MiB total), and the Bug Report includes the Session's span of it: slot choice
  and prompt-cache reuse are info lines, which never reach the app log file. The server's command
  line opens each start, and the Hermes proxy adds a `[Hermes proxy]` line per completion: what
  it shares with the closest earlier request, whether its echoed assistant message matches that
  reply, and `cache_n`.
- `AIPG_LLM_DIAGNOSTICS=1` (one investigation run): llama-server at `-lv 4` with debug lines after
  the load (same-shaped runs collapsed), and one JSON per Hermes completion in `llm-requests/`
  with its new messages, the assembled reply and where `/apply-template`'s rendered prompt first
  differs from the closest earlier one. `AIPG_HERMES_BACKGROUND_REVIEW=off` turns Hermes'
  post-turn background review off, to A/B its effect on the cache.
- In that mode the proxy also reads the slot's raw generation from `/slots` before passing on a
  reply's last chunk, and logs a `text vs #N` line: whether the next prompt repeats it character
  for character, else where it leaves it. The request file then carries the resent region's
  tokens, to look up the LCP position llama-server logs. llama-server runs with
  `LLAMA_SERVER_SLOTS_DEBUG=1` (else `/slots` has no text) and `LLAMA_SERVER_SLOTS_N_DIFF=32`,
  so it also logs the 32 tokens on each side of a cache mismatch itself. Not `logprobs`: llama-server refuses them
  with tools + stream, and its streamed chunks drop the probabilities of buffered tool-call
  tokens. Long `write_file` outputs diverged mid-file under both Pi and Hermes even with
  byte-identical arguments, and llama-server checkpoints only during prefill, so the step after
  one re-reads from the start of that tool call.
- In that mode llama-server also gets `--slot-save-path` (`userData/llm-slot-cache`): slot 0 is
  saved before every stop and restored, then deleted, after the next start
  (`llamaSlotCarryOver.ts`), logged as `[Slot carry-over]` lines. An experiment on media swaps:
  the file has no context checkpoints and no MTP draft state, so the next request may still
  re-read everything.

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
