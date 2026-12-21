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
- Hermes' own `reasoning_effort` (its default `medium`, or a level picked in its Webapp) is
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

- Pi appends a `<model>` section naming the registered model to every system prompt, even with
  `systemPromptOverride`, and it cannot be turned off.
- Sampling is merged by the extension in `piSampling.ts`, not taken from `Model.samplingParams` —
  Pi's agent path ignores that field; the model carries it only for pi-ai's own builders.
- The sampling bag is read through a callback — a change between two steps of one turn (thinking
  switched off by the planning phase) reaches the very next request.
- Compaction and branch-summary requests get `enable_thinking: false` — the summary needs no
  reasoning and Pi holds the turn open until it finishes. Pi's compaction calls the stream without
  the `before_provider_request` hook, so the model's own `samplingParams` is that thinking-off copy
  (`summarySampling`); agent requests get the live bag from the hook over it.
- `copySamplingParams` (`piModelRuntime.ts`) copies the bag per session and adds
  `timings_per_token` on llama.cpp — the planning phase mutates it, and the turn config is the
  session-reuse key; timings feed the metrics footer and `piCallTiming.ts`.
- Hermes turns get the same footer metrics: its LLM proxy times each completion (streamed or JSON)
  with `callTiming.ts`'s `callTimer`, and the runner's compute window starts when the run is
  submitted, so gateway start-up is left out, as Pi's footer leaves out session setup.
- Hermes targets go through `copySamplingParams` with their backend, so llama.cpp gets
  `timings_per_token` there too.
- A finished turn's target keeps serving the Webapp without its `onUsage`/`onCallTimings`
  callbacks, so later Webapp chats don't report into that turn. A Webapp chat sent while a
  turn runs still does: the proxy can't tell it from the turn's own calls, and it's rare enough to
  accept.
- Hermes call speeds stay out of Laminar: Hermes has no spans, and `recordAgentCallStats` would
  stamp them on the next Pi span.
- Hermes' config turns off `compression.prepare_ahead`: a summary written ahead is one more model
  call competing with the turn for the single local model.
- Hermes' config answers its "Help improve Hermes?" shared-metrics offer with No thanks
  (`offer_version` 2, Hermes' `OFFER_VERSION`): AIPG rewrites `config.yaml` every run, so a user's
  answer would not survive and the dashboard banner would ask forever. A Hermes pin that bumps
  `OFFER_VERSION` brings the banner back until the constant follows.
- Hermes' config sets `approvals.mode: manual`. Its default `smart` lets the local model approve
  `execute_code` and dangerous commands; `manual` asks the run's client, and AIPG turns deny
  (`denyApproval`), so nothing gated runs without a person.
- The deny reads the run's `execution_generation` (`GET /v1/runs/{id}`) and sends it: a run on
  Hermes' session authority refuses an answer without it, and then waits out `approvals.timeout`.
- "Open Hermes" opens the dashboard in an app window (`hermesDashboardWindow.ts`), not the OS
  browser: its pages carry no session token, and a one-use launch link
  (`/api/webapp/window-ticket`) signs the tab in but always lands on its start page, so the window
  then loads the Session's `/chat?resume=` itself. The window has its own session partition: the
  app's session rewrites every `Origin` to `*`, which fails Hermes' same-origin sign-in.
- The dashboard window hides Hermes' "Web Dashboard is deprecated" banner with CSS on its
  `data-testid`: AI Playground starts the dashboard itself, so the move to `hermes webapp` is ours
  to make, not the user's.
- Hermes' orphan signature is its whole venv directory, not a list of its own processes: agents
  start processes there too (browser daemon, `http.server`), and on Windows any survivor locks the
  venv's `python.exe` so an update or reinstall fails with EPERM. Stop (and so uninstall and
  update) sweeps it after the tracked processes go; a gateway restart for a run does not.
- Hermes' UI is the gateway's Webapp (ADR 0026); AIPG starts no `hermes dashboard` and builds
  neither its page nor its chat terminal (`ui-tui`; AIPG runs no `hermes chat`). AIPG's
  `config.yaml` has a `webapp` block on `127.0.0.1` with an empty `public_url` (either one
  otherwise turns on Hermes' sign-in gate, which refuses window tickets). Hermes allows no port 0,
  so AIPG picks one in 19200-19299 once per app run and keeps it across gateway restarts, so a
  Webapp window keeps its origin and sign-in. The session token (`HERMES_DASHBOARD_SESSION_TOKEN`)
  is in the gateway's environment.
- Install and update run `hermes webapp --build-only` (Hermes' own Node tooling, no weights); a
  failed build fails the install, since the gateway never builds the bundle. The Webapp counts as
  serving once `/api/status` stops answering 503 and `/` answers 200; 404 is a missing bundle, 503
  a stale one (`webappReadiness`).
- "Open Hermes" opens the gateway's Webapp in an app window (`hermesDashboardWindow.ts`), not the
  OS browser: a one-use launch link (`/api/webapp/window-ticket`) signs the tab in but always
  lands on the start page, so the window then loads the Harness Session's hash route
  `/#/<url-encoded id>` itself (the start page when `/api/sessions/<id>` 404s). The window has its
  own session partition: the app's session rewrites every `Origin` to `*`, which fails Hermes'
  same-origin sign-in. It is recreated only when the Webapp's origin changes.
- The hash route counts as open once the tab navigates to it (`did-navigate-in-page`), not when
  its `loadURL` settles: a same-document load may resolve, abort with ERR_ABORTED or never settle.
- "Open Hermes" (`ensureWebapp`) builds a missing or stale bundle itself ("Preparing Hermes Agent's
  window…") and waits again: installs at the current pin predate the build step, and the wizard
  offers them no update. Only a failed build is a problem (`build`).
- A Webapp still not answering after the 2-minute wait is `outdated` when the installed revision
  is not the pin (an older Hermes has no Webapp listener), else `timeout`.
- A 404 from the window-ticket endpoint means a Hermes older than the pin (app updated, Hermes
  not), so it is reported as the `outdated` problem ("update Hermes in the Setup Wizard"). The
  status is checked before the body is parsed, so an HTML error page is no JSON parse error.
- A model picked in Hermes' UI becomes the Session's model through `config.yaml`: AIPG sets
  `model.persist_switch_by_default: true` (without it the Webapp's chat picker switches only that
  chat) and watches the file while the gateway runs. A `model.default` equal to the one AIPG last
  wrote is its own write, not a pick.
- Turns typed in the Webapp are mirrored into their AIPG Session by polling the Webapp listener's
  `/api/sessions` every 3 s with the session token while the gateway serves the Webapp
  (`onWebappServing`). Every gateway start checks the Webapp in the background, so the poll
  follows a restart without "Open Hermes"; a restart or stop ends it, clears its seen stamps and
  drops "Open Hermes" back to idle. An AIPG turn moves the watermark past its own rows, so those
  are never copied back.
- Hermes' orphans are every process whose executable lives in its venv, not a list of its own
  processes: agents start processes there too (browser daemon, `http.server`), and on Windows any
  survivor locks the venv's `python.exe` so an update or reinstall fails with EPERM. It matches the
  executable (Windows `ExecutablePath`; POSIX argv[0]), not a command-line substring, so a process
  that only names the venv in its arguments survives, and a bare `python` found on the venv-first
  PATH is caught on Windows. Stop (and so uninstall and update) sweeps it after the tracked
  processes go; a gateway restart for a run does not.
- Internal names keep "dashboard" (`hermes:openDashboard`, the `hermes-dashboard` event, the
  `hermesDashboard` store, the `persist:hermes-dashboard` partition); renaming them buys the user
  nothing. The Turn Summary origin `'dashboard'` (a turn typed in the Webapp) stays because
  existing logs carry it.
- Bug Reports cut Hermes' `gateway.log` (and its rotations) to the Session's turn windows beside
  `agent.log`: the gateway serves the Webapp, and its listener, sockets and Webapp chats log there.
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
- On Linux OVMS runs on a uv-managed CPython of the version it links (`ldd` on `bin/ovms` and,
  since 2026.5, `lib/libovmspython.so`): the ubuntu24 build needs 3.12, ubuntu26 3.14. Never
  hard-code it.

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
