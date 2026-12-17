# Getting Started exercises (`@guide`)

The three exercises of `AIPG-Agent-Box-GettingStarted.pdf`, driven the way the guide tells a user
to. Background and conventions: `docs/e2e-testing.md`.

Commands are PowerShell 7, run from `WebUI\`. Close every Electron first
(`Get-Process electron -ErrorAction SilentlyContinue` lists none).

> **bash:** put the variable in front of the command instead of setting it first, e.g.
> `E2E_HYBRID_MODEL=<model id> npm run e2e:guide:loop -- --runs 1`.

## Run once, on local models

```powershell
npm run e2e:guide
```

The guide's own models and presets, or small ones on a GPU under 16 GB (`guideProfile.ts`).
Exercise 2 skips itself below 16 GB.

## Run many times, LLM on Hybrid Cloud

A cloud LLM makes a run take minutes instead of hours; image, edit and speech still run locally.

### 1. One-time setup

```powershell
$env:E2E_HYBRID_MODEL = "<model id>"   # lasts for this window
npm run e2e:hybrid:setup
```

The app opens on the e2e userData at Hybrid Cloud Setup. Add the provider (base URL + API key),
check its model list, click **Done**. The script prints each provider with "key stored" and its
models, and fails if no provider has a key or none serves `E2E_HYBRID_MODEL`.

- The key is typed by you into the app, which runs untraced: it never reaches a Playwright
  action, trace, log or env var. safeStorage keeps it encrypted in `$env:APPDATA\ai-playground-e2e`.
- A backup (encrypted key files, `Local State`, provider config) goes to
  `$env:APPDATA\ai-playground-e2e-hybrid-backup`. Deleting the e2e userData is fine for the loop,
  which restores the provider before its next run; before a plain `npm run e2e:guide`, rerun the
  setup.
- Rerun the setup to change the provider or key.

### 2. Loop

```powershell
npm run e2e:guide:loop -- --runs 50 --prune-passed   # with $env:E2E_HYBRID_MODEL set as above
```

| Option                 | Meaning                                                              |
| ---------------------- | -------------------------------------------------------------------- |
| `--runs N`             | how many runs (default 1)                                            |
| `--prune-passed`       | delete traces and videos of passing runs; keep results + screenshots |
| `--batch <name>`       | add to an existing batch folder instead of a new timestamped one     |
| `-- <playwright args>` | replaces the default `--grep @guide`, e.g. `-- --grep "Exercise 1"`  |

| Environment           | Meaning                                                                      |
| --------------------- | ---------------------------------------------------------------------------- |
| `E2E_HYBRID_MODEL`    | model id on the provider; unset (`Remove-Item Env:E2E_HYBRID_MODEL`) = local |
| `E2E_HYBRID_PROVIDER` | provider name, only when more than one is set up                             |

Ctrl+C stops after the current run; that run is still sorted.

## Where results land

```
e2e-runs\<batch>\
  in-progress\run-007\          the run under way
  passed\run-001\               test-results\ (traces, screenshots), results.json, console.log
  failed\run-004\
  failures\run-004--<test>\     error.md + screenshots of the last 3 steps
  summary.csv                   one row per test per run: status, duration, failing step, cause, error
```

- A run writes straight into its own folder and moves only once Playwright exits, so a crash,
  kill or rerun never overwrites or loses one. Run numbers continue from the highest existing.
- A run left in `in-progress\` is sorted on the next start (as `incomplete` if it has no results).
- A failure on the Hybrid Cloud provider's error (model not available, invalid token, timeout) has
  `provider` as its cause, in `summary.csv` and its `error.md`: it says nothing about the app.

## Investigating a failure

Every e2e run, looped or not, writes a digest: `test-results\failures\` (`summary.md`, and per
failed test `error.md` with its last screenshots) and `test-results\failures.zip`, the file to
copy off another machine. In the loop each run keeps its own, under its run folder, and the
failed tests' folders are also copied to the batch's `failures\`.

Start with `failures\run-NNN--<test>\error.md`: the error, the failing guide step, annotations
(profile, context size, …), the output tail and the trace path; a failed Exercise 1 review also
copies the Workspace into the test's results. The screenshots beside it show the
app's windows at the end of the last steps. Open the trace only if that is not enough:

```powershell
npx playwright show-trace e2e-runs\<batch>\failed\run-NNN\test-results\<test>\electron-trace.zip
```

To hand a failure to an agent, point it at the `failures\` folder rather than the run folder.
