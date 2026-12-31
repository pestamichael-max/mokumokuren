/* frame-reader.js -- The reader that dwells in each concealed frame.

   Copyright (C) 2026 Griswold & Hamilton.
   Project designation: GH-MOKUMOKUREN-001.

   PURPOSE
   -------
   The harvester (harvester.js) loads each further page of a listing,
   and each product page whose options are wanted, into an invisible
   frame of the extension's own hidden document.  This script is
   injected into those frames.  It lets the shop's own code run to
   completion, coaxes any "load more" control until the grid ceases
   to grow, reads the products (and, for a product page, the options),
   finds the address of the following page, and reports all of it to
   the harvester by runtime message.

   DESIGN
   ------
   Registration.  The controller registers this script dynamically,
   for the shop's host only, at the moment a sheet is opened, and
   unregisters it when the sheet is crumpled.  It therefore exists in
   no page whatever while no sheet is open.

   The marker.  While registered, the script is injected into every
   frame of that host -- including the reader's own live tab, should
   the reader navigate within the shop during a harvest.  It acts only
   when its address bears the fragment `#mmkr=<job>.<kind>', which the
   harvester alone writes; it reads the fragment at document_start,
   before the shop's own routing code can rewrite it.  In every other
   frame it returns at once and does nothing.

   Settling.  A modern storefront renders its grid after `load', by
   script.  The reader therefore waits for `load' and then for a
   quiescent interval in which the DOM ceases to mutate, bounded above
   so that a perpetually animating page cannot detain it.

   Silence.  The harvester's frame sandbox already forbids pop-ups and
   top-level navigation; this script additionally mutes and pauses
   every media element, present and future, so that no autoplaying
   advertisement is heard from a page the reader cannot see.

   SOURCES
   -------
   MDN, "MutationObserver"; MDN, "runtime.sendMessage"; Chrome for
   Developers, "chrome.scripting.registerContentScripts".  */

(function () {
  "use strict";

  /* Read the marker before any page script can alter the fragment.  */
  var MARK = /[#&]mmkr=([A-Za-z0-9_-]+)\.(listing|product)/.exec (location.hash);
  if (!MARK)
    return;
  /* Guard against double injection (static and dynamic, say).  */
  if (window.__mmkrReaderActive)
    return;
  window.__mmkrReaderActive = true;

  var JOB_ID = MARK[1];
  var KIND = MARK[2];

  /* Announce presence at once.  The harvester treats a frame that has
     not announced itself within a short interval as blocked (an error
     page, a refusal to be framed) and moves on, whereas a frame that
     has announced itself is granted a long allowance for expansion.  */
  MMKR_EXT.runtime.sendMessage ({ type: "mmkr-frame-alive", jobId: JOB_ID })
    .catch (function () { /* Harvester absent; harmless.  */ });

  /* Quiet interval (ms) that counts as "rendering has finished".
     Chromium aligns the timers of hidden documents to whole seconds,
     so a quiet interval shorter than a second can elapse in the same
     wake-up as the very mutation it was meant to await; 1.5 s cannot.  */
  var QUIET_MS = 1500;
  /* How long to await growth after pressing "load more" (ms).  */
  var GROWTH_CEILING_MS = 10000;
  /* Ceiling (ms) on any one wait for quiet.  */
  var SETTLE_CEILING_MS = 12000;
  /* Maximum "load more" presses or bottom-scrolls per listing page.  */
  var MAX_EXPANSIONS = 40;

  /* Strip the marker from the address the shop's scripts will see,
     so that client-side routers do not misinterpret it.  */
  try
    {
      history.replaceState (history.state, "",
                            location.href.replace (/[#&]mmkr=[^&]*/, ""));
    }
  catch (e)
    {
      /* Some pages forbid replaceState inside sandboxes; harmless.  */
    }

  /* Mute and pause MEDIA; then keep doing so for media added later.  */
  function silence (root)
  {
    root.querySelectorAll ("audio, video").forEach (function (m) {
      m.muted = true;
      m.autoplay = false;
      try { m.pause (); } catch (e) { /* Already paused.  */ }
    });
  }

  /* Resolve after the DOM has been free of mutation for QUIET_MS, or
     after CEILING ms regardless.  */
  function settle (ceiling)
  {
    return new Promise (function (resolve) {
      var timer = null;
      var obs = new MutationObserver (function () {
        clearTimeout (timer);
        timer = setTimeout (finish, QUIET_MS);
      });
      var cap = setTimeout (finish, ceiling || SETTLE_CEILING_MS);
      function finish ()
      {
        obs.disconnect ();
        clearTimeout (timer);
        clearTimeout (cap);
        resolve ();
      }
      obs.observe (document.documentElement, { childList: true, subtree: true });
      timer = setTimeout (finish, QUIET_MS);
    });
  }

  /* Resolve once the document's `load' event has fired.  */
  function loaded ()
  {
    return new Promise (function (resolve) {
      if (document.readyState === "complete")
        resolve ();
      else
        window.addEventListener ("load", function () { resolve (); }, { once: true });
    });
  }

  /* Count of products presently discernible, the measure of growth.  */
  function productCount ()
  {
    return MokumokurenExtract.extractListing (document, location.href).length;
  }

  /* Resolve with the product count once it exceeds BEFORE (and the
     DOM has then quieted), or with the unchanged count after CEILING
     ms.  Waiting on the count itself, rather than on a bare interval
     of quiet, tolerates shops that answer a press slowly.  */
  function growth (before, ceiling)
  {
    return new Promise (function (resolve) {
      var done = false;
      var obs = new MutationObserver (function () {
        if (!done && productCount () > before)
          {
            done = true;
            obs.disconnect ();
            clearTimeout (cap);
            settle ().then (function () { resolve (productCount ()); });
          }
      });
      var cap = setTimeout (function () {
        if (done)
          return;
        done = true;
        obs.disconnect ();
        resolve (productCount ());
      }, ceiling);
      obs.observe (document.documentElement, { childList: true, subtree: true });
    });
  }

  /* Repeatedly press "load more" or scroll to the foot of the page
     (for grids that grow on scroll) until the product count ceases to
     rise.  This is how products "sneaked away" behind such controls
     are brought into the light.  */
  async function expand ()
  {
    var before = productCount ();
    for (var i = 0; i < MAX_EXPANSIONS; i++)
      {
        var btn = MokumokurenExtract.findLoadMore (document);
        if (btn)
          btn.click ();
        else
          window.scrollTo (0, document.documentElement.scrollHeight);
        var after = await growth (before, btn ? GROWTH_CEILING_MS : 4000);
        if (after <= before)
          break;
        before = after;
      }
  }

  /* Report RESULT to the harvester.  */
  function report (result)
  {
    result.type = "mmkr-frame-result";
    result.jobId = JOB_ID;
    result.kind = KIND;
    result.finalUrl = location.href;
    MMKR_EXT.runtime.sendMessage (result).catch (function () {
      /* The harvester may have been dismissed meanwhile; nothing to do.  */
    });
  }

  async function main ()
  {
    silence (document);
    new MutationObserver (function () { silence (document); })
      .observe (document.documentElement, { childList: true, subtree: true });

    await loaded ();
    await settle ();

    if (KIND === "listing")
      {
        /* A grid built late by script may not exist yet.  */
        if (productCount () === 0)
          await growth (0, GROWTH_CEILING_MS);
        await expand ();
        report ({
          products: MokumokurenExtract.extractListing (document, location.href),
          nextUrl: MokumokurenExtract.findNextPage (document, location.href),
          title: document.title
        });
      }
    else
      report ({
        product: MokumokurenExtract.extractProductPage (document, location.href)
      });
  }

  main ().catch (function (err) {
    report ({ error: String (err && err.message || err) });
  });
}) ();
