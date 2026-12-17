---
status: accepted
---

# Enable Requests switch tools on within the Turn, and Media generation asks when it runs

The assistant should know what a Session has switched off — Capabilities, Tools and Media
Presets — and, when the user asks for something one of them could do, ask an Enable Request
instead of improvising or giving up. A yes is written to that Session's own Session Settings
and takes effect **inside the same Turn**: switched-off Capabilities and Tools are built with
the session like every other one, but hidden, exactly as capabilities held back for a small
context window already are, and the existing `capabilities` tool lists them and — after asking
the user — makes them visible with `setActiveTools`. Inside Media generation the question is
asked by code, not by a model: the Media Specialist (or the direct image tools, when delegation
is off) sees switched-off Tools and Media Presets marked "only when the request names it", and
the run asks the Enable Request when it reaches one, the way a missing model's download is
asked for. Main decides from one list per Session — active, held back, switched off,
unavailable — which drives both the short line per item in the instructions and the options of
the `capabilities` tool; the renderer only supplies the switches it owns.

## Considered Options

- **Re-run the request as a new Turn after a yes** (the first implementation): rejected. It
  rested on the belief that a Pi session's tool set is fixed once built, which `setActiveTools`
  disproves, and it needed a hidden carrier prompt, retry bookkeeping per Session, special
  settling for Agent Runs and Channel Answers, and a forced session rebuild — each a source of
  edge cases.
- **Stand-in "ghost" tools under a switched-off tool's real name**: rejected. Every one costs a
  full tool definition in every Turn (at least five in a default Assistant Session), including
  on the NPU, where Tools are left off precisely to save that space.
- **The parent model relays "preset is off" from the Media Specialist**: rejected for a check in
  the run's own code. A two-model relay needed ever more prompt rules and still substituted
  another Media Preset; the code knows deterministically which preset it is about to run.
- **The renderer computes availability from its own copy of the capability catalog**: rejected
  for main's resolver, which builds the tools and so cannot disagree with them.

## Consequences

The session is keyed on what is registered, not what is on, so a yes does not force a rebuild
and full reprocessing of the conversation on the next Turn. A yes changes only that Session: an
Agent Run's Session is used once, so the next run of that Agent starts from its Settings
Template and asks again; the user makes it stick by editing the Agent. Up to three Enable
Requests can follow each other (Capability, then Tool, then Media Preset) when all three are
off; each covers exactly what it names. A no holds for the rest of the Turn. Unattended Turns
ask on the desktop and in the Channel, first answer wins, and no answer counts as no; there is
no pre-grant. Files and shell is never requested — it is switched on deliberately in Session
Settings. MCP servers are left out until registering tools in a running session is verified,
since building one hidden would mean connecting to every configured server. The Media
Specialist's catalog becomes per Session so it can be refreshed mid-Turn.
