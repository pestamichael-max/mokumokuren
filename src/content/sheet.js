/* sheet.js -- The sheet of paper laid over the book.

   Copyright (C) 2026 Griswold & Hamilton.
   Project designation: GH-MOKUMOKUREN-001.

   PURPOSE
   -------
   Injected into the reader's tab only when summoned from the context
   menu, this script lays a full-viewport sheet over the shop's page
   and fills it, progressively, with every product of the listing: a
   thumbnail, a name, a price, and the options under which each is
   sold, in a single, endlessly scrolling gallery.  Crumpling the sheet
   (the close control, or Escape) removes every trace of it; the page
   beneath was never touched, and is found exactly as it was left --
   same page, same scroll position, same state.

   DESIGN
   ------
   Isolation.  The sheet lives in a closed shadow root attached to a
   single host element appended to <html>.  The host's `all: initial'
   severs CSS inheritance from the shop; the shadow boundary keeps the
   shop's selectors out and the sheet's in.  The page's DOM, styles,
   scroll offset and focus are not modified, save for the momentary
   presence of the host element itself.

   Sources of products, in order:
     1. Shopify storefronts, detected from their markup, offer a JSON
        feed of the whole collection with every variant; when it
        answers, it alone suffices and no frame is loaded at all.
     2. Otherwise page one is read directly from the live document,
        so the sheet is populated at once; the harvester then re-reads
        page one in a concealed frame (where it may press "load more"
        without disturbing the reader's page), walks pages two onward,
        and finally reads each product page for its options.

   Rendering.  Cards are appended as records arrive and updated in
   place when options are learned.  `content-visibility: auto' lets
   the browser skip layout and paint of off-screen cards, which keeps
   a gallery of thousands responsive without a hand-written
   virtualizer.  Each card opens its product in a new tab, so the book
   beneath never turns.

   SOURCES
   -------
   WHATWG DOM Standard, "Shadow trees"; CSS Containment Module Level 2,
   `content-visibility'; MDN, "runtime.connect".  */

(function () {
  "use strict";

  if (window.__mmkrOpenSheet)
    return;  /* Already injected into this page; the opener exists.  */

  var ext = MMKR_EXT;
  var X = MokumokurenExtract;

  /* Keep-alive cadence for Gecko's event page (ms).  */
  var PING_MS = 20000;
  /* Option values shown per dimension before "+N more".  */
  var MAX_CHIPS = 10;
  /* Shopify feed: products per request (the platform's ceiling).  */
  var SHOPIFY_LIMIT = 250;

  var STYLE = [
    ":host { all: initial; }",
    ".veil { position: fixed; inset: 0; z-index: 2147483647;",
    "  background: rgba(20, 18, 14, .28); display: flex;",
    "  justify-content: center; align-items: stretch;",
    "  font: 14px/1.35 system-ui, -apple-system, 'Segoe UI', sans-serif;",
    "  color: #22201b; }",
    ".paper { position: relative; margin: 18px; flex: 1; max-width: 1600px;",
    "  background: #fbfaf6; border-radius: 4px; display: flex;",
    "  flex-direction: column; overflow: hidden;",
    "  box-shadow: 0 12px 40px rgba(0,0,0,.35), 0 1px 0 rgba(0,0,0,.05);",
    "  animation: lay 160ms ease-out; }",
    "@keyframes lay { from { transform: translateY(14px) rotate(-.6deg); opacity: 0; } }",
    ".paper.crumple { animation: crumple 170ms ease-in forwards; }",
    "@keyframes crumple { to { transform: scale(.25) rotate(14deg);",
    "  opacity: 0; border-radius: 40%; } }",
    "@media (prefers-reduced-motion: reduce) {",
    "  .paper, .paper.crumple { animation: none; } }",
    "header { display: flex; align-items: center; gap: 12px;",
    "  padding: 12px 18px; border-bottom: 1px solid #e6e2d8; flex: none; }",
    "header h1 { font-size: 15px; font-weight: 600; margin: 0; flex: 1;",
    "  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }",
    ".status { font-size: 12.5px; color: #6b665b; white-space: nowrap; }",
    "button { font: inherit; font-size: 13px; border: 1px solid #d6d1c4;",
    "  background: #fff; color: inherit; border-radius: 4px;",
    "  padding: 5px 11px; cursor: pointer; }",
    "button:hover { background: #f1eee6; }",
    "button[hidden] { display: none; }",
    ".scroller { flex: 1; overflow-y: auto; overscroll-behavior: contain;",
    "  padding: 18px; outline: none; }",
    ".grid { display: grid; gap: 16px;",
    "  grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); }",
    ".card { display: flex; flex-direction: column; text-decoration: none;",
    "  color: inherit; background: #fff; border: 1px solid #ebe7de;",
    "  border-radius: 4px; overflow: hidden;",
    "  content-visibility: auto; contain-intrinsic-size: auto 340px; }",
    ".card:hover { border-color: #b9b2a1; }",
    ".thumb { aspect-ratio: 1 / 1; background: #f3f1ea; display: flex;",
    "  align-items: center; justify-content: center; }",
    ".thumb img { width: 100%; height: 100%; object-fit: contain; }",
    ".thumb .none { color: #a8a294; font-size: 12px; }",
    ".body { padding: 9px 10px 11px; display: flex; flex-direction: column; gap: 5px; }",
    ".name { font-weight: 500; display: -webkit-box; -webkit-line-clamp: 2;",
    "  -webkit-box-orient: vertical; overflow: hidden; }",
    ".price { font-variant-numeric: tabular-nums; font-weight: 600; }",
    ".dim { font-size: 12px; color: #4d483e; }",
    ".dim b { font-weight: 600; }",
    ".chips { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 3px; }",
    ".chip { font-size: 11.5px; border: 1px solid #e0dbcf; border-radius: 3px;",
    "  padding: 1px 6px; background: #faf8f3; }",
    ".chip.out { text-decoration: line-through; color: #9b9586; }",
    ".pending { font-size: 11.5px; color: #a8a294; font-style: italic; }",
    ".foot { padding: 22px 4px 6px; color: #6b665b; font-size: 12.5px; }",
    ".foot a { color: inherit; }",
    ".empty { padding: 60px 0; text-align: center; color: #6b665b; }",
    "@media (prefers-color-scheme: dark) {",
    "  .veil { color: #e9e5db; background: rgba(0,0,0,.45); }",
    "  .paper { background: #1f1d19; }",
    "  header { border-color: #36332c; }",
    "  .status, .foot, .empty { color: #a39d8f; }",
    "  button { background: #2a2722; border-color: #45413a; }",
    "  button:hover { background: #34312b; }",
    "  .card { background: #26241f; border-color: #36332c; }",
    "  .card:hover { border-color: #5d584d; }",
    "  .thumb { background: #2d2a25; }",
    "  .dim { color: #c9c3b5; }",
    "  .chip { background: #2d2a25; border-color: #45413a; }",
    "}"
  ].join ("\n");

  /* Create an element with attributes and children.  */
  function h (tag, attrs, children)
  {
    var el = document.createElement (tag);
    Object.keys (attrs || {}).forEach (function (k) {
      if (k === "text")
        el.textContent = attrs[k];
      else if (attrs[k] !== null && attrs[k] !== undefined && attrs[k] !== false)
        el.setAttribute (k, attrs[k]);
    });
    (children || []).forEach (function (c) { if (c) el.appendChild (c); });
    return el;
  }

  /* Whether every variant bearing VALUE in dimension DIM is
     unavailable (true), any is available (false), or unknown (null).  */
  function soldOut (rec, dim, value)
  {
    var vs = (rec.variants || []).filter (function (v) {
      return v.attrs && v.attrs[dim] === value;
    });
    if (!vs.length || vs.some (function (v) { return v.available === null; }))
      return null;
    return vs.every (function (v) { return v.available === false; });
  }

  /* Best-effort ISO currency of the shop, for the Shopify feed (whose
     prices are bare numerals).  */
  function guessCurrency ()
  {
    var m = document.querySelector ('meta[property="og:price:currency"], '
                                    + 'meta[property="product:price:currency"], '
                                    + 'meta[itemprop="priceCurrency"]');
    if (m && /^[A-Z]{3}$/.test (m.getAttribute ("content") || ""))
      return m.getAttribute ("content");
    var ld = document.querySelectorAll ('script[type="application/ld+json"]');
    for (var i = 0; i < ld.length; i++)
      {
        var hit = /"priceCurrency"\s*:\s*"([A-Z]{3})"/.exec (ld[i].textContent);
        if (hit)
          return hit[1];
      }
    return null;
  }

  /* ------------------------------------------------------------ */
  /* The sheet.                                                   */
  /* ------------------------------------------------------------ */

  function Sheet (opts)
  {
    this.opts = opts;
    this.cards = new Map ();      /* key -> { el, rec } */
    this.port = null;
    this.ping = null;
    this.failures = [];
    this.harvesting = false;
    this.priorFocus = document.activeElement;
    this.build ();
  }

  Sheet.prototype.build = function ()
  {
    var self = this;
    this.host = document.createElement ("mmkr-sheet");
    this.host.setAttribute ("style", "all: initial; position: fixed; inset: 0; "
                            + "z-index: 2147483647;");
    var root = this.host.attachShadow ({ mode: "closed" });
    root.appendChild (h ("style", { text: STYLE }));

    var title;
    try
      {
        var u = new URL (this.opts.listingUrl);
        title = (this.opts.viaLink ? u.hostname + u.pathname : document.title)
          || u.hostname;
      }
    catch (e)
      {
        title = document.title;
      }

    this.titleEl = h ("h1", { text: title });
    this.statusEl = h ("span", { "class": "status", text: "Reading this page…" });
    this.stopBtn = h ("button", { type: "button", text: "Stop", title: "Load no further pages" });
    this.closeBtn = h ("button", { type: "button", text: "Crumple ✕",
                                   title: "Remove the sheet (Esc)" });
    this.grid = h ("div", { "class": "grid" });
    this.foot = h ("div", { "class": "foot" });
    this.scroller = h ("div", { "class": "scroller", tabindex: "0" }, [this.grid, this.foot]);
    this.paper = h ("div", { "class": "paper", role: "dialog", "aria-modal": "true",
                             "aria-label": "Gallery of " + title }, [
      h ("header", {}, [this.titleEl, this.statusEl, this.stopBtn, this.closeBtn]),
      this.scroller
    ]);
    var veil = h ("div", { "class": "veil" }, [this.paper]);
    root.appendChild (veil);

    this.stopBtn.addEventListener ("click", function () { self.stop (); });
    this.closeBtn.addEventListener ("click", function () { self.crumple (false); });
    /* A click on the dimmed margin, outside the paper, also crumples.  */
    veil.addEventListener ("click", function (ev) {
      if (ev.target === veil)
        self.crumple (false);
    });
    /* Keys pressed while the sheet has focus are the sheet's alone:
       they must not reach the shop's own keyboard shortcuts.  */
    this.onKey = function (ev) {
      if (ev.key === "Escape")
        {
          ev.preventDefault ();
          self.crumple (false);
        }
      ev.stopPropagation ();
    };
    this.host.addEventListener ("keydown", this.onKey);
    this.host.addEventListener ("keyup", function (ev) { ev.stopPropagation (); });
    this.host.addEventListener ("keypress", function (ev) { ev.stopPropagation (); });

    document.documentElement.appendChild (this.host);
    this.scroller.focus ({ preventScroll: true });
  };

  /* Render or re-render the card for REC.  */
  Sheet.prototype.card = function (rec)
  {
    var existing = this.cards.get (rec.key);
    var img = rec.image
      ? h ("img", { src: rec.image, alt: "", loading: "lazy", decoding: "async" })
      : h ("span", { "class": "none", text: "no image" });
    var body = h ("div", { "class": "body" }, [
      h ("div", { "class": "name", text: rec.name || "(unnamed)", title: rec.name || "" }),
      rec.price ? h ("div", { "class": "price", text: rec.price.display }) : null
    ]);
    (rec.options || []).forEach (function (dim) {
      if (!dim.values || !dim.values.length)
        return;
      var chips = dim.values.slice (0, MAX_CHIPS).map (function (v) {
        var out = soldOut (rec, dim.name, v);
        return h ("span", { "class": out ? "chip out" : "chip", text: v,
                            title: out ? v + " — sold out" : v });
      });
      if (dim.values.length > MAX_CHIPS)
        chips.push (h ("span", { "class": "chip", text: "+" + (dim.values.length - MAX_CHIPS) }));
      body.appendChild (h ("div", { "class": "dim" }, [
        h ("b", { text: dim.name }),
        h ("div", { "class": "chips" }, chips)
      ]));
    });
    if (!rec.variantsKnown && this.harvesting)
      body.appendChild (h ("div", { "class": "pending", text: "options to follow…" }));

    var el = h ("a", {
      "class": "card",
      href: rec.url || null,
      target: "_blank",
      rel: "noopener"
    }, [h ("div", { "class": "thumb" }, [img]), body]);

    if (existing)
      existing.el.replaceWith (el);
    else
      this.grid.appendChild (el);
    this.cards.set (rec.key, { el: el, rec: rec });
  };

  Sheet.prototype.add = function (records)
  {
    var self = this;
    records.forEach (function (r) {
      if (!self.cards.has (r.key))
        self.card (r);
    });
  };

  Sheet.prototype.setStatus = function (text)
  {
    this.statusEl.textContent = text;
  };

  Sheet.prototype.count = function ()
  {
    var n = this.cards.size;
    return n + (n === 1 ? " product" : " products");
  };

  Sheet.prototype.renderFoot = function (finalWord)
  {
    var self = this;
    this.foot.textContent = "";
    if (!this.cards.size && finalWord)
      this.foot.appendChild (h ("div", { "class": "empty",
        text: "No products could be discerned on this listing." }));
    if (this.failures.length)
      {
        this.foot.appendChild (h ("div", {
          text: this.failures.length + (this.failures.length === 1 ? " page" : " pages")
            + " could not be read:" }));
        this.failures.slice (0, 50).forEach (function (f) {
          self.foot.appendChild (h ("div", {}, [
            h ("a", { href: f.url, target: "_blank", rel: "noopener", text: f.url }),
            document.createTextNode (" — " + f.reason)
          ]));
        });
      }
    if (finalWord)
      this.foot.appendChild (h ("div", { text: finalWord }));
  };

  /* Try the Shopify collection feed.  Resolves true if it served.  */
  Sheet.prototype.tryShopify = async function ()
  {
    if (this.opts.viaLink || !X.isShopify (document))
      return false;
    var m = location.pathname.match (/^(.*?\/collections\/[^/]+)/);
    if (!m)
      return false;
    var currency = guessCurrency ();
    var all = [];
    for (var page = 1; page < 200; page++)
      {
        var res;
        try
          {
            res = await fetch (location.origin + m[1] + "/products.json?limit="
                               + SHOPIFY_LIMIT + "&page=" + page,
                               { credentials: "same-origin" });
          }
        catch (e)
          {
            break;
          }
        if (!res.ok)
          break;
        var json;
        try
          {
            json = await res.json ();
          }
        catch (e)
          {
            break;
          }
        var recs = X.recordsFromShopifyFeed (json, location.origin, currency);
        if (!recs.length)
          break;
        all = all.concat (recs);
        this.add (recs);
        this.setStatus (this.count () + " · from the shop's catalogue feed");
        if (recs.length < SHOPIFY_LIMIT)
          break;
      }
    return all.length > 0;
  };

  Sheet.prototype.start = async function ()
  {
    var self = this;
    if (await this.tryShopify ())
      {
        this.setStatus (this.count () + " · complete");
        this.stopBtn.hidden = true;
        this.renderFoot ("End of listing.");
        return;
      }

    var seed = [];
    var nextUrl = null;
    if (!this.opts.viaLink)
      {
        seed = X.extractListing (document, location.href);
        nextUrl = X.findNextPage (document, location.href);
        this.add (seed);
      }

    this.harvesting = true;
    this.port = ext.runtime.connect ({ name: "mmkr-sheet" });
    this.port.onMessage.addListener (function (msg) { self.onMessage (msg); });
    this.port.onDisconnect.addListener (function () {
      if (self.harvesting)
        {
          self.harvesting = false;
          self.setStatus (self.count () + " · the harvester went away");
        }
    });
    this.ping = setInterval (function () {
      try { self.port.postMessage ({ type: "ping" }); } catch (e) { /* gone */ }
    }, PING_MS);
    this.port.postMessage ({
      type: "start",
      listingUrl: this.opts.listingUrl,
      nextUrl: nextUrl,
      seedRecords: seed,
      /* Always re-read page one in a frame; see harvester.js.  */
      includeListingUrl: true,
      enrichVariants: true
    });
    this.setStatus (this.count () + " · gathering further pages…");
  };

  Sheet.prototype.onMessage = function (msg)
  {
    var self = this;
    switch (msg.type)
      {
      case "products":
        this.add (msg.items);
        break;
      case "product-update":
        this.card (msg.item);
        break;
      case "status":
        this.setStatus (msg.phase === "pages"
          ? this.count () + " · reading page " + (msg.pages + 1) + "…"
          : this.count () + " · reading options " + msg.enriched + " of " + msg.toEnrich + "…");
        break;
      case "failure":
        this.failures.push (msg);
        this.renderFoot (null);
        break;
      case "done":
        this.harvesting = false;
        clearInterval (this.ping);
        this.stopBtn.hidden = true;
        /* Remove the "options to follow" notes that will not follow.  */
        this.cards.forEach (function (c) {
          if (!c.rec.variantsKnown)
            self.card (c.rec);
        });
        this.setStatus (this.count () + (msg.reason === "stopped" ? " · stopped" : " · complete"));
        this.renderFoot (msg.reason === "stopped" ? "Stopped at your request."
                                                  : "End of listing.");
        break;
      }
  };

  Sheet.prototype.stop = function ()
  {
    if (this.port)
      try { this.port.postMessage ({ type: "stop" }); } catch (e) { /* gone */ }
  };

  /* Remove every trace of the sheet and release the host.  When
     SILENT, the controller is not told (used when a fresh summons
     replaces this sheet: the controller has just armed the host anew,
     and a "closed" notice would disarm it beneath the new sheet).  */
  Sheet.prototype.crumple = function (silent)
  {
    var self = this;
    if (this.crumpled)
      return;
    this.crumpled = true;
    this.harvesting = false;
    clearInterval (this.ping);
    if (this.port)
      try { this.port.disconnect (); } catch (e) { /* already gone */ }
    if (!silent)
      ext.runtime.sendMessage ({ type: "mmkr-sheet-closed" }).catch (function () {});
    var reduce = window.matchMedia
      && window.matchMedia ("(prefers-reduced-motion: reduce)").matches;
    this.paper.classList.add ("crumple");
    setTimeout (function () {
      self.host.remove ();
      if (self.priorFocus && self.priorFocus.focus)
        try { self.priorFocus.focus ({ preventScroll: true }); } catch (e) { /* gone */ }
      if (current === self)
        current = null;
    }, reduce ? 0 : 180);
  };

  /* ------------------------------------------------------------ */
  /* Entry point, called by the controller via executeScript.     */
  /* ------------------------------------------------------------ */

  var current = null;

  window.__mmkrOpenSheet = function (opts)
  {
    /* A second summons while a sheet is open replaces it.  */
    if (current)
      current.crumple (true);
    current = new Sheet (opts);
    current.start ().catch (function (err) {
      if (current)
        current.setStatus ("Something went wrong: " + (err && err.message || err));
    });
  };
}) ();
