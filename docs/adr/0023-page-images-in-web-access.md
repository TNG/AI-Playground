---
status: accepted
---

# Page Images are listed in the Readable Page and saved by Web access

Users ask for "a screenshot" of a movie, a car or a product when they mean its picture, and the
assistant could only answer with a Website Screenshot because the Readable Page told it nothing
about the images on a page. Attempts to make screenshots target an element or a viewport brought
bugs and were removed (ADR 0020, ADR 0022). Instead, the Readable Page lists the page's main images (the site's own
preview image first, then images shown at a size meant to be looked at, at most eight, labelled in
the page's own words or by size), and Web access saves one of them by its number as a Page Image:
the site's own file, kept in the Workspace as an Artifact, returned with the page it came from.
A Website Screenshot is left as it was, for when the page's look is the point or the page offers
no usable image, and the assistant says when it fell back to one.

This partially supersedes ADR 0020, which took the images out of the Readable Page because the
model had nothing to do with the list once element capture was gone. Saving a Page Image is that
use; the capture itself stays viewport-only as ADR 0020 and ADR 0022 decided.

## Considered Options

- **A separate tool that lists a page's images**: rejected because the assistant only reaches for
  what it can see, so it would rarely think to ask, and every item of a "top 5" workflow would
  cost one more step.
- **A general download tool**: rejected because it invites fetching arbitrary files (documents,
  archives, installers) and reads as saving every image on the page.
- **Owned by Website screenshots, or a new Capability**: rejected because the image numbers refer
  to the Readable Page Web access fetched last, so either would leave a tool that does nothing
  whenever Web access is off.

## Consequences

Web access is no longer read-only: it writes Page Images into the Workspace, and switching Website
screenshots off does not stop that. Saving is not a Tool the user can switch off on its own. A
failed save is reported to the assistant, which may fall back to a Website Screenshot; Web access
never takes one itself. An image on a local or private network address is not fetched, since the
fetch carries the web browser's cookies.
The images of the last 20 pages that listed any stay saveable by naming the page, so the assistant
never reads a page again only for its picture; a click or typing that found nothing to act on
leaves the page read last as it was.
Under Hermes the model also sees Hermes' own web tools, which list no images; the tool
descriptions are what steer it. Chat presets keep their own web tools without Page Images for now.
