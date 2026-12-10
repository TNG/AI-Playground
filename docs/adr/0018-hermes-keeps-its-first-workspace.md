---
status: accepted
amends: the movable star in ADR-0013 and the Agent folder overrides in ADR-0014, for Hermes only
amended-by: ADR 0024 (Hermes' tools can run in a container that sees every Hermes Session's Workspace)
---

# Hermes works in the Workspace only, and keeps the one it started with

Hermes Agent has one working folder and no notion of Mounted Folders, and its transcript names
paths inside that folder. So under Hermes a Session's other Mounted Folders are not offered at all,
and its Workspace is chosen before the first turn and fixed after it, the same moment the Harness
itself is fixed. Settings show a single Workspace row (Choose folder… before the first turn, a lock
and a hint after), the Workspace chip only shows and opens it, and the store refuses a star move
once the first turn has gone out. Choosing a folder before then replaces the Workspace rather than
listing the old one beside it. Mounted Folders added under Pi are kept, hidden, and return when the
Session switches back before its first turn; the first Hermes turn takes them off the list
(detached, so their Artifacts still resolve), so an Agent Run on Pi in that Session inherits only
the Workspace and gets any other folder through its own override. An Agent on Hermes keeps its Workspace override,
which never locks because each Agent Run is a fresh Harness Session. Its other-folders override is
kept: under Hermes it is hidden and counted, and it returns when the Agent switches back to Pi.

Hermes is handed the Workspace afresh on every turn, so the lock is not forced by Hermes: it exists
because a moved star would leave every path in Hermes' transcript pointing into the old folder.

The Workspace is Hermes' working directory, not a boundary. Its file and terminal tools run without
Pi's sandbox and can reach anything the user's account can, so the folder surfaces say so wherever
they show Hermes a single folder.

## Considered Options

- **Let the star move as under Pi**: rejected; Pi sees every folder at a stable `/mnt/<name>`, so a
  move only changes its working directory, while Hermes would silently lose the folder it has been
  working in.
- **Teach Hermes the other Mounted Folders**: rejected as too costly for a preview harness.
- **Keep the full folder list and disable the rows**: rejected; controls that do nothing, explained
  by hint text, are what this replaces.
- **A New Session button in the lock hint**: rejected; the hint says how, the user starts it.
- **Keep the hidden folders after the first turn for Agents on Pi**: rejected; they could no longer
  be changed in the Session, and an Agent's own override already gives it the folders it needs.

## Consequences

A missing locked Workspace is replaced as ADR-0013 describes, even though Hermes' earlier paths then
point nowhere. Changing folders on Hermes after the first turn means a new Session. The lock follows
the Session's own Assistant turns, recorded on the Session with the Harness they ran on, not its
settings: a new Session started with another's settings carries them as the user's own but has run
nothing, so its Harness and Workspace are still to choose. An Agent Run or Follow-up runs in a
Harness Session of its own and locks neither.
