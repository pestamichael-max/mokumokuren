# Mokumokuren: minimum design specification

Project designation GH-MOKUMOKUREN-001 · version 0.1.0 · 2026-11-24.
It records the requirements, the decisions and the reasons for them.

## 1. Purpose

A browser extension that turns a shop's paginated category
listing into a single, continuously scrolling gallery of every product
it contains, each with a thumbnail, a name, a price and its purchasable
options.  The reader no longer needs to page through listings capped at
24 items, or to open each product to discover its colours and sizes.

## 2. Requirements

| # | Requirement | Realization |
|---|---|---|
| R1 | Offered as an entry in the right-click menu, beside "Save link as" and "Open in new window" | `contextMenus` entries for the page and link contexts |
| R2 | Gathers every page of the listing, not only the first 24 items | Pagination walk in hidden frames (§4.3) |
| R3 | Confined to the listing in question: asking for notebooks must not bring in paintbrushes | Follows only that listing's own "next" chain, never the site at large (§4.4) |
| R4 | Products sold in several forms are grouped, e.g. red, grey and polka-dot socks under one entry | Variant grouping from structured data and product forms (§4.2) |
| R5 | It behaves like a sheet of paper laid on a book: the reader works on the sheet, and when it is discarded the book is just as it was | Shadow-DOM overlay; the tab is never navigated, scrolled or clicked (§4.1) |
| R6 | Crumpling the sheet returns the reader to page one, at the same place (the most important requirement) | Verified by the end-to-end test: same address, same scroll offset |
| R7 | The sheet does not exist until it is asked for | Script injection, framing rule and frame reader are all created on summons and withdrawn on dismissal |
| R8 | Thoroughness is preferred to speed.  A few seconds more to find products hidden behind controls is worth it | Hidden frames run the shop's scripts; "load more" is pressed; page one is always re-read in a frame |
| R9 | Works in LibreWolf and Brave | Two manifests over one source tree |
| R10 | Member or club pricing is not this tool's concern | No sign-in or price-tier handling |

## 3. Decisions

| Decision | Options | Choice |
|---|---|---|
| Presentation | overlay on the page · separate extension tab | Overlay, summoned from the context menu (R1, R5) |
| Loading further pages | plain background requests · hidden frames · hybrid | Hidden frames: slower but thorough (R8) |
| Where frames live | inside the shop's page · extension's own hidden document | Extension's own hidden document, accepting two code paths |
| Manifest version | MV3 for both · MV2 for Gecko | MV3 for both: a single API surface, and MV2 is being withdrawn from Chromium |
| Page one | read live only · also re-read in a frame | Both: the live read shows something at once; the frame re-read uncovers products behind "load more" without pressing it on the reader's page (R5, R8) |
| Option enrichment | on demand per card · eagerly after the listing | Eager, in keeping with R8; Stop is available. |
| Shopify | frames only · catalogue feed when available | Feed first: it is complete, needs no frames, and falls back to frames on failure |
| Pacing | — | One frame at a time per sheet, 1.2 s between loads; ceilings of 300 listing pages and 1,500 product pages |

## 4. Architecture

### 4.1 The sheet

A single custom element (`<mmkr-sheet>`) is appended to `<html>` and
given a *closed* shadow root.  `all: initial` on the host severs CSS
inheritance, so the shop's styles cannot reach the sheet and the
sheet's cannot reach the shop.  The sheet intercepts keystrokes while
focused, so the shop's keyboard shortcuts do not fire beneath it.
Cards use `content-visibility: auto`, so a gallery of thousands
remains responsive.  Dismissal removes the element and restores focus;
nothing else on the page was altered.

### 4.2 Discernment (`extract.js`)

Three strata of evidence are consulted:

1. JSON-LD: `ProductGroup` with `hasVariant` and `variesBy`; sibling
   `Product` nodes bearing `isVariantOf`; a lone `Product` whose
   `offers` are named alternatives; `ItemList`.
2. Microdata.
3. The visual grid: elements whose text contains a price are widened
   to the smallest ancestor that also holds an image and a link; these
   cards are grouped by structural signature, and the largest group is
   taken as the grid.  Carousels of a different shape are thereby
   excluded.

The stratum that yields the most products is primary.  The others may
only fill gaps (a missing image, say), matched by canonical address,
and are never added wholesale, which keeps out cross-sell blocks.

On product pages, options come from structured data, or failing that
from the purchase form: `<select>` menus with their placeholder
prompts dropped, radio fieldsets, and ARIA radio groups.

### 4.3 Harvest

* **Brave**: a service worker cannot host frames, so the controller
  creates an offscreen document (reason `DOM_SCRAPING`) on summons, and
  closes it when the last sheet is crumpled.
* **LibreWolf**: Gecko's MV3 background is an event page with a DOM,
  so the harvester runs there directly.

Each frame is sandboxed with `allow-scripts allow-same-origin`.  Pop-ups,
top-level navigation, forms, downloads and modal dialogs are withheld,
and media is muted.  A frame identifies itself through a fragment
marker (`#mmkr=<job>.<kind>`), which the reader script reads at
document start and then strips.  A frame that does not announce itself
within 30 s is abandoned; one that does is allowed up to 6 minutes.

The framing rule is a session-scoped declarativeNetRequest rule that
removes `X-Frame-Options` and `Content-Security-Policy` from sub-frame
responses on the armed host, for requests that belong to no tab
(`tabIds: [-1]`).  It therefore applies only to the extension's own
frames.

### 4.4 Termination of the listing walk

The walk ends at the first of:

* no next-page address;
* a next address that has already been visited;
* a redirect to an address that has already been visited (shops often
  send an overrun page back to page one);
* a page after the first that adds no new product;
* the page ceiling.

Next-page addresses are sought in this order: `rel="next"`; "next"-like
controls inside pagination containers; any same-origin link that is
the current address with its page ordinal advanced by exactly one.
Cross-origin addresses are refused.

## 5. Message protocol

The sheet and the harvester communicate over the Port `mmkr-sheet`:
`start`, `stop` and `ping` travel to the harvester; `products`,
`product-update`, `status`, `failure` and `done` travel back.  Frames
send the runtime messages `mmkr-frame-alive` and `mmkr-frame-result`.
The sheet sends `mmkr-sheet-closed` to the controller.  These are
specified in full in the header of `harvester.js`.

## 6. Verification performed

`make check` passes in Chromium 153 (Playwright, headless): 11 unit
tests and 18 end-to-end checks.  The end-to-end shop includes listings
that forbid framing, script-built grids, "load more" controls, a
frame-busting script, lazy thumbnails, a cross-sell aside, JSON-LD
variant groups, and form-only options.

One defect was found and corrected during testing: offscreen documents
in Chromium perform no layout, so visibility tests based on layout
boxes failed, and "load more" buttons were judged invisible.
Visibility is now judged from computed style.

## 7. Open items

1. **LibreWolf verification** (not possible in the build environment).
   To check:
   (a) that the registered content script is injected into frames
   hosted by the background page;
   (b) that Gecko honours `tabIds: [-1]` in session rules;
   (c) that a sheet's 20-second ping keeps the event page from idling
   out during a long harvest;
   (d) whether frames in the background page receive layout (if they
   do, infinite-scroll grids will work there, unlike in Brave).
2. Infinite-scroll grids without page addresses, in Brave (see README).
3. Eager option enrichment is a default, not a requirement.  On-demand
   reading may prove better.
4. Candidates for later versions: filtering and sorting within the
   sheet; WooCommerce's Store API as a second platform feed.
