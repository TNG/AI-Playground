---
status: accepted
---

# Hermes' UI is the gateway's Webapp in an AI Playground window

"Open Hermes" used to start Hermes' standalone web dashboard (`hermes dashboard`) next to the
gateway. Since Hermes v1.0.6 every dashboard page carries a deprecation banner that tells the user
to run `hermes gateway migrate`, a command AI Playground's Hermes home must never see, and Hermes
calls the dashboard "being removed". The dashboard was also a second Hermes process with its own
start-up wait, its own frontend build at install time (an inline script against Hermes'
internals, plus the `ui-tui` chat terminal) and its own way of leaving processes behind that lock
Hermes' venv on Windows.

Hermes' UI is now the Webapp the gateway serves itself: AI Playground's `config.yaml` turns it on
at a loopback port AI Playground picks, install and update run `hermes webapp --build-only`, and
"Open Hermes" loads it in a reusable AI Playground window with its own session partition. The
window signs in with a one-use launch link (`/api/webapp/window-ticket`), then loads the Harness
Session's route (`/#/<id>`) itself, because the launch link always lands on the Webapp's start
page and cannot open a specific Harness Session. The dashboard process, its build, its port range
and the chat-terminal build are gone.

## Considered Options

- **Keep the dashboard**: rejected; the banner points users at a command they must not run, and
  the Hermes bump that drops the dashboard would break "Open Hermes".
- **Open the Webapp in the OS browser**: rejected; the launch link only signs a tab in and lands
  on the start page, so opening the Session the user asked for needs a second navigation in the
  same tab after sign-in, which only a window AI Playground controls can do. It also keeps the
  session token and window tickets out of another application.
- **Run `hermes webapp` as its own process**: rejected; that is the dashboard's second-process
  problem again, while the gateway AI Playground already runs can serve it.

## Consequences

Hermes-side chats run inside the gateway, so "gateway busy" already covers them before a restart,
and orphan cleanup only has the gateway's venv to sweep. The Webapp is served only on loopback
with an empty `public_url`, since either would turn on Hermes' sign-in gate and refuse window
tickets. Bug Reports collect the gateway's log instead of the dashboard's and the chat terminal's.
Internal names that say "dashboard" (IPC channel, kernel event, store, window partition, the Turn
Summary origin) stay.
