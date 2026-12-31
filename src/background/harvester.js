/* harvester.js -- Orchestration of the concealed frames.

   Copyright (C) 2026 Griswold & Hamilton.
   Project designation: GH-MOKUMOKUREN-001.

   PURPOSE
   -------
   For each open sheet, walk the remainder of its listing one page at
   a time, and then (optionally) each product page whose options are
   not yet known, by loading every such page into an invisible frame
   of a document the reader never sees.  Results are relayed to the
   sheet as they arrive, so the gallery fills progressively.

   WHERE THIS RUNS
   ---------------
   Chromium (Brave): inside the extension's offscreen document
   (offscreen.html), created by the controller with the DOM_SCRAPING
   reason; a Manifest V3 service worker has no DOM and cannot host
   frames.
   Gecko (LibreWolf): inside the extension's background page, which in
   Gecko's Manifest V3 implementation is an event page with a DOM.

   In both cases the reader's own tab is never navigated: the "book"
   remains open at the page from which the sheet was summoned.

   PROTOCOL
   --------
   The sheet connects a runtime Port named "mmkr-sheet" and sends:
     { type: "start", listingUrl, nextUrl, seedRecords, enrichVariants,
       delayMs, includeListingUrl }
       (seedRecords are the products the sheet read from page one
       itself, so that they are deduplicated against and enriched.)
     { type: "stop" }      cease all further loading
     { type: "ping" }      keep-alive (Gecko event pages idle out)
   The harvester posts back:
     { type: "products", items }         new records from a listing page
     { type: "product-update", item }    a record enriched with options
     { type: "status", phase, pages, enriched, toEnrich, current }
     { type: "failure", url, reason }    one page could not be read
     { type: "done", reason }

   Frames report through runtime messages "mmkr-frame-alive" and
   "mmkr-frame-result", carrying the job identifier the harvester
   wrote into their address fragment.

   SAFEGUARDS
   ----------
   * One frame at a time per sheet, with a courteous pause between
     loads, so that no shop sees a burst it might take for an attack.
   * A frame that does not announce itself promptly is abandoned
     (blocked, errored or refused); one that does is granted a long
     allowance, since expanding "load more" grids takes time.
   * A listing page that yields no product not already seen, or that
     redirects to an address already visited, ends the listing phase:
     shops commonly send an overrun page back to page one.
   * Hard ceilings on pages and product enrichments.

   SOURCES
   -------
   Chrome for Developers, "chrome.offscreen" (reason DOM_SCRAPING).
   MDN, "Background scripts" (Firefox event pages), and "runtime.Port".
   WHATWG HTML Living Standard, "The iframe element", sandbox keywords.  */

(function () {
  "use strict";

  var ext = MMKR_EXT;
  var X = MokumokurenExtract;

  /* Pause between successive frame loads (ms), unless overridden.  */
  var DEFAULT_DELAY_MS = 1200;
  /* How long a frame may take to announce itself (ms).  */
  var ANNOUNCE_TIMEOUT_MS = 30000;
  /* Total allowance for an announced frame (ms): generous, for grids
     that must be expanded through many "load more" presses.  */
  var ANNOUNCED_TIMEOUT_MS = 6 * 60 * 1000;
  /* Ceilings.  */
  var MAX_LISTING_PAGES = 300;
  var MAX_PRODUCT_PAGES = 1500;

  /* Frame sandbox: the shop's scripts may run (else JavaScript-built
     grids never appear) and may use their own origin's storage (else
     many crash); pop-ups, top navigation, forms, downloads and modal
     dialogs are all withheld.  Because the frame is cross-origin to
     the extension's document, `allow-same-origin' grants it nothing
     over its host.  */
  var SANDBOX = "allow-scripts allow-same-origin";

  /* jobId -> session, for routing frame messages.  */
  var jobs = new Map ();

  /* A random identifier safe for use in a URL fragment.  */
  function newId ()
  {
    var a = new Uint8Array (9);
    crypto.getRandomValues (a);
    return Array.from (a, function (b) { return (b % 36).toString (36); }).join ("");
  }

  /* URL with the job marker set as its fragment (replacing any).  */
  function marked (url, jobId, kind)
  {
    var u = new URL (url);
    u.hash = "mmkr=" + jobId + "." + kind;
    return u.href;
  }

  /* One sheet's harvest.  */
  function Session (port)
  {
    this.port = port;
    this.queue = [];            /* pending jobs { kind, url, key? } */
    this.current = null;        /* job in flight */
    this.frame = null;
    this.timer = null;
    this.stopped = false;
    this.listingDone = false;
    this.enrichVariants = true;
    this.delayMs = DEFAULT_DELAY_MS;
    this.visited = new Set ();  /* canonical listing addresses read */
    this.records = new Map ();  /* key -> record (for enrichment) */
    this.pages = 1;             /* page one is read by the sheet itself */
    this.enriched = 0;
    this.toEnrich = 0;
  }

  /* Post MSG to the sheet, ignoring a sheet that has gone.  */
  Session.prototype.post = function (msg)
  {
    try
      {
        this.port.postMessage (msg);
      }
    catch (e)
      {
        this.stop ();
      }
  };

  Session.prototype.status = function ()
  {
    this.post ({
      type: "status",
      phase: this.listingDone ? "options" : "pages",
      pages: this.pages,
      enriched: this.enriched,
      toEnrich: this.toEnrich,
      current: this.current ? this.current.url : null
    });
  };

  /* Begin from the sheet's "start" message.

     Page one is always re-read in a frame (`includeListingUrl'), even
     though the sheet has already shown what the live page displays:
     the live page may hold further products behind a "load more"
     control or an infinite scroll, which the sheet must not press on
     the reader's own page.  Should that re-reading fail, the harvest
     proceeds from the next-page address the sheet found on the live
     page (`nextUrl'), so nothing is lost but the hidden remainder.  */
  Session.prototype.start = function (msg)
  {
    var self = this;
    this.enrichVariants = msg.enrichVariants !== false;
    this.delayMs = typeof msg.delayMs === "number" ? msg.delayMs : DEFAULT_DELAY_MS;
    this.fallbackNext = msg.nextUrl || null;
    (msg.seedRecords || []).forEach (function (r) { self.records.set (r.key, r); });
    if (msg.includeListingUrl)
      {
        this.pages = 0;
        this.queue.push ({ kind: "listing", url: msg.listingUrl, first: true });
      }
    else
      {
        if (msg.listingUrl)
          this.visited.add (X.canonicalKey (msg.listingUrl));
        if (msg.nextUrl)
          this.queue.push ({ kind: "listing", url: msg.nextUrl });
        else
          this.finishListing ();
      }
    this.pump ();
  };

  /* End the listing phase and, if wanted, queue option enrichment for
     every record whose options are still unknown.  */
  Session.prototype.finishListing = function ()
  {
    var self = this;
    if (this.listingDone)
      return;
    this.listingDone = true;
    this.queue = this.queue.filter (function (j) { return j.kind !== "listing"; });
    if (!this.enrichVariants)
      return;
    this.records.forEach (function (r) {
      if (!r.variantsKnown && r.url && self.toEnrich < MAX_PRODUCT_PAGES)
        {
          self.queue.push ({ kind: "product", url: r.url, key: r.key });
          self.toEnrich++;
        }
    });
  };

  /* Load the next queued job, if idle.  */
  Session.prototype.pump = function ()
  {
    var self = this;
    if (this.stopped || this.current)
      return;
    var job = this.queue.shift ();
    if (!job)
      {
        if (!this.listingDone)
          {
            this.finishListing ();
            if (this.queue.length)
              return this.pump ();
          }
        this.status ();
        this.post ({ type: "done", reason: "complete" });
        return;
      }
    job.id = newId ();
    job.announced = false;
    this.current = job;
    jobs.set (job.id, this);
    this.status ();

    var f = document.createElement ("iframe");
    f.setAttribute ("sandbox", SANDBOX);
    /* A desktop-sized viewport, so that responsive shops render their
       full grid and lazy images believe themselves visible.  */
    f.style.cssText = "position:absolute;left:0;top:0;width:1366px;height:2400px;border:0;";
    f.src = marked (job.url, job.id, job.kind);
    this.frame = f;
    document.body.appendChild (f);
    this.timer = setTimeout (function () { self.fail ("did not load, or refused to be read"); },
                             ANNOUNCE_TIMEOUT_MS);
  };

  /* The frame of the current job has announced itself.  */
  Session.prototype.alive = function (jobId)
  {
    var self = this;
    if (!this.current || this.current.id !== jobId || this.current.announced)
      return;
    this.current.announced = true;
    clearTimeout (this.timer);
    this.timer = setTimeout (function () { self.fail ("took too long to finish loading"); },
                             ANNOUNCED_TIMEOUT_MS);
  };

  /* Tear down the current frame and schedule the next job.  */
  Session.prototype.advance = function ()
  {
    var self = this;
    clearTimeout (this.timer);
    if (this.current)
      jobs.delete (this.current.id);
    if (this.frame)
      {
        /* Navigating to about:blank before removal stops any lingering
           network activity of the page more promptly than removal.  */
        try { this.frame.src = "about:blank"; } catch (e) { /* ignore */ }
        this.frame.remove ();
      }
    this.frame = null;
    this.current = null;
    if (!this.stopped)
      setTimeout (function () { self.pump (); }, this.delayMs);
  };

  Session.prototype.fail = function (reason)
  {
    if (!this.current)
      return;
    this.post ({ type: "failure", url: this.current.url, kind: this.current.kind,
                 reason: reason });
    /* A listing page that cannot be read ends the listing, there being
       no way to learn what follows it -- unless it was the re-reading
       of page one, whose successor the sheet already found.  */
    if (this.current.kind === "listing")
      {
        if (this.current.first && this.fallbackNext)
          {
            this.visited.add (X.canonicalKey (this.current.url));
            this.queue.unshift ({ kind: "listing", url: this.fallbackNext });
          }
        else
          this.finishListing ();
      }
    this.advance ();
  };

  /* A frame's report has arrived.  */
  Session.prototype.result = function (msg)
  {
    var self = this;
    var job = this.current;
    if (!job || job.id !== msg.jobId)
      return;
    if (msg.error)
      return this.fail ("could not be read (" + msg.error + ")");

    if (job.kind === "listing")
      {
        var finalKey = X.canonicalKey (msg.finalUrl || job.url);
        var revisited = this.visited.has (finalKey) && finalKey !== X.canonicalKey (job.url);
        this.visited.add (finalKey);
        this.visited.add (X.canonicalKey (job.url));
        var fresh = (msg.products || []).filter (function (r) {
          return !self.records.has (r.key);
        });
        fresh.forEach (function (r) { self.records.set (r.key, r); });
        this.pages++;
        if (fresh.length)
          this.post ({ type: "products", items: fresh, page: this.pages });
        var next = msg.nextUrl || (job.first ? this.fallbackNext : null);
        /* Page one's re-reading may legitimately add nothing new (the
           live page showed it all); only later pages end the walk by
           yielding nothing.  */
        if (revisited || (!fresh.length && !job.first) || !next
            || this.visited.has (X.canonicalKey (next))
            || this.pages >= MAX_LISTING_PAGES)
          this.finishListing ();
        else
          this.queue.unshift ({ kind: "listing", url: next });
      }
    else
      {
        var rec = this.records.get (job.key);
        var found = msg.product;
        if (rec && found)
          {
            rec.options = found.options && found.options.length ? found.options : rec.options;
            rec.variants = found.variants || [];
            rec.variantsKnown = true;
            if (!rec.price && found.price)
              rec.price = found.price;
            /* A price range from the variants is more informative than
               the single figure a listing card shows.  */
            if (found.price && found.variants && found.variants.length > 1)
              rec.price = found.price;
            if (!rec.image && found.image)
              rec.image = found.image;
            if (!rec.name && found.name)
              rec.name = found.name;
            this.post ({ type: "product-update", item: rec });
          }
        this.enriched++;
      }
    this.advance ();
  };

  Session.prototype.stop = function ()
  {
    if (this.stopped)
      return;
    this.stopped = true;
    this.queue = [];
    clearTimeout (this.timer);
    if (this.current)
      jobs.delete (this.current.id);
    if (this.frame)
      this.frame.remove ();
    this.frame = null;
    this.current = null;
  };

  ext.runtime.onConnect.addListener (function (port) {
    if (port.name !== "mmkr-sheet")
      return;
    var session = new Session (port);
    port.onMessage.addListener (function (msg) {
      if (!msg)
        return;
      if (msg.type === "start")
        session.start (msg);
      else if (msg.type === "stop")
        {
          session.stop ();
          session.post ({ type: "done", reason: "stopped" });
        }
      /* "ping" needs no reply: its arrival alone resets the idle
         clock of a Gecko event page.  */
    });
    port.onDisconnect.addListener (function () { session.stop (); });
  });

  ext.runtime.onMessage.addListener (function (msg) {
    if (!msg || !msg.jobId)
      return false;
    var session = jobs.get (msg.jobId);
    if (!session)
      return false;
    if (msg.type === "mmkr-frame-alive")
      session.alive (msg.jobId);
    else if (msg.type === "mmkr-frame-result")
      session.result (msg);
    /* No response is sent; returning false releases the channel.  */
    return false;
  });
}) ();
