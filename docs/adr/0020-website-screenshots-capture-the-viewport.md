---
status: accepted
---

# A Website Screenshot captures the viewport, not an element

> **Superseded in part by ADR 0022.** The size inputs and viewport clamp named below were removed;
> a capture is the page's viewport at a fixed desktop size.
>
> **Superseded in part by ADR 0023.** The Readable Page lists the page's main images again, so Web
> access can save one as a Page Image; captures are unaffected.

A user who asks for a screenshot of a page wants a picture of that page as it opens. The
capability offered a second mode instead: capture one element by quoting its visible text. That
mode failed for reasons unrelated to the request — "Pricing" or a repeated button label appears
more than once on an ordinary page and the capture refused, a visually hidden element carrying the
same `aria-label` blocked one that was plainly on screen, and using the mode at all meant reading
the page and quoting it exactly first, spending turns and tokens before a picture. The targeting is
removed: a capture is the page's viewport at the chosen size, and the tool says it cannot scroll
below the fold or target an element, so the model warns the user rather than promising a crop.

The mode also dragged the Readable Page along with it. The page's images were listed — alt text,
source and rendered size — only so the model could name one to capture, and the model cannot see
an image, so with the mode gone the list was a catalogue it could only read out. The Readable
Page is visible text, links and fields, and the image collection is gone with the mode.

The mode was deleted, not moved into Web debugging. Web debugging is opt-in because it can run
scripts, read the console and drive a browser, and fragile site targeting did not become safe by
sitting behind that switch; relocating it would have given the opt-in tool a mode the default one
lacks while keeping the same ambiguous quoting in the product. This partially supersedes
ADR-0015, whose element-capture sentence is withdrawn: the capability is still viewport-only
capture, still the safe half of that power split, and therefore still on by default. The removal is
about an unreliable targeting mode, not about capture becoming dangerous.

## Considered Options

- **Keep element capture and improve the matching**: rejected because the ambiguity is the content.
  Repeated labels and hidden `aria-label`s are ordinary pages, and every additional disambiguation
  rule is another way to capture the wrong thing silently.
- **Move element capture into Web debugging**: rejected, per ADR-0015's own reasoning — it is the
  same fragile targeting under a tool that is harder to reach, and it adds a second screenshot mode
  beside the browser tool's own capture.
- **Turn the capability off by default**: rejected because it mistakes a quality problem for a
  power problem. ADR-0015 separated this capability from Web debugging by what it can do, and
  viewport-only capture does nothing Web debugging's capture does not already do safely.
- **Keep the Readable Page's image list without element capture**: rejected because the list existed
  to name an element to capture. With no such target it is context and token budget spent on text
  the model cannot act on.

## Consequences

Captures that already worked are unchanged: the same tool name, page and size inputs, viewport
clamp, http(s)-only refusal, Artifact card, Session history and Channel delivery, and the games
library's `generated/` placement. A user who wanted one element gets the viewport instead, and the
tool description says so. Chat's own page screenshot and Web debugging's screenshot action are
untouched, as are capability defaults, permissions, settings and translations. The capability stays
on by default and switchable per Session, no new prompt or consent appears, and nothing persisted
changes, so the mode can be restored by a revert if the decision is revisited.
