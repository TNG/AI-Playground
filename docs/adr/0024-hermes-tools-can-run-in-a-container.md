---
status: accepted
amends: the "not a boundary" paragraph of ADR-0018, while Settings → Developer turns the sandbox on
---

# Hermes' tools can run in a container that sees every Hermes Session's Workspace

Developers may only run agents sandboxed, and Hermes Agent's file, terminal and code tools run on
the host with the user's full rights. Hermes ships a Docker terminal backend of its own, so a
Developer setting, "Run Hermes tools in a container" (off by default, stored in `preferences.json`),
writes `terminal.backend: docker` into the `config.yaml` AIPG generates. Its file tools then run
through the same container. Colima provides the `docker` CLI on macOS; Docker and Podman work
anywhere. The Hermes processes themselves (gateway and dashboard) stay on the host.

The container mounts the Workspace of every Session whose Harness is Hermes, each at
`/sessions/<sessionId>`, and that Session's attachments read-only at `/attachments/<sessionId>`.
A turn works in its own Session's path. A turn folder that is no Session's Workspace (a game folder,
an Agent's override) is added at `/runs/<harnessSessionId>`. Network access stays on.

With the setting on, a Hermes turn or dashboard start is refused when no container runtime answers.
It never falls back to the host.

## Why every Hermes Session, and why a fixed path per Session

Hermes stores each session's working directory and writes it into the transcript, and the Hermes
dashboard can resume any session in one long-running process. With a single `/workspace` shared by
every Session, a session resumed in the dashboard would land in whichever Workspace the container
happened to mount. A path per Session, mounted for all of them, keeps every transcript's paths
pointing at that Session's own folder, in AIPG's gateway and in the dashboard alike.

The cost is accepted: any Hermes turn can read and change every Hermes Session's Workspace, though
nothing else on the disk. Pi Sessions stay out, since Hermes never works in them and including them
would restart the gateway whenever one was created.

## Restarts

Docker cannot add a mount to a running container, and Hermes reads its terminal settings only at
startup. So the gateway restarts when the mount set changes (a Hermes Session created, its
Workspace replaced, or deleted) and, as before ADR-0024, when the turn's Workspace changes. A running
dashboard restarts when the mount set changes. Containers carry a label derived from AIPG's Hermes
home, and AIPG removes them once neither Hermes process is running.

## Considered Options

- **Mount only the turn's Workspace at `/workspace`**: rejected; every Session's stored working
  directory would be the same path, so the dashboard would show one Session another's files.
- **Contain the whole Hermes process**: rejected for now; it needs an image build and port plumbing
  back to AIPG's LLM proxy and MCP server, for little gain over containing what the agent executes.
- **Turn off Hermes' own file tools and serve Pi's sandboxed ones over MCP**: rejected; it would no
  longer test Hermes' own tools.
- **No network in the container**: rejected as the default; package installs and fetches are part
  of normal agent work. Hermes' egress proxy remains a possible follow-up.

## Consequences

The Workspace hints switch from the "not a boundary" warning to a note naming what the container
sees. Paths Hermes passes to AIPG's MCP tools are container paths; the tool host resolves them
through `workspaceMount` and `attachmentsMount`. A Workspace outside what the runtime can share
(Colima shares only `$HOME` by default) mounts as an empty folder.
