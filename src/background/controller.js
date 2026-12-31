/* controller.js -- Summons and dismissals: the menu, the arming of a
   host, and the hidden document's lifetime.

   Copyright (C) 2026 Griswold & Hamilton.
   Project designation: GH-MOKUMOKUREN-001.

   PURPOSE
   -------
   Offer two entries in the page's context menu -- one to unfurl the
   listing the reader is looking at, one to unfurl a listing the
   reader has right-clicked a link to -- and, when either is chosen:

     1. ensure the hidden document that hosts harvesting frames exists
        (Chromium only; Gecko's background page already has a DOM);
     2. "arm" the shop's host: permit its pages to be framed by the
        extension, and register the frame reader for that host;
     3. inject the sheet into the reader's tab and open it.

   When the sheet is crumpled, or its tab closes or navigates away,
   the host is disarmed: the header rule is withdrawn, the frame
   reader unregistered, and (Chromium) the hidden document closed
   once no sheet anywhere remains.  Between summonses, nothing of this
   extension is present in any web page.

   DESIGN
   ------
   Framing permission.  Many shops send `X-Frame-Options' or a
   `Content-Security-Policy' with `frame-ancestors', instructing the
   browser to refuse to render them inside another document.  A
   session-scoped declarativeNetRequest rule removes those two
   response headers -- but only for sub-frame requests to the armed
   host that originate from no tab (tabId -1), which is to say only
   for the extension's own hidden frames.  Pages the reader views in
   ordinary tabs keep every protection they send.

   Persistence.  A Chromium MV3 service worker may be terminated at
   any idle moment, losing its variables; the table of armed tabs is
   therefore kept in `storage.session', which survives worker restarts
   but not a browser restart (when session rules vanish too).

   Reference counting.  Two tabs may hold sheets on one host; the
   host stays armed until the last of them is dismissed.

   SOURCES
   -------
   Chrome for Developers, "chrome.declarativeNetRequest" (session
   rules; RuleCondition.tabIds; ModifyHeaderInfo).
   Chrome for Developers, "chrome.offscreen"; "chrome.scripting"
   (executeScript, registerContentScripts); "chrome.contextMenus".
   MDN, "declarativeNetRequest", "scripting", "menus" (Firefox).
   MDN, "X-Frame-Options"; "CSP: frame-ancestors".  */

(function () {
  "use strict";

  var ext = MMKR_EXT;

  var MENU_PAGE = "mmkr-unfurl-page";
  var MENU_LINK = "mmkr-unfurl-link";
  var OFFSCREEN_URL = "src/offscreen/offscreen.html";
  var READER_FILES = ["src/shared/ext.js", "src/shared/extract.js",
                      "src/content/frame-reader.js"];
  var SHEET_FILES = ["src/shared/ext.js", "src/shared/extract.js",
                     "src/content/sheet.js"];
  var STORE_KEY = "mmkrArmed";

  /* ------------------------------------------------------------ */
  /* Menu.                                                        */
  /* ------------------------------------------------------------ */

  ext.runtime.onInstalled.addListener (function () {
    ext.contextMenus.removeAll (function () {
      ext.contextMenus.create ({
        id: MENU_PAGE,
        title: "Unfurl this listing as a gallery",
        contexts: ["page"],
        documentUrlPatterns: ["http://*/*", "https://*/*"]
      });
      ext.contextMenus.create ({
        id: MENU_LINK,
        title: "Unfurl the linked listing as a gallery",
        contexts: ["link"],
        documentUrlPatterns: ["http://*/*", "https://*/*"],
        targetUrlPatterns: ["http://*/*", "https://*/*"]
      });
    });
  });

  ext.contextMenus.onClicked.addListener (function (info, tab) {
    if (!tab || tab.id === undefined || tab.id < 0)
      return;
    var viaLink = info.menuItemId === MENU_LINK;
    if (info.menuItemId !== MENU_PAGE && !viaLink)
      return;
    var listingUrl = viaLink ? info.linkUrl : (info.pageUrl || tab.url);
    summon (tab.id, listingUrl, viaLink).catch (function (err) {
      console.error ("Mokumokuren: could not open the sheet:", err);
    });
  });

  /* ------------------------------------------------------------ */
  /* The armed-tab table.                                         */
  /* ------------------------------------------------------------ */

  /* { "<tabId>": "<hostname>" } from session storage.  */
  async function readArmed ()
  {
    var got = await ext.storage.session.get (STORE_KEY);
    return got[STORE_KEY] || {};
  }

  async function writeArmed (table)
  {
    var o = {};
    o[STORE_KEY] = table;
    await ext.storage.session.set (o);
  }

  /* A stable positive rule identifier for HOSTNAME (31-bit FNV-1a),
     so that arming is idempotent without bookkeeping of identifiers.  */
  function ruleIdFor (hostname)
  {
    var h = 0x811c9dc5;
    for (var i = 0; i < hostname.length; i++)
      {
        h ^= hostname.charCodeAt (i);
        h = Math.imul (h, 0x01000193) >>> 0;
      }
    return (h & 0x7ffffffe) + 1;
  }

  function scriptIdFor (hostname)
  {
    return "mmkr-reader-" + hostname.replace (/[^a-z0-9.-]/gi, "_");
  }

  /* ------------------------------------------------------------ */
  /* Arming and disarming a host.                                 */
  /* ------------------------------------------------------------ */

  /* Permit HOSTNAME's pages to render in the extension's hidden
     frames, and register the frame reader for that host.  */
  async function armHost (hostname)
  {
    var id = ruleIdFor (hostname);
    await ext.declarativeNetRequest.updateSessionRules ({
      removeRuleIds: [id],
      addRules: [{
        id: id,
        priority: 1,
        action: {
          type: "modifyHeaders",
          responseHeaders: [
            { header: "x-frame-options", operation: "remove" },
            { header: "content-security-policy", operation: "remove" }
          ]
        },
        condition: {
          requestDomains: [hostname],
          resourceTypes: ["sub_frame"],
          /* -1: requests issued by no tab -- the extension's own
             hidden document, and nothing the reader browses.  */
          tabIds: [-1]
        }
      }]
    });

    var sid = scriptIdFor (hostname);
    var existing = await ext.scripting.getRegisteredContentScripts ({ ids: [sid] });
    if (!existing.length)
      {
        var spec = {
          id: sid,
          matches: ["*://" + hostname + "/*"],
          js: READER_FILES,
          allFrames: true,
          runAt: "document_start"
        };
        if (MMKR_LINEAGE === "chromium")
          spec.persistAcrossSessions = false;
        await ext.scripting.registerContentScripts ([spec]);
      }
  }

  async function disarmHost (hostname)
  {
    await ext.declarativeNetRequest.updateSessionRules ({
      removeRuleIds: [ruleIdFor (hostname)]
    });
    try
      {
        await ext.scripting.unregisterContentScripts ({ ids: [scriptIdFor (hostname)] });
      }
    catch (e)
      {
        /* Not registered; nothing to undo.  */
      }
  }

  /* Record TABID as holding a sheet on HOSTNAME and arm the host.  */
  async function arm (tabId, hostname)
  {
    var table = await readArmed ();
    table[String (tabId)] = hostname;
    await writeArmed (table);
    await armHost (hostname);
  }

  /* Release TABID's claim; disarm its host if no other tab holds it;
     close the hidden document if no sheet remains at all.  */
  async function disarm (tabId)
  {
    var table = await readArmed ();
    var hostname = table[String (tabId)];
    if (!hostname)
      return;
    delete table[String (tabId)];
    await writeArmed (table);
    var stillHeld = Object.keys (table).some (function (k) { return table[k] === hostname; });
    if (!stillHeld)
      await disarmHost (hostname);
    if (!Object.keys (table).length)
      await closeHarvesterHost ();
  }

  /* ------------------------------------------------------------ */
  /* The hidden document (Chromium).                              */
  /* ------------------------------------------------------------ */

  var creating = null;

  /* Ensure the offscreen document exists.  Concurrent callers share
     one creation promise, since a second createDocument would throw.  */
  async function ensureHarvesterHost ()
  {
    if (MMKR_LINEAGE !== "chromium")
      return;               /* Gecko: harvester.js runs right here.  */
    var contexts = await ext.runtime.getContexts ({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
      documentUrls: [ext.runtime.getURL (OFFSCREEN_URL)]
    });
    if (contexts.length)
      return;
    if (!creating)
      creating = ext.offscreen.createDocument ({
        url: OFFSCREEN_URL,
        reasons: ["DOM_SCRAPING"],
        justification: "Loads further pages of a shop listing in hidden frames "
          + "and reads their products, without navigating the user's tab."
      }).finally (function () { creating = null; });
    await creating;
  }

  async function closeHarvesterHost ()
  {
    if (MMKR_LINEAGE !== "chromium")
      return;
    try
      {
        await ext.offscreen.closeDocument ();
      }
    catch (e)
      {
        /* Already closed.  */
      }
  }

  /* ------------------------------------------------------------ */
  /* Summoning the sheet.                                         */
  /* ------------------------------------------------------------ */

  /* Open a sheet in TABID for LISTINGURL.  VIALINK is true when the
     listing is one the reader right-clicked a link to, rather than
     the page in view.  */
  async function summon (tabId, listingUrl, viaLink)
  {
    var u = new URL (listingUrl);
    if (!/^https?:$/.test (u.protocol))
      return;
    /* Order matters: the harvester must be listening before the
       sheet connects to it, and the host armed before any frame
       is loaded.  */
    await ensureHarvesterHost ();
    await arm (tabId, u.hostname);
    await ext.scripting.executeScript ({ target: { tabId: tabId }, files: SHEET_FILES });
    await ext.scripting.executeScript ({
      target: { tabId: tabId },
      func: function (opts) { window.__mmkrOpenSheet (opts); },
      args: [{ listingUrl: listingUrl, viaLink: viaLink }]
    });
  }

  /* ------------------------------------------------------------ */
  /* Dismissal.                                                   */
  /* ------------------------------------------------------------ */

  ext.runtime.onMessage.addListener (function (msg, sender, sendResponse) {
    if (!msg || msg.type !== "mmkr-sheet-closed" || !sender.tab)
      return false;
    disarm (sender.tab.id).then (function () { sendResponse ({ ok: true }); },
                                 function () { sendResponse ({ ok: false }); });
    return true;  /* Response will be sent asynchronously.  */
  });

  ext.tabs.onRemoved.addListener (function (tabId) {
    disarm (tabId);
  });

  /* A navigation in the tab destroys the sheet with the page; release
     the claim.  Fragment-only changes do not unload the page.  */
  ext.tabs.onUpdated.addListener (function (tabId, change) {
    if (change.status === "loading" && change.url !== undefined)
      readArmed ().then (function (t) {
        if (t[String (tabId)])
          disarm (tabId);
      });
  });

  /* Exposed for the automated end-to-end test, which cannot click a
     context menu in a headless browser.  Harmless in ordinary use.  */
  globalThis.__mmkrSummon = summon;
}) ();
