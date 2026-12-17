---
status: accepted
---

# Website screenshots are taken at a fixed viewport through the window's own capture

A Website Screenshot, and Web debugging's `browser` screenshot, captured the page through the
Chrome DevTools Protocol (`Page.captureScreenshot`). That path came in to fix 0-byte images from a
hidden window, and a Website Screenshot reused it to take the page at a chosen size through a
device-metrics override. It traded empty files for a wait that never ends: diagnostic logging showed
every observed hang in `Page.captureScreenshot` on a hidden window, with the page fully loaded and
no request open — with and without a custom size, in both tools. A hung capture held the tool call,
and with it the Turn and Stop, until the app was restarted.

Both screenshots now capture with the window's own `capturePage()`, and no screenshot uses CDP,
not even as a fallback. The empty-capture guard from the earlier fix stays, so an empty frame is
reported as a failure, never saved as a file. The shared Web debugging window renders without
background throttling, as the web capability's own browser window already does.

The size option went with the override. The alternative — sizing a real window to the request — was
tried and does not work: Windows clamps a window to the screen, hidden or offscreen, so a 1280×3000
request came back 1280×1071. A Website Screenshot is therefore the page's viewport at a fixed
desktop size of 1280×800, taken in a throwaway hidden window of its own that is destroyed when the
call ends. It shares no window and no page state with Web debugging. The tool's schema offers only
the page and refuses `width` and `height`, so the model tells the user the capture is
viewport-only rather than promising a size. This supersedes the size inputs named in ADR-0015 and
ADR-0020, and ADR-0015's sentence about the two tools sharing one hidden window.

## Considered Options

- **Keep CDP capture and add a time limit**: rejected because a limit turns a hang into a failure
  on exactly the pages that hung, and those pages capture fine through the window. The window's
  capture is chosen because it does not hang where CDP did; time limits and Stop still apply to
  every browser step as a backstop, so no capture path, this one included, can block a Turn.
- **CDP as a fallback when `capturePage()` comes back empty**: rejected because the fallback is the
  path that hangs, and testing on the window capture did not reproduce the empty frames.
- **Resize a real window to the requested size**: rejected because Windows clamps it to the screen,
  so the picture would be silently cropped to whatever the user's display allows.
- **Offscreen rendering**: tried and rejected; it is clamped the same way and adds a rendering mode
  nothing else in the app uses.

## Consequences

A capture's size is what the tool says it is, on every machine, apart from display scaling: a
high-DPI screen may return a larger bitmap than 1280×800. A model that asks for a size gets a
refusal naming the argument. A tall or full-page capture is not available; one would need scrolling
and stitching viewport captures, not a resized window or a device-metrics override. Everything else
about a capture is unchanged: http(s)-only refusal, HTTP and failed-load reports, preview URL
resolution, the Artifact card, and the games library's `generated/` placement.
