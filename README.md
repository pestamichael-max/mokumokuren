# Mokumokuren (GH-MOKUMOKUREN-001)

*Mokumokuren* (目目連) is the yōkai of a hundred eyes that appear in the
torn paper panes of a shōji screen: eyes in a sheet of paper.  This
extension lays exactly such a sheet over a shop's listing and fills it
with every product the listing contains, across all of its pages, as
one unbroken gallery.

Version 0.1.0.

> **Alpha.** Tested in Chromium against an invented shop.  The LibreWolf build has
> not been tested.  It needs access to all websites, because any shop may be read.

## What it does

1. Browse a shop normally.  On a category page (notebooks, say),
   right-click the page and choose **Unfurl this listing as a gallery**,
   which sits among the browser's own entries ("Save link as", "Open in
   new window").  Right-clicking a *link* to a category offers **Unfurl
   the linked listing as a gallery**, which gathers that listing without
   your leaving the page you are on.
2. A sheet appears over the page.  What the page already shows appears
   at once; further pages arrive as they are read; then each product's
   options (colour, size, pattern) fill in, sold-out options struck
   through.  Every card opens its product in a new tab.
3. **Crumple** (the button, Escape, or a click in the dimmed margin)
   removes the sheet.  The page beneath is exactly as you left it: same
   page, same scroll position.  It was never touched.

Nothing of the extension exists in any page until you summon it, and
nothing remains after you crumple it.

## Installing

Run `make` to assemble both builds (`make dist` additionally packages
them in `dist/`).

**Brave**: open `brave://extensions`, enable *Developer mode*, choose
*Load unpacked*, and select `build/brave`.

**LibreWolf**: either load it temporarily via `about:debugging` → *This
LibreWolf* → *Load Temporary Add-on* → `build/librewolf/manifest.json`
(it is unloaded at restart), or install it permanently: set
`xpinstall.signatures.required` to `false` in `about:config`, then open
`dist/mokumokuren-0.1.0-librewolf.xpi`.  Then, in `about:addons` →
Mokumokuren → *Permissions*, grant **Access your data for all
websites**.  Gecko treats Manifest V3 host permissions as opt-in, and
without that grant the extension cannot read shop pages.

## How it works

| Component | File | Runs in |
|---|---|---|
| Namespace shim | `src/shared/ext.js` | everywhere |
| Product discernment | `src/shared/extract.js` | sheet, frames, harvester |
| Menu, arming, lifetimes | `src/background/controller.js` | Brave: service worker (`sw.js`); LibreWolf: background page |
| Hidden-frame orchestration | `src/background/harvester.js` | Brave: offscreen document; LibreWolf: background page |
| The sheet | `src/content/sheet.js` | the shop tab, on summons only |
| Frame reader | `src/content/frame-reader.js` | the hidden frames, on summons only |

Products are read in three layers, from most to least trustworthy:
JSON-LD structured data (schema.org `Product` / `ProductGroup`), which
merchants publish for search engines; then microdata; then the visual
grid itself.  Shopify stores are recognised and read from their
catalogue feed, which gives every variant without loading a single
frame.

Further pages are loaded, one at a time with a 1.2-second pause
between loads, in invisible frames that belong to the extension and
not to your tab.  The shop's scripts run in them, so grids that are
built by script appear; "load more" controls are pressed there,
never on your page.  Shops that forbid being framed are permitted
only for the extension's own frames, through a session rule that
removes the forbidding headers on requests that belong to no tab.
Your ordinary browsing keeps every protection those headers give.

`DESIGN.md` gives the full specification and the decisions behind it.

## Testing

`make check` runs the unit tests (Node only) and an end-to-end test
that loads the Brave build into a real Chromium, serves a counterfeit
shop, and verifies pagination, "load more" expansion, option reading,
resistance to frame-busting, and the untouched state of the page
before and after crumpling.  It requires Playwright.

## Known limitations (0.1.0)

* **The LibreWolf build is untested here.**  The test environment
  has Chromium only.  Points to verify first are listed in `DESIGN.md`
  §7.
* **Infinite scroll without page addresses.**  Chromium's offscreen
  documents perform no layout, so a grid that grows only when a
  sentinel scrolls into view (with no "load more" button and no page
  links) yields only its first batch in Brave.  Most such shops also
  publish page links for search engines, which are followed.
* **Prices are those an anonymous visitor sees.**  Member pricing and
  regional stock are deliberately out of scope.
* A Shopify collection's feed ignores any filters or sort order applied
  in the address.

## Licence

Licensed under Apache-2.0; see [LICENSE](LICENSE) and [NOTICE](NOTICE).
