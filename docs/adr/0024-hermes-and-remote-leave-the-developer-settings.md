---
status: accepted
---

# Hermes and Remote inference leave the developer settings

Both features shipped as developer previews, hidden behind developer mode: the Hermes harness
choice required `developerMode()` in the Attributes tab and main refused any Hermes turn outside
`isDeveloperMode()` (its shell is unsandboxed, and a Session pinned to Hermes was not to carry
that to a non-developer install), while the Remote inference section was dropped outside the
device's own developer mode and main clamped a saved `remoteKernelMode` to `'off'`. The gates
are removed so a wider audience can test the features — hiding them made that audience too small
to reach — and both remain previews rather than finished goods: the Hermes radio still says
"Hermes Agent (preview)" and carries its unsandboxed-workspace warnings, and the Remote inference
section says to expect rough edges. What is *not* lifted: the product-mode rules keep Hermes out
of the reduced Essentials and Studio modes, Hermes stays opt-in in the Setup Wizard, and demo
mode still blocks the Remote section.

## Considered Options

- **Keep a non-developer guard on Hermes' shell** (a one-time confirmation): rejected; the
  Attributes tab already warns that the Hermes Workspace is unsandboxed, and a second gate would
  have reintroduced exactly the asymmetry the removal is about — a Session behaving differently
  depending on which machine it lands on.
- **Drop the "(preview)" label now that the features are visible to everyone**: rejected; the
  wider audience is there to *test*, and the label is the honest signal that the harness and the
  remote kernel are not finished.
- **Lift the product-mode restriction too**: rejected; reduced modes promise a smaller feature
  set, which is a product decision independent of developer gating.

## Consequences

A packaged build now serves host mode and runs thin clients when `settings.json` says so, so a
leftover `remoteKernelMode` on an end user's machine takes effect instead of being ignored. The
`developerMode` field is gone from `remoteKernel:getStatus` and the renderer's
`localDeveloperMode()` seam with it; `developerMode()` keeps gating what is still genuinely
developer-only (Pi's unsandboxed shell, the debug controls, the dev-only test model and dummy
workflows).
