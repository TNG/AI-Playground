---
status: accepted
---

# An Agent file carries a definition, not machine state

Sharing an Agent between installs exports one JSON file: an envelope (`kind: 'aipg-agent'`,
`schemaVersion`) around the definition Duplicate keeps, plus `startableFromChannel`. Everything
else is stripped on purpose — runs, Schedules, outcomes and Session links are this machine's
state, and the Settings Template's machine-local fields (device ids, Mounted Folder overrides,
cloud providers) name hardware, folders and accounts that are not ours to point at.

## Considered Options

- **Export the record as-is**: rejected because `folderOverrides` carry absolute `hostPath`s — a
  crafted Agent file could mount any folder on the reader's machine read-write, so importing would
  need a trust model the app has nowhere to put.
- **Export the folders and re-confirm them on import**: rejected as a weaker version of the same
  hole; a path that happens to exist on the reader's machine still mounts without them ever having
  picked it.
- **A bare definition without the envelope**: rejected because the file could not be told apart
  from other shared JSON (user presets are plain JSON in the same shape family), and a format
  published to other installs needs a version stamp to stay migratable.

## Consequences

Import creates a fresh Agent with fresh ids, after a confirmation that the file's Steps are
instructions that will run on this machine — and that says when the file marks the Agent
startable from Channels or set to run on the cloud, so the recipient consents knowing what
the definition will do. The format requires at least one non-blank Step —
the editor's own save rules, enforced where the file is parsed — so an import can never
persist an Agent that would run with no instructions. Its icon is an inline PNG data URI,
as the editor writes it, so a file can never point the importing renderer at a URL.
Nothing in an Agent file can name a
path, a device or an account, so importing needs no consent verb beyond that confirmation. The
portable settings are an allowlist of v1's fields, not the Session schema minus known
machine-local ones: a new Session-settings field joins the file format only by being added to
that list. Adding
a field to the format means bumping `AGENT_SHARE_SCHEMA_VERSION` and teaching import both
versions. A thin-client import reaches the workstation's Channel decisions at once: the
Channel seam re-reads the saved Agents before listing or starting one, rather than trusting
one window's copy — and keeps that window's own run state over the file, since a marking
whose write is still in flight would otherwise be dropped by the re-read.
