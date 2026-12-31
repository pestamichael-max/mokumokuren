/* e2e.mjs -- End-to-end test of the Chromium (Brave) build.

   Copyright (C) 2026 Griswold & Hamilton.
   Project designation: GH-MOKUMOKUREN-001.

   PURPOSE
   -------
   Load build/brave into a real Chromium under Playwright, serve a
   counterfeit shop from this process, summon the sheet on it, and
   verify the whole chain: offscreen document, header rule, dynamic
   frame-reader registration, pagination, "load more" expansion,
   option enrichment, and -- most important -- that the reader's own
   page is never navigated or scrolled, and that crumpling the sheet
   leaves no trace (no element, no rule, no registration, no hidden
   document).

   THE COUNTERFEIT SHOP
   --------------------
   /c/notebooks   three pages of four DOM-only cards (no structured
                  data), a "Recommended" aside of a different shape
                  that must be excluded, and headers forbidding all
                  framing (X-Frame-Options: DENY; CSP frame-ancestors
                  'none') that the extension must lift for its frames.
   /p/nb-N        even N: JSON-LD ProductGroup varying by colour;
                  odd N: a cart form with a size <select>.
   /c/brushes     a grid built by script, three cards at first and
                  three more behind a "Load more" button, on each of
                  two pages; plus a frame-busting script that tries to
                  seize the top window.

   A context menu cannot be clicked in a headless browser, so the
   test calls the controller's summon function (exposed for exactly
   this purpose) in the service worker.  The sheet's shadow root is
   closed, so it is inspected through the DevTools protocol, whose
   DOM.getDocument with pierce:true descends into closed roots.

   Run: make check-e2e  (exit status 0 on success).  */

import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

/* Loaded through require, which honours NODE_PATH, so that a globally
   installed Playwright serves without a local node_modules.  */
const { chromium } = createRequire (import.meta.url) ("playwright");

const HERE = path.dirname (fileURLToPath (import.meta.url));
const EXT = path.resolve (HERE, "../build/brave");

/* ---------------------------------------------------------------- */
/* The counterfeit shop.                                            */
/* ---------------------------------------------------------------- */

const FORBID = {
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "frame-ancestors 'none'"
};

function page (title, body, head = "")
{
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title}</title>${head}
<style>body{font-family:sans-serif;min-height:3000px} li{display:inline-block;width:200px;margin:8px}
img{width:180px;height:180px;background:#ddd;display:block}</style></head><body>${body}</body></html>`;
}

function img (label)
{
  return `data:image/svg+xml,${encodeURIComponent (
    `<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180"><rect width="180" height="180" fill="#cde"/><text x="20" y="95" font-size="20">${label}</text></svg>`)}`;
}

function notebooks (n)
{
  const items = [1, 2, 3, 4].map ((k) => {
    const i = (n - 1) * 4 + k;
    /* The thumbnail is lazy: a placeholder in src, the real one in
       data-src, as many shops do.  */
    return `<li class="product-card"><a href="/p/nb-${i}"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="/img/nb-${i}.svg" alt="Notebook ${i}"><h3>Notebook ${i}</h3></a><span class="price">$${10 + i}.00</span></li>`;
  }).join ("");
  const next = n < 3 ? `<nav class="pagination"><a href="/c/notebooks?page=${n + 1}">Next</a></nav>` : "";
  const recs = `<aside class="recs"><div class="rec"><a href="/p/brush-x"><img src="/img/x.svg"></a><span>Brush X $3.00</span></div><div class="rec"><a href="/p/brush-y"><img src="/img/y.svg"></a><span>Brush Y $4.00</span></div></aside>`;
  return page (`Notebooks — page ${n}`, `<main><h1>Notebooks</h1><ul class="grid">${items}</ul>${next}</main>${recs}`);
}

function notebookProduct (i)
{
  if (i % 2 === 0)
    {
      const ld = {
        "@context": "https://schema.org", "@type": "ProductGroup",
        name: `Notebook ${i}`, productGroupID: `NB${i}`,
        variesBy: ["https://schema.org/color"],
        hasVariant: ["Red", "Gray", "Polka Dot"].map ((c, j) => ({
          "@type": "Product", name: `Notebook ${i} ${c}`, color: c,
          offers: { "@type": "Offer", price: String (10 + i + j), priceCurrency: "USD",
                    availability: j === 1 ? "https://schema.org/OutOfStock"
                                          : "https://schema.org/InStock" }
        }))
      };
      return page (`Notebook ${i}`, `<h1>Notebook ${i}</h1>`,
                   `<script type="application/ld+json">${JSON.stringify (ld)}</script>`);
    }
  return page (`Notebook ${i}`, `<h1>Notebook ${i}</h1><form action="/cart/add">
<label for="sz">Size</label><select id="sz"><option>Select a size</option><option>A5</option><option>A4</option></select></form>`);
}

function brushes (n)
{
  /* Everything is built by script after a delay; the anchor-free
     shell is all a static fetch would see.  */
  const script = `
if (window.top !== window.self) { try { window.top.location = location.href; } catch (e) {} }
const N = ${n};
function card(i){return '<li class="tile"><a href="/p/brush-'+i+'"><img src="${img ("brush")}" alt=""><h3>Brush '+i+'</h3></a><span class="price">€'+(i+1)+',50</span></li>';}
setTimeout(function(){
  const base=(N-1)*6;
  const ul=document.querySelector('ul');
  ul.innerHTML=[1,2,3].map(k=>card(base+k)).join('');
  const b=document.createElement('button'); b.textContent='Load more';
  b.onclick=function(){ setTimeout(function(){ ul.insertAdjacentHTML('beforeend',[4,5,6].map(k=>card(base+k)).join('')); b.remove(); },300); };
  document.querySelector('main').appendChild(b);
  ${n < 2 ? "document.querySelector('main').insertAdjacentHTML('beforeend','<div class=\"pager\"><a href=\"/c/brushes?page=2\">Next</a></div>');" : ""}
},400);`;
  return page (`Brushes — page ${n}`, `<main><h1>Brushes</h1><ul class="grid"></ul></main><script>${script}</script>`);
}

function serve ()
{
  const server = http.createServer ((req, res) => {
    const u = new URL (req.url, "http://x");
    let m;
    let body;
    let type = "text/html; charset=utf-8";
    if (u.pathname === "/c/notebooks")
      body = notebooks (parseInt (u.searchParams.get ("page") || "1", 10));
    else if ((m = u.pathname.match (/^\/p\/nb-(\d+)$/)))
      body = notebookProduct (parseInt (m[1], 10));
    else if (u.pathname === "/c/brushes")
      body = brushes (parseInt (u.searchParams.get ("page") || "1", 10));
    else if ((m = u.pathname.match (/^\/p\/brush-(\w+)$/)))
      body = page (`Brush ${m[1]}`, `<h1>Brush ${m[1]}</h1>`,
                   `<script type="application/ld+json">${JSON.stringify ({
                     "@type": "Product", name: `Brush ${m[1]}`,
                     offers: { price: "2.50", priceCurrency: "EUR" } })}</script>`);
    else if ((m = u.pathname.match (/^\/img\/(.+)\.svg$/)))
      {
        type = "image/svg+xml";
        body = decodeURIComponent (img (m[1]).split (",")[1]);
      }
    else
      {
        res.writeHead (404);
        res.end ();
        return;
      }
    res.writeHead (200, { "Content-Type": type, ...FORBID });
    res.end (body);
  });
  return new Promise ((resolve) => server.listen (0, "127.0.0.1", () => resolve (server)));
}

/* ---------------------------------------------------------------- */
/* Inspection through the DevTools protocol.                        */
/* ---------------------------------------------------------------- */

/* Text content beneath NODE (a CDP DOM node), shadow roots included.  */
function textOf (node)
{
  if (node.nodeType === 3)
    return node.nodeValue;
  return [...(node.shadowRoots || []), ...(node.children || [])].map (textOf).join (" ");
}

function attr (node, name)
{
  const a = node.attributes || [];
  for (let i = 0; i < a.length; i += 2)
    if (a[i] === name)
      return a[i + 1];
  return null;
}

/* Every element beneath NODE whose class list includes CLS.  */
function byClass (node, cls, out = [])
{
  if ((attr (node, "class") || "").split (/\s+/).includes (cls))
    out.push (node);
  for (const c of [...(node.shadowRoots || []), ...(node.children || []),
                   ...(node.contentDocument ? [node.contentDocument] : [])])
    byClass (c, cls, out);
  return out;
}

async function sheetState (cdp)
{
  const { root } = await cdp.send ("DOM.getDocument", { depth: -1, pierce: true });
  const cards = byClass (root, "card").map ((c) => ({
    href: attr (c, "href"),
    text: textOf (c).replace (/\s+/g, " ").trim ()
  }));
  const status = byClass (root, "status").map (textOf).join ("");
  const foot = byClass (root, "foot").map (textOf).join ("").replace (/\s+/g, " ").trim ();
  return { cards, status, foot };
}

async function waitDone (cdp, label, ms = 240000)
{
  const t0 = Date.now ();
  let s;
  while (Date.now () - t0 < ms)
    {
      s = await sheetState (cdp);
      if (/complete|stopped/.test (s.status))
        return s;
      await new Promise ((r) => setTimeout (r, 1000));
    }
  throw new Error (`${label}: harvest did not finish; last status: ${s && s.status}`);
}

function check (cond, msg)
{
  if (!cond)
    throw new Error ("ASSERTION: " + msg);
  console.log ("  ok - " + msg);
}

/* ---------------------------------------------------------------- */
/* The test.                                                        */
/* ---------------------------------------------------------------- */

const server = await serve ();
const origin = `http://127.0.0.1:${server.address ().port}`;
const ctx = await chromium.launchPersistentContext ("", {
  channel: "chromium",
  headless: true,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`]
});

let failed = false;
try
  {
    const sw = ctx.serviceWorkers ()[0] || await ctx.waitForEvent ("serviceworker");

    async function summon (pageObj, url)
    {
      const tabId = await sw.evaluate (async (u) => {
        const tabs = await chrome.tabs.query ({});
        return tabs.find ((t) => t.url === u).id;
      }, pageObj.url ());
      await sw.evaluate (({ tabId, url }) => globalThis.__mmkrSummon (tabId, url, false),
                         { tabId, url });
    }

    /* --- Notebooks: DOM-only cards, framing forbidden, three pages. */
    console.log ("notebooks:");
    const p1 = await ctx.newPage ();
    await p1.goto (`${origin}/c/notebooks`);
    await p1.evaluate (() => window.scrollTo (0, 300));
    const cdp1 = await ctx.newCDPSession (p1);
    await summon (p1, p1.url ());
    await p1.waitForTimeout (500);
    const early = await sheetState (cdp1);
    check (early.cards.length === 4, `page one shown at once from the live page (${early.cards.length})`);
    const s1 = await waitDone (cdp1, "notebooks");
    await p1.screenshot ({ path: path.join (HERE, "notebooks-sheet.png") });
    check (s1.cards.length === 12, `all twelve notebooks across three pages (${s1.cards.length})`);
    check (!s1.cards.some ((c) => /Brush/.test (c.text)), "the Recommended aside was excluded");
    const nb2 = s1.cards.find ((c) => /Notebook 2\b/.test (c.text));
    check (nb2 && /Red/.test (nb2.text) && /Gray/.test (nb2.text) && /Polka Dot/.test (nb2.text),
           `JSON-LD colour options read (${nb2 && nb2.text})`);
    check (nb2 && /\$12\.00 – \$14\.00/.test (nb2.text), "price range taken from variants");
    const nb3 = s1.cards.find ((c) => /Notebook 3\b/.test (c.text));
    check (nb3 && /A5/.test (nb3.text) && /A4/.test (nb3.text) && !/Select a size/.test (nb3.text),
           `form <select> options read, placeholder dropped (${nb3 && nb3.text})`);
    check (p1.url () === `${origin}/c/notebooks`, "the reader's tab never left page one");
    check (await p1.evaluate (() => window.scrollY) === 300, "the reader's scroll position untouched");

    const armed = await sw.evaluate (async () => ({
      rules: (await chrome.declarativeNetRequest.getSessionRules ()).length,
      scripts: (await chrome.scripting.getRegisteredContentScripts ()).length,
      offscreen: (await chrome.runtime.getContexts ({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length
    }));
    check (armed.rules === 1 && armed.scripts === 1 && armed.offscreen === 1,
           `host armed while the sheet is open (${JSON.stringify (armed)})`);

    await p1.keyboard.press ("Escape");
    await p1.waitForTimeout (800);
    check (await p1.evaluate (() => !document.querySelector ("mmkr-sheet")), "crumpled: no element remains");
    check (await p1.evaluate (() => window.scrollY) === 300, "after crumpling, still at the same place");
    const disarmed = await sw.evaluate (async () => ({
      rules: (await chrome.declarativeNetRequest.getSessionRules ()).length,
      scripts: (await chrome.scripting.getRegisteredContentScripts ()).length,
      offscreen: (await chrome.runtime.getContexts ({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length
    }));
    check (disarmed.rules === 0 && disarmed.scripts === 0 && disarmed.offscreen === 0,
           `crumpled: rule, registration and hidden document all withdrawn (${JSON.stringify (disarmed)})`);

    /* --- Brushes: script-built grid, "load more", frame-busting.   */
    console.log ("brushes:");
    const p2 = await ctx.newPage ();
    await p2.goto (`${origin}/c/brushes`);
    await p2.waitForSelector ("li.tile");
    const cdp2 = await ctx.newCDPSession (p2);
    await summon (p2, p2.url ());
    const s2 = await waitDone (cdp2, "brushes");
    if (s2.foot)
      console.log ("  (sheet footer: " + s2.foot + ")");
    await p2.screenshot ({ path: path.join (HERE, "brushes-sheet.png") });
    check (s2.cards.length === 12, `all twelve brushes, including those behind "Load more" (${s2.cards.length})`);
    check (s2.cards.some ((c) => /€2,50/.test (c.text)), "Continental price kept in the shop's own form");
    check (p2.url () === `${origin}/c/brushes`, "frame-busting script could not seize the reader's tab");
    check (await p2.evaluate (() => document.querySelectorAll ("li.tile").length) === 3,
           "the live page's own \"Load more\" was never pressed");
  }
catch (e)
  {
    failed = true;
    console.error (e);
  }
finally
  {
    await ctx.close ();
    server.close ();
  }
console.log (failed ? "e2e: FAILED" : "e2e: all checks passed");
process.exit (failed ? 1 : 0);
