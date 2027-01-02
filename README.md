<h1 align="center">Mokumokuren</h1>

<p align="center"><strong>Unfurl a shop's whole category listing, every page of it, as one scrolling gallery</strong></p>

<p align="center">
  <a href="#licence"><img alt="Licence: Apache-2.0" src=".github/brand/badges/mokumokuren-badge-licence.svg"></a>
  <a href="ChangeLog"><img alt="Version 0.1.1" src=".github/brand/badges/mokumokuren-badge-version.svg"></a>
  <img alt="Language: JavaScript" src=".github/brand/badges/mokumokuren-badge-language.svg">
  <img alt="Status: alpha" src=".github/brand/badges/mokumokuren-badge-status.svg">
  <a href="https://github.com/pestamichael-max/mokumokuren/actions/workflows/check.yml"><img alt="Tests" src="https://github.com/pestamichael-max/mokumokuren/actions/workflows/check.yml/badge.svg"></a>
</p>

<p align="center">
  <a href="#quickstart">Quickstart</a> ·
  <a href="DESIGN.md">Design</a> ·
  <a href="ChangeLog">ChangeLog</a> ·
  <a href="https://github.com/pestamichael-max/mokumokuren/issues">Issues</a>
</p>

> [!WARNING]
> **Alpha.** Tested in Chromium against an invented shop; the LibreWolf build
> has not been tested. It needs access to all websites, because any shop may
> be read.

## What it is

*Mokumokuren* (目目連) is the yōkai of a hundred eyes that appear in the torn
paper panes of a shōji screen: eyes in a sheet of paper. This browser
extension lays exactly such a sheet over a shop's listing and fills it with
every product the listing contains, across all of its pages, as one unbroken
gallery. It spares the reader the paging through listings capped at 24 items,
and the opening of each product merely to learn its colours and sizes.

### Highlights

- **From the right-click menu.** **Unfurl this listing as a gallery** sits
  among the browser's own entries; on a link to a category it gathers that
  listing without your leaving the page you are on.
- **Every page, one listing only.** It follows that listing's own "next"
  chain and presses its "load more" controls, never wandering into the rest
  of the shop.
- **Options at a glance.** Each product's colours, sizes and patterns fill in,
  with sold-out options struck through; every card opens its product in a new
  tab.
- **The page beneath is untouched.** Crumple the sheet and you are on the same
  page, at the same scroll position, as before.
- **Absent until summoned.** Nothing of the extension exists in any page until
  you ask for it, and nothing remains afterwards.

## Quickstart

> **One-click installer:** coming. A shared Griswold & Hamilton setup wizard is
> planned; until then, build it from source as below.

Requirements: `make` and `zip`; Node.js 22 or later for the tests.

```sh
make        # assembles build/brave and build/librewolf
make dist   # also packages both builds in dist/
```

**Brave:** open `brave://extensions`, turn on *Developer mode*, choose *Load
unpacked*, and select `build/brave`.

**LibreWolf:** load it for one session via `about:debugging` → *This
LibreWolf* → *Load Temporary Add-on* → `build/librewolf/manifest.json`, or
install it permanently: set `xpinstall.signatures.required` to `false` in
`about:config`, then open `dist/mokumokuren-0.1.1-librewolf.xpi`. Then, in
`about:addons` → Mokumokuren → *Permissions*, grant **Access your data for all
websites**. Gecko treats Manifest V3 host permissions as opt-in, and without
that grant the extension cannot read shop pages.

## Using it

1. Browse a shop normally. On a category page, right-click and choose
   **Unfurl this listing as a gallery**.
2. A sheet appears over the page. What the page already shows appears at
   once; further pages arrive as they are read, then each product's options.
3. **Crumple** (the button, Escape, or a click in the dimmed margin) removes
   the sheet.

### How it reads a shop

Products are read in three layers, from most to least trustworthy: JSON-LD
structured data (schema.org `Product` and `ProductGroup`), then microdata,
then the visual grid itself. Shopify stores are read from their catalogue
feed, which gives every variant without loading a single frame.

Further pages load one at a time, 1.2 seconds apart, in invisible frames that
belong to the extension and not to your tab, so the shop's own scripts run
there and "load more" is pressed there, never on your page. Shops that forbid
being framed are permitted only for those frames, through a session rule that
applies to requests belonging to no tab; your ordinary browsing keeps every
protection.

| Component | File | Runs in |
| --- | --- | --- |
| Namespace shim | `src/shared/ext.js` | everywhere |
| Product discernment | `src/shared/extract.js` | sheet, frames, harvester |
| Menu, arming, lifetimes | `src/background/controller.js` | Brave: service worker (`sw.js`); LibreWolf: background page |
| Hidden-frame orchestration | `src/background/harvester.js` | Brave: offscreen document; LibreWolf: background page |
| The sheet | `src/content/sheet.js` | the shop tab, on summons only |
| Frame reader | `src/content/frame-reader.js` | the hidden frames, on summons only |

## Known limitations

- **The LibreWolf build is untested.** The points to verify first are listed
  in [DESIGN.md](DESIGN.md), section 7.
- **Infinite scroll without page addresses.** Chromium's offscreen documents
  perform no layout, so a grid that grows only as you scroll, with no "load
  more" button and no page links, yields only its first batch in Brave. Most
  such shops also publish page links for search engines, which are followed.
- **Prices are those an anonymous visitor sees.** Member pricing and regional
  stock are deliberately out of scope.
- A Shopify collection's feed ignores any filters or sort order in the
  address.

## Documentation

- **[Design](DESIGN.md)**: requirements, decisions and the reasons for them.
- **[ChangeLog](ChangeLog)**: every change, newest first.
- **Tests:** `make check-unit` runs the unit tests with Node alone. `make
  check` adds an end-to-end test that loads the Brave build into a real
  Chromium, serves an invented shop, and checks paging, "load more", option
  reading and the untouched page; it needs Playwright.

## Help and contributing

- **Bugs and questions:** open an [issue](https://github.com/pestamichael-max/mokumokuren/issues).
  Please include your browser, its version, and the shop's kind of listing.
- **Contributions:** we are not yet accepting outside pull requests while our
  contributor agreement is prepared. Issues and suggestions are welcome.

## Licence

Mokumokuren is licensed under the [Apache License 2.0](LICENSE). You may use,
modify and redistribute it, commercially or not, provided the licence and the
[NOTICE](NOTICE) travel with it.

---

<p align="center"><sub>Made by Griswold &amp; Hamilton</sub></p>
