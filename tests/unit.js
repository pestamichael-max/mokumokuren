/* unit.js -- Browser-free tests of extract.js's pure functions.

   Copyright (C) 2026 Griswold & Hamilton.
   Project designation: GH-MOKUMOKUREN-001.

   PURPOSE
   -------
   Exercise the price parser, address canonicalizer, pagination
   arithmetic, JSON-LD interpreter and Shopify-feed reader under Node,
   with no browser.  DOM-dependent strata (microdata, visual cards,
   product-page forms) are exercised end to end by e2e.mjs instead.

   The JSON-LD fixtures follow the two variant idioms set out in
   Google Search Central, "Product variant structured data", 2024.

   Run: node tests/unit.js  (exit status 0 on success).  */

"use strict";

const assert = require ("node:assert/strict");
const X = require ("../src/shared/extract.js");

let passed = 0;
/* Run FN as a named test, reporting failure with its name.  */
function test (name, fn)
{
  try
    {
      fn ();
      passed++;
    }
  catch (e)
    {
      console.error ("FAIL: " + name);
      throw e;
    }
}

/* A minimal stand-in for a Document holding only JSON-LD blocks.  */
function ldDoc (...blocks)
{
  const scripts = blocks.map ((b) => ({ textContent: JSON.stringify (b) }));
  return { querySelectorAll: () => scripts };
}

test ("parseAmount: Anglo-American separators", () => {
  assert.equal (X.parseAmount ("$1,234.56"), 1234.56);
  assert.equal (X.parseAmount ("12"), 12);
});

test ("parseAmount: Continental separators", () => {
  assert.equal (X.parseAmount ("1.234,56 €"), 1234.56);
  assert.equal (X.parseAmount ("9,95"), 9.95);
});

test ("priceFromText: an ordinary space does not join numerals", () => {
  assert.equal (X.priceFromText ("Now $19.99 2 colours").min, 19.99);
});

test ("canonicalKey: provenance and variant parameters dropped", () => {
  assert.equal (X.canonicalKey ("https://Shop.com/products/sock/?utm_source=x&variant=3&b=2&a=1#top"),
                "https://shop.com/products/sock?a=1&b=2");
});

test ("isIncrementOf: query-parameter pagination", () => {
  assert.ok (X.isIncrementOf ("https://s.com/c/n?page=3&sort=a", "https://s.com/c/n?sort=a&page=2"));
  assert.ok (X.isIncrementOf ("https://s.com/c/n?page=2", "https://s.com/c/n"));
  assert.ok (!X.isIncrementOf ("https://s.com/c/brushes?page=2", "https://s.com/c/n"));
  assert.ok (!X.isIncrementOf ("https://s.com/c/n?page=4", "https://s.com/c/n?page=2"));
});

test ("isIncrementOf: /page/N path pagination", () => {
  assert.ok (X.isIncrementOf ("https://s.com/shop/page/3/", "https://s.com/shop/page/2/"));
});

test ("JSON-LD: nested ProductGroup groups socks by colour", () => {
  const doc = ldDoc ({
    "@context": "https://schema.org",
    "@type": "ProductGroup",
    "name": "Crew socks",
    "url": "https://s.com/p/crew-socks",
    "productGroupID": "SOCK1",
    "variesBy": ["https://schema.org/color"],
    "hasVariant": [
      { "@type": "Product", "name": "Crew socks red", "color": "Red",
        "offers": { "@type": "Offer", "price": "8.00", "priceCurrency": "USD",
                    "availability": "https://schema.org/InStock" } },
      { "@type": "Product", "name": "Crew socks grey", "color": "Gray",
        "offers": { "@type": "Offer", "price": "8.00", "priceCurrency": "USD",
                    "availability": "https://schema.org/OutOfStock" } },
      { "@type": "Product", "name": "Crew socks polka", "color": "Polka Dot",
        "offers": { "@type": "Offer", "price": "9.50", "priceCurrency": "USD" } }
    ]
  });
  const r = X.extractJsonLd (doc, "https://s.com/c/socks");
  assert.equal (r.length, 1);
  assert.deepEqual (r[0].options, [{ name: "Color", values: ["Red", "Gray", "Polka Dot"] }]);
  assert.equal (r[0].price.min, 8);
  assert.equal (r[0].price.max, 9.5);
  assert.equal (r[0].variants[1].available, false);
  assert.ok (r[0].variantsKnown);
});

test ("JSON-LD: sibling Products joined by isVariantOf", () => {
  const doc = ldDoc ([
    { "@type": "ProductGroup", "@id": "#g", "name": "Coat",
      "variesBy": ["https://schema.org/size"], "hasVariant": [{ "@id": "#s" }, { "@id": "#m" }] },
    { "@type": "Product", "@id": "#s", "isVariantOf": { "@id": "#g" }, "size": "S",
      "offers": { "price": 100, "priceCurrency": "USD" } },
    { "@type": "Product", "@id": "#m", "isVariantOf": { "@id": "#g" }, "size": "M",
      "offers": { "price": 110, "priceCurrency": "USD" } }
  ]);
  const r = X.extractJsonLd (doc, "https://s.com/p/coat");
  assert.equal (r.length, 1);
  assert.deepEqual (r[0].options, [{ name: "Size", values: ["S", "M"] }]);
});

test ("JSON-LD: ItemList of addresses yields stub records", () => {
  const doc = ldDoc ({
    "@type": "ItemList",
    "itemListElement": [
      { "@type": "ListItem", "position": 1, "url": "https://s.com/p/a" },
      { "@type": "ListItem", "position": 2, "url": "https://s.com/p/b?utm_source=z" }
    ]
  });
  const r = X.extractJsonLd (doc, "https://s.com/c/x");
  assert.deepEqual (r.map ((x) => x.key), ["https://s.com/p/a", "https://s.com/p/b"]);
});

test ("JSON-LD: malformed blocks are passed over", () => {
  const doc = { querySelectorAll: () => [{ textContent: "{ not json" }] };
  assert.deepEqual (X.extractJsonLd (doc, "https://s.com/"), []);
});

test ("Shopify feed: Default Title is not an option", () => {
  const r = X.recordsFromShopifyFeed ({ products: [
    { title: "Mug", handle: "mug", options: [{ name: "Title" }],
      variants: [{ title: "Default Title", option1: "Default Title", price: "12.00", available: true }],
      images: [{ src: "//cdn.example/mug.jpg" }] },
    { title: "Socks", handle: "socks", options: [{ name: "Color" }, { name: "Size" }],
      variants: [
        { title: "Red / M", option1: "Red", option2: "M", price: "8.00", available: true },
        { title: "Gray / M", option1: "Gray", option2: "M", price: "8.00", available: false }
      ], images: [] }
  ] }, "https://s.com", "USD");
  assert.deepEqual (r[0].options, []);
  assert.equal (r[0].image, "https://cdn.example/mug.jpg");
  assert.deepEqual (r[1].options, [{ name: "Color", values: ["Red", "Gray"] },
                                   { name: "Size", values: ["M"] }]);
  assert.equal (r[1].url, "https://s.com/products/socks");
});

console.log ("unit: " + passed + " tests passed");
