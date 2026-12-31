/* extract.js -- Product discernment for Mokumokuren.

   Copyright (C) 2026 Griswold & Hamilton.
   Project designation: GH-MOKUMOKUREN-001.

   PURPOSE
   -------
   Given a Document (the live listing page, or a listing or product
   page rendered within a concealed harvesting frame), recover every
   product it presents as a normalized record -- name, address,
   thumbnail, price, and, where discoverable, the options under which
   the merchant sells it (colour, size, pattern, and so forth) -- and
   determine the address of the following page of the same listing.

   DESIGN
   ------
   Three strata of evidence are consulted, in descending order of
   trustworthiness:

     1. JSON-LD structured data (schema.org `Product', `ProductGroup',
        `ItemList'), which merchants publish for search engines and
        which, being machine-authored, is the least ambiguous record
        of name, price and variant.
     2. Microdata (`itemscope' / `itemprop' attributes bearing the same
        schema.org vocabulary), an older idiom of the same intent.
     3. Visual heuristics over the rendered grid: price-bearing text is
        located; each occurrence is widened to the smallest ancestor
        that also contains an image and a hyperlink (a "card"); cards
        are grouped by structural signature; the most populous group
        is taken to be the product grid.

   The stratum yielding the most products is adopted as primary; the
   others serve only to fill lacunae (a missing thumbnail or price) in
   records already established, matched by canonical address.  They
   are never unioned wholesale, since doing so would admit the
   "customers also bought" carousels that ornament most listings.

   Every function here is pure with respect to the page: nothing is
   clicked, mutated or navigated.  Behaviour that alters a document
   (pressing a "load more" button) belongs to frame-reader.js alone.

   The file is a classic script exposing the namespace
   `MokumokurenExtract'; under Node it is additionally exported as a
   CommonJS module so that `make check' may exercise its pure
   functions without a browser.

   SOURCES
   -------
   schema.org, types Product, ProductGroup (properties hasVariant,
   variesBy, productGroupID), Offer, AggregateOffer, ItemList, ListItem.
   Google Search Central, "Product variant structured data
   (ProductGroup, Product)", 2024, for the two variant-publication
   idioms (nested hasVariant; sibling Products bearing isVariantOf).
   WHATWG HTML Living Standard, section 4.6.6 "Link types", for
   rel="next".  */

var MokumokurenExtract = (function () {
  "use strict";

  /* ------------------------------------------------------------ */
  /* Constants.                                                   */
  /* ------------------------------------------------------------ */

  /* Query parameters that encode the visitor's provenance rather than
     the identity of the thing addressed; two addresses differing only
     in these denote the same product.  `variant' is included because
     several platforms append it to distinguish colourways of one
     product, which this extension deliberately regroups.  */
  var NOISE_PARAMS = /^(utm_\w+|gclid|fbclid|msclkid|mc_[ce]id|_pos|_sid|_ss|_psq|_v|ref|ref_|refsrc|variant|srsltid|pf_rd_\w+|pd_rd_\w+|_gl)$/i;

  /* Query parameters conventionally bearing a page ordinal.  */
  var PAGE_PARAMS = ["page", "p", "pg", "pagenumber", "page_number",
                     "pageindex", "currentpage", "paged"];

  /* A price: a currency mark adjacent to a numeral, on either side.
     The numeral class admits both separator conventions
     (1,234.56 and 1.234,56) and a thin or non-breaking space as a
     grouping mark.  An ordinary space is deliberately excluded, lest
     "$19.99 2 colours" be read as nineteen thousand-odd dollars.  */
  var PRICE_RE = /(?:[$€£¥₹₩₽¢]|US\$|CA\$|A\$|NZ\$|USD|EUR|GBP|CAD|AUD|JPY|CHF|SEK|NOK|DKK|PLN)\s?\d[\d.,\u00a0\u202f]*\d|(?:[$€£¥₹₩₽¢]|US\$|USD|EUR|GBP|CAD|AUD|JPY|CHF|SEK|NOK|DKK|PLN)\s?\d|\d[\d.,\u00a0\u202f]*\s?(?:€|£|kr|zł|Kč|Ft|USD|EUR|GBP|CHF)/;

  /* Placeholder option texts that are prompts, not values.  */
  var OPTION_PLACEHOLDER_RE = /^(select|choose|pick|please select|-+|—+)\b|^\s*$/i;

  /* Texts that denote "advance one page" when standing alone.  */
  var NEXT_TEXT_RE = /^\s*(next|next page|more results|older|›|»|→|>|＞|次へ|次|suivant|weiter|siguiente|avanti)\s*[›»→>]?\s*$/i;

  /* Texts that denote an in-place "reveal more" control.  */
  var LOAD_MORE_RE = /\b(load|show|view|see|display)\s+(more|all)\b|\bmore (products|results|items)\b|もっと見る/i;

  /* ------------------------------------------------------------ */
  /* Address utilities.                                           */
  /* ------------------------------------------------------------ */

  /* Resolve HREF against BASE, returning an absolute string or null
     for anything unusable (javascript:, mailto:, fragment-only).  */
  function absUrl (href, base)
  {
    if (!href || typeof href !== "string")
      return null;
    href = href.trim ();
    if (!href || href.charAt (0) === "#"
        || /^(javascript|mailto|tel|data):/i.test (href))
      return null;
    try
      {
        return new URL (href, base).href;
      }
    catch (e)
      {
        return null;
      }
  }

  /* Reduce URL to the canonical form under which two listings of the
     same product coincide: no fragment, no provenance parameters,
     remaining parameters sorted, no trailing slash on the path.  */
  function canonicalKey (url)
  {
    var u;
    try
      {
        u = new URL (url);
      }
    catch (e)
      {
        return String (url || "");
      }
    u.hash = "";
    var kept = [];
    u.searchParams.forEach (function (v, k) {
      if (!NOISE_PARAMS.test (k))
        kept.push ([k, v]);
    });
    kept.sort (function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0; });
    u.search = "";
    kept.forEach (function (kv) { u.searchParams.append (kv[0], kv[1]); });
    var s = u.origin + u.pathname.replace (/\/+$/, "") + u.search;
    return s.toLowerCase ();
  }

  /* ------------------------------------------------------------ */
  /* Price utilities.                                             */
  /* ------------------------------------------------------------ */

  /* Interpret a numeral that may use either the Anglo-American
     (1,234.56) or the Continental (1.234,56) separator convention.
     The rightmost separator followed by exactly one or two digits is
     taken to be the decimal mark; all others are grouping marks.  */
  function parseAmount (numeral)
  {
    if (numeral === null || numeral === undefined)
      return null;
    if (typeof numeral === "number")
      return isFinite (numeral) ? numeral : null;
    var s = String (numeral).replace (/[   ]/g, "");
    var m = s.match (/\d[\d.,]*/);
    if (!m)
      return null;
    s = m[0];
    var lastSep = Math.max (s.lastIndexOf ("."), s.lastIndexOf (","));
    if (lastSep >= 0 && /^\d{1,2}$/.test (s.slice (lastSep + 1)))
      s = s.slice (0, lastSep).replace (/[.,]/g, "") + "." + s.slice (lastSep + 1);
    else
      s = s.replace (/[.,]/g, "");
    var n = parseFloat (s);
    return isFinite (n) ? n : null;
  }

  /* Render AMOUNT in CURRENCY (an ISO 4217 code, possibly absent) in
     the reader's own locale.  Unknown codes degrade to "12.00 XYZ".  */
  function formatAmount (amount, currency)
  {
    if (amount === null || amount === undefined)
      return null;
    if (currency && /^[A-Z]{3}$/.test (currency))
      {
        try
          {
            return new Intl.NumberFormat (undefined, {
              style: "currency", currency: currency
            }).format (amount);
          }
        catch (e)
          {
            /* Fall through to the unadorned rendering.  */
          }
      }
    return amount.toFixed (2) + (currency ? " " + currency : "");
  }

  /* Build a price record { display, min, max, currency } from a
     list of numeric amounts sharing one currency.  */
  function priceFromAmounts (amounts, currency)
  {
    var nums = amounts.filter (function (a) { return a !== null && isFinite (a); });
    if (!nums.length)
      return null;
    var min = Math.min.apply (null, nums);
    var max = Math.max.apply (null, nums);
    var display = min === max
      ? formatAmount (min, currency)
      : formatAmount (min, currency) + " – " + formatAmount (max, currency);
    return { display: display, min: min, max: max, currency: currency || null };
  }

  /* Build a price record from page text such as "$12.99" or
     "From 9,95 €"; the text is kept verbatim as the display form,
     because the merchant's own rendering is the least surprising.  */
  function priceFromText (text)
  {
    if (!text)
      return null;
    var m = String (text).match (PRICE_RE);
    if (!m)
      return null;
    var display = m[0].replace (/[  ]/g, " ").replace (/\s+/g, " ").trim ();
    var amount = parseAmount (display);
    return { display: display, min: amount, max: amount, currency: null };
  }

  /* ------------------------------------------------------------ */
  /* The normalized product record.                               */
  /* ------------------------------------------------------------ */

  /* Construct a record.  Every producer in this file funnels through
     here so that the gallery may rely upon a single shape:

       key            canonical address (or name+price surrogate)
       url            absolute address of the product page
       name           display name
       image          absolute thumbnail address, or null
       price          { display, min, max, currency } or null
       options        [ { name, values: [ ... ] } ]
       variants       [ { title, price, available } ]
       variantsKnown  true once options have been authoritatively read
       source         which stratum produced the record  */
  function makeRecord (fields)
  {
    var r = {
      key: null,
      url: fields.url || null,
      name: (fields.name || "").replace (/\s+/g, " ").trim () || null,
      image: fields.image || null,
      price: fields.price || null,
      options: fields.options || [],
      variants: fields.variants || [],
      variantsKnown: !!fields.variantsKnown,
      source: fields.source || "unknown"
    };
    r.key = r.url
      ? canonicalKey (r.url)
      : "name:" + (r.name || "").toLowerCase () + "|" + (r.price ? r.price.display : "");
    return r;
  }

  /* Fill the vacant fields of PRIMARY from SECONDARY (same product,
     lesser stratum).  PRIMARY is mutated and returned.  */
  function fillGaps (primary, secondary)
  {
    if (!primary.name && secondary.name)
      primary.name = secondary.name;
    if (!primary.image && secondary.image)
      primary.image = secondary.image;
    if (!primary.price && secondary.price)
      primary.price = secondary.price;
    if (!primary.url && secondary.url)
      primary.url = secondary.url;
    if (!primary.variantsKnown && secondary.variantsKnown)
      {
        primary.options = secondary.options;
        primary.variants = secondary.variants;
        primary.variantsKnown = true;
      }
    else if (!primary.options.length && secondary.options.length)
      primary.options = secondary.options;
    return primary;
  }

  /* Derive the option table [ { name, values } ] from a variant list
     whose members carry an `attrs' map of option name -> value.  */
  function optionsFromVariants (variants)
  {
    var order = [];
    var table = {};
    variants.forEach (function (v) {
      Object.keys (v.attrs || {}).forEach (function (name) {
        if (!table[name])
          {
            table[name] = [];
            order.push (name);
          }
        var val = v.attrs[name];
        if (val && table[name].indexOf (val) < 0)
          table[name].push (val);
      });
    });
    return order.map (function (n) { return { name: n, values: table[n] }; });
  }

  /* ------------------------------------------------------------ */
  /* Stratum 1: JSON-LD.                                          */
  /* ------------------------------------------------------------ */

  /* True when NODE's @type is (or includes) NAME, tolerating the
     prefixed spellings "schema:Product" and "http://schema.org/Product".  */
  function typeIs (node, name)
  {
    if (!node || typeof node !== "object")
      return false;
    var t = node["@type"];
    var list = Array.isArray (t) ? t : [t];
    return list.some (function (x) {
      return typeof x === "string"
        && x.replace (/^.*[/:#]/, "").toLowerCase () === name.toLowerCase ();
    });
  }

  /* First scalar string found in V (which schema.org allows to be a
     string, an array, or an object bearing `name', `url' or `@value').  */
  function scalar (v)
  {
    if (v === null || v === undefined)
      return null;
    if (typeof v === "string" || typeof v === "number")
      return String (v);
    if (Array.isArray (v))
      {
        for (var i = 0; i < v.length; i++)
          {
            var s = scalar (v[i]);
            if (s)
              return s;
          }
        return null;
      }
    if (typeof v === "object")
      return scalar (v.name || v.url || v.contentUrl || v["@value"] || v["@id"]);
    return null;
  }

  /* Gather every object node from every JSON-LD block in DOC,
     flattening arrays and @graph containers.  Malformed blocks, which
     are not rare in the wild, are silently passed over.  */
  function collectJsonLd (doc)
  {
    var out = [];
    var scripts = doc.querySelectorAll ('script[type="application/ld+json"]');
    function visit (n, depth)
    {
      if (!n || typeof n !== "object" || depth > 12)
        return;
      if (Array.isArray (n))
        {
          n.forEach (function (x) { visit (x, depth + 1); });
          return;
        }
      out.push (n);
      if (n["@graph"])
        visit (n["@graph"], depth + 1);
    }
    for (var i = 0; i < scripts.length; i++)
      {
        try
          {
            visit (JSON.parse (scripts[i].textContent), 0);
          }
        catch (e)
          {
            /* Unparseable block; ignore.  */
          }
      }
    return out;
  }

  /* Price record from a schema.org `offers' value, which may be a
     single Offer, an AggregateOffer, or an array of either.  */
  function priceFromOffers (offers)
  {
    if (!offers)
      return null;
    var list = Array.isArray (offers) ? offers : [offers];
    var amounts = [];
    var currency = null;
    list.forEach (function (o) {
      if (!o || typeof o !== "object")
        return;
      currency = currency || o.priceCurrency
        || (o.priceSpecification && o.priceSpecification.priceCurrency) || null;
      if (o.lowPrice !== undefined)
        amounts.push (parseAmount (o.lowPrice));
      if (o.highPrice !== undefined)
        amounts.push (parseAmount (o.highPrice));
      if (o.price !== undefined)
        amounts.push (parseAmount (o.price));
      else if (o.priceSpecification && o.priceSpecification.price !== undefined)
        amounts.push (parseAmount (o.priceSpecification.price));
    });
    return priceFromAmounts (amounts, currency);
  }

  /* Availability of the first offer, as a boolean, or null if
     unstated.  schema.org encodes it as a URL ending "InStock" etc.  */
  function availabilityOf (offers)
  {
    var o = Array.isArray (offers) ? offers[0] : offers;
    if (!o || !o.availability)
      return null;
    return /InStock|LimitedAvailability|OnlineOnly|InStoreOnly|PreOrder|BackOrder/i
      .test (String (o.availability));
  }

  /* The attribute names by which a ProductGroup's variants differ,
     reduced from "https://schema.org/color" to "color".  */
  function variesByNames (group)
  {
    var v = group.variesBy;
    if (!v)
      return [];
    return (Array.isArray (v) ? v : [v]).map (function (x) {
      return String (scalar (x) || "").replace (/^.*[/:#]/, "");
    }).filter (Boolean);
  }

  /* Option map for one variant Product, reading first the declared
     varying properties, then any PropertyValue in additionalProperty.  */
  function variantAttrs (variant, names)
  {
    var attrs = {};
    var standard = names.length ? names
      : ["color", "size", "material", "pattern", "suggestedAge", "suggestedGender"];
    standard.forEach (function (n) {
      var val = scalar (variant[n]);
      if (val)
        attrs[n.charAt (0).toUpperCase () + n.slice (1)] = val;
    });
    var extra = variant.additionalProperty;
    (Array.isArray (extra) ? extra : extra ? [extra] : []).forEach (function (pv) {
      var n = scalar (pv && pv.name);
      var val = scalar (pv && pv.value);
      if (n && val && !attrs[n])
        attrs[n] = val;
    });
    return attrs;
  }

  /* One variant entry { title, price, available, attrs } from a
     schema.org Product that is a member of a group.  */
  function variantFromLd (v, names)
  {
    var attrs = variantAttrs (v, names);
    var title = Object.keys (attrs).map (function (k) { return attrs[k]; }).join (" / ")
      || scalar (v.name) || scalar (v.sku) || "";
    return {
      title: title,
      price: priceFromOffers (v.offers),
      available: availabilityOf (v.offers),
      attrs: attrs
    };
  }

  /* Image address from a schema.org `image' value.  */
  function imageFromLd (img, base)
  {
    return absUrl (scalar (img), base);
  }

  /* Interpret the JSON-LD of DOC.  Returns an array of records.
     Handles: nested ProductGroup/hasVariant; sibling Products joined
     by isVariantOf or inProductGroupWithID; a lone Product whose
     offers are several named Offers; and ItemList enumerations whose
     members may be full Products or bare addresses.  */
  function extractJsonLd (doc, base)
  {
    var nodes = collectJsonLd (doc);
    var records = [];
    var groups = {};          /* group id -> record, for sibling variants */
    var claimed = new Set (); /* variant nodes already folded into groups */

    /* Pass 1: explicit ProductGroups.  */
    nodes.forEach (function (n) {
      if (!typeIs (n, "ProductGroup"))
        return;
      var names = variesByNames (n);
      var members = Array.isArray (n.hasVariant) ? n.hasVariant
        : n.hasVariant ? [n.hasVariant] : [];
      members.forEach (function (m) { claimed.add (m); });
      /* Members that are bare {"@id": ...} references carry nothing
         to read; their substance arrives as sibling nodes in pass 2.  */
      var variants = members.filter (function (m) {
        return m && typeof m === "object" && (m.name || m.offers || m.sku);
      })
        .map (function (m) { return variantFromLd (m, names); });
      var amounts = [];
      variants.forEach (function (v) {
        if (v.price)
          amounts.push (v.price.min, v.price.max);
      });
      var cur = variants.reduce (function (c, v) {
        return c || (v.price && v.price.currency);
      }, null);
      var firstWithImage = members.filter (function (m) { return m && m.image; })[0];
      var rec = makeRecord ({
        url: absUrl (scalar (n.url), base)
          || absUrl (members[0] && scalar (members[0].url), base),
        name: scalar (n.name),
        image: imageFromLd (n.image || (firstWithImage && firstWithImage.image), base),
        price: priceFromAmounts (amounts, cur) || priceFromOffers (n.offers),
        variants: variants,
        options: optionsFromVariants (variants),
        variantsKnown: variants.length > 0,
        source: "json-ld"
      });
      records.push (rec);
      var gid = scalar (n.productGroupID) || scalar (n["@id"]);
      if (gid)
        groups[gid] = { rec: rec, names: names };
    });

    /* Pass 2: Products, including siblings that name their group.  */
    nodes.forEach (function (n) {
      if (!typeIs (n, "Product") || typeIs (n, "ProductGroup") || claimed.has (n))
        return;
      var parentRef = n.isVariantOf
        ? (scalar (n.isVariantOf["@id"]) || scalar (n.isVariantOf.productGroupID))
        : scalar (n.inProductGroupWithID);
      if (parentRef && groups[parentRef])
        {
          var g = groups[parentRef];
          var v = variantFromLd (n, g.names);
          g.rec.variants.push (v);
          g.rec.options = optionsFromVariants (g.rec.variants);
          g.rec.variantsKnown = true;
          if (!g.rec.image)
            g.rec.image = imageFromLd (n.image, base);
          return;
        }
      /* A lone Product whose offers enumerate named alternatives.  */
      var offers = Array.isArray (n.offers) ? n.offers : [];
      var named = offers.filter (function (o) { return o && (o.name || o.sku); });
      var variants = named.length > 1
        ? named.map (function (o) {
            var title = scalar (o.name) || scalar (o.sku);
            return {
              title: title,
              price: priceFromOffers (o),
              available: availabilityOf (o),
              attrs: { Option: title }
            };
          })
        : [];
      records.push (makeRecord ({
        url: absUrl (scalar (n.url), base)
          || absUrl (offers[0] && scalar (offers[0].url), base)
          || absUrl (n.offers && !Array.isArray (n.offers) && scalar (n.offers.url), base),
        name: scalar (n.name),
        image: imageFromLd (n.image, base),
        price: priceFromOffers (n.offers),
        variants: variants,
        options: optionsFromVariants (variants),
        variantsKnown: variants.length > 0,
        source: "json-ld"
      }));
    });

    /* Pass 3: ItemList enumerations (often addresses only).  */
    nodes.forEach (function (n) {
      if (!typeIs (n, "ItemList"))
        return;
      var els = Array.isArray (n.itemListElement) ? n.itemListElement : [];
      els.forEach (function (li) {
        if (!li || typeof li !== "object")
          return;
        var item = li.item !== undefined ? li.item : li;
        if (typeof item === "string")
          {
            records.push (makeRecord ({
              url: absUrl (item, base), name: scalar (li.name), source: "json-ld"
            }));
            return;
          }
        if (typeIs (item, "Product") && nodes.indexOf (item) < 0)
          records.push (makeRecord ({
            url: absUrl (scalar (item.url), base),
            name: scalar (item.name),
            image: imageFromLd (item.image, base),
            price: priceFromOffers (item.offers),
            source: "json-ld"
          }));
        else if (!typeIs (item, "Product") && (li.url || item.url))
          records.push (makeRecord ({
            url: absUrl (scalar (li.url || item.url), base),
            name: scalar (li.name || item.name),
            image: imageFromLd (li.image || item.image, base),
            source: "json-ld"
          }));
      });
    });

    return dedupe (records);
  }

  /* ------------------------------------------------------------ */
  /* Stratum 2: Microdata.                                        */
  /* ------------------------------------------------------------ */

  /* Value of the first descendant of SCOPE bearing itemprop=PROP that
     belongs to SCOPE itself (not to a nested itemscope).  */
  function itemprop (scope, prop)
  {
    var els = scope.querySelectorAll ('[itemprop~="' + prop + '"]');
    for (var i = 0; i < els.length; i++)
      {
        var el = els[i];
        var owner = el.parentElement && el.parentElement.closest ("[itemscope]");
        if (owner !== scope && !(owner && scope.contains (owner)
                                 && /Offer/i.test (owner.getAttribute ("itemtype") || "")))
          continue;
        return el.getAttribute ("content") || el.getAttribute ("href")
          || el.getAttribute ("src") || el.getAttribute ("datetime")
          || el.textContent;
      }
    return null;
  }

  /* Records from schema.org Product microdata in DOC.  */
  function extractMicrodata (doc, base)
  {
    var scopes = doc.querySelectorAll ('[itemscope][itemtype*="schema.org/Product" i]');
    var out = [];
    for (var i = 0; i < scopes.length; i++)
      {
        var s = scopes[i];
        var amount = parseAmount (itemprop (s, "price") || itemprop (s, "lowPrice"));
        var currency = (itemprop (s, "priceCurrency") || "").trim () || null;
        out.push (makeRecord ({
          url: absUrl (itemprop (s, "url"), base),
          name: itemprop (s, "name"),
          image: absUrl (itemprop (s, "image"), base),
          price: priceFromAmounts ([amount], currency),
          source: "microdata"
        }));
      }
    return dedupe (out);
  }

  /* ------------------------------------------------------------ */
  /* Stratum 3: visual heuristics over the rendered grid.         */
  /* ------------------------------------------------------------ */

  /* Best image address within EL, honouring the lazy-loading idioms
     (data-src, data-srcset, <picture><source>) by which merchants
     defer thumbnails, and rejecting inline placeholder pixels.  */
  function imageWithin (el, base)
  {
    var img = el.querySelector ("img");
    if (img)
      {
        var candidates = [
          img.currentSrc,
          img.getAttribute ("data-src"),
          img.getAttribute ("data-original"),
          img.getAttribute ("data-lazy-src"),
          img.getAttribute ("data-lazy"),
          largestFromSrcset (img.getAttribute ("data-srcset")),
          largestFromSrcset (img.getAttribute ("srcset")),
          img.getAttribute ("src")
        ];
        for (var i = 0; i < candidates.length; i++)
          {
            var c = candidates[i];
            if (c && !/^data:/i.test (c))
              {
                var abs = absUrl (c, base);
                if (abs)
                  return abs;
              }
          }
        /* No addressable image: accept an inline one, provided it is
           substantial.  A lazy-loading placeholder (a transparent
           pixel) is a few dozen bytes; a real inline image is more.  */
        var inline = img.currentSrc || img.getAttribute ("src");
        if (inline && /^data:image\//i.test (inline) && inline.length > 300)
          return inline;
      }
    var source = el.querySelector ("picture source[srcset], picture source[data-srcset]");
    if (source)
      {
        var s = largestFromSrcset (source.getAttribute ("srcset")
                                   || source.getAttribute ("data-srcset"));
        if (s)
          return absUrl (s, base);
      }
    var styled = el.querySelector ('[style*="background-image"]');
    if (styled)
      {
        var m = styled.getAttribute ("style").match (/url\((['"]?)(.*?)\1\)/);
        if (m)
          return absUrl (m[2], base);
      }
    return null;
  }

  /* The widest candidate in a srcset attribute value.  */
  function largestFromSrcset (srcset)
  {
    if (!srcset)
      return null;
    var best = null;
    var bestW = -1;
    srcset.split (/,\s+(?=\S)/).forEach (function (part) {
      var bits = part.trim ().split (/\s+/);
      var w = bits[1] ? parseFloat (bits[1]) : 0;
      if (w > bestW)
        {
          bestW = w;
          best = bits[0];
        }
    });
    return best;
  }

  /* True when EL's price is a struck-through former price.  */
  function isStruckPrice (el)
  {
    return !!el.closest ("s, del, strike, [class*=compare i], [class*=was i], "
                         + "[class*=original i], [class*=strike i], [class*=old-price i], "
                         + "[class*=regular-price i], [class*=list-price i]")
      && !el.closest ("[class*=sale i], [class*=current i], [class*=now i]");
  }

  /* Every element in ROOT whose own text contains a price.  */
  function priceElements (root)
  {
    var doc = root.ownerDocument || root;
    var walker = doc.createTreeWalker (root, 4 /* NodeFilter.SHOW_TEXT */, null);
    var out = [];
    var node;
    while ((node = walker.nextNode ()))
      {
        var p = node.parentElement;
        if (!p || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|OPTION)$/.test (p.tagName))
          continue;
        if (PRICE_RE.test (node.nodeValue))
          out.push (p);
      }
    return out;
  }

  /* Structural signature of a card: its tag and first two classes,
     and those of its parent and grandparent.  Cards of one grid share
     a signature; incidental price-bearing blocks seldom do.  */
  function signature (el)
  {
    var parts = [];
    for (var e = el, d = 0; e && d < 3; e = e.parentElement, d++)
      {
        var cls = (typeof e.className === "string" ? e.className : "")
          .split (/\s+/).filter (function (c) {
            /* Drop state and position classes that vary card to card.  */
            return c && !/\d|active|selected|hover|first|last|odd|even|loaded|visible/i.test (c);
          }).slice (0, 2).join (".");
        parts.push (e.tagName + (cls ? "." + cls : ""));
      }
    return parts.join ("<");
  }

  /* Widen the price-bearing element EL to the smallest ancestor that
     also holds an image and a navigable hyperlink.  Returns null if
     none is found within eight generations.  */
  function cardFor (el)
  {
    for (var e = el, d = 0; e && d < 8; e = e.parentElement, d++)
      {
        if (e.tagName === "BODY" || e.tagName === "MAIN")
          return null;
        var hasImg = e.querySelector ("img, picture, [style*=background-image]");
        var hasLink = e.tagName === "A" ? e.getAttribute ("href")
          : e.querySelector ("a[href]:not([href^='#']):not([href^='javascript'])");
        if (hasImg && hasLink)
          return e;
      }
    return null;
  }

  /* Read a single card element into a record.  */
  function recordFromCard (card, base)
  {
    var links = card.tagName === "A" ? [card]
      : Array.prototype.slice.call (card.querySelectorAll ("a[href]"));
    links = links.filter (function (a) { return absUrl (a.getAttribute ("href"), base); });
    /* Prefer the link that wraps the image or a heading: it is the
       product's own, whereas others may lead to a brand or a review.  */
    var link = links.filter (function (a) {
      return a.querySelector ("img, h1, h2, h3, h4, h5, h6, picture");
    })[0] || links[0] || null;

    var nameEl = card.querySelector ("h1, h2, h3, h4, h5, h6, [class*=title i], "
                                     + "[class*=name i], [itemprop=name]");
    var name = nameEl && nameEl.textContent;
    if (!name || PRICE_RE.test (name) && name.length < 24)
      {
        /* Longest link text that is not itself a price.  */
        name = links.map (function (a) { return a.textContent.trim (); })
          .filter (function (t) { return t && !PRICE_RE.test (t); })
          .sort (function (a, b) { return b.length - a.length; })[0] || null;
      }
    if (!name)
      {
        var img = card.querySelector ("img[alt]");
        name = img && img.getAttribute ("alt");
      }

    var prices = priceElements (card);
    var live = prices.filter (function (p) { return !isStruckPrice (p); });
    var priceEl = live[0] || prices[0] || null;

    /* Colour swatches shown on the card itself are an early, partial
       intimation of the options; the product page will supersede them.  */
    var swatches = Array.prototype.slice.call (
      card.querySelectorAll ("[class*=swatch i][title], [class*=swatch i][aria-label], "
                             + "[class*=swatch i] [title], [class*=color i][data-value]"))
      .map (function (s) {
        return (s.getAttribute ("title") || s.getAttribute ("aria-label")
                || s.getAttribute ("data-value") || "").trim ();
      })
      .filter (function (v, i, arr) { return v && arr.indexOf (v) === i; });

    return makeRecord ({
      url: link ? absUrl (link.getAttribute ("href"), base) : null,
      name: name,
      image: imageWithin (card, base),
      price: priceEl ? priceFromText (priceEl.textContent) : null,
      options: swatches.length ? [{ name: "Colour", values: swatches }] : [],
      source: "dom"
    });
  }

  /* Records from the visually dominant product grid of DOC.  */
  function extractDomCards (doc, base)
  {
    var root = doc.querySelector ("main, [role=main], #main, #content") || doc.body;
    if (!root)
      return [];
    var cards = [];
    priceElements (root).forEach (function (p) {
      var c = cardFor (p);
      if (c && cards.indexOf (c) < 0)
        cards.push (c);
    });
    /* Where one candidate contains another, the inner is the true
       card and the outer a row or the grid itself.  */
    cards = cards.filter (function (c) {
      return !cards.some (function (o) { return o !== c && c.contains (o); });
    });
    var bySig = {};
    cards.forEach (function (c) {
      var s = signature (c);
      (bySig[s] = bySig[s] || []).push (c);
    });
    var best = [];
    Object.keys (bySig).forEach (function (s) {
      if (bySig[s].length > best.length)
        best = bySig[s];
    });
    return dedupe (best.map (function (c) { return recordFromCard (c, base); })
                   .filter (function (r) { return r.name || r.url; }));
  }

  /* ------------------------------------------------------------ */
  /* Reconciliation.                                              */
  /* ------------------------------------------------------------ */

  /* Remove duplicate keys, folding later duplicates into the first.  */
  function dedupe (records)
  {
    var seen = {};
    var out = [];
    records.forEach (function (r) {
      if (seen[r.key])
        fillGaps (seen[r.key], r);
      else
        {
          seen[r.key] = r;
          out.push (r);
        }
    });
    return out;
  }

  /* All products presented by a listing document.  The most populous
     stratum is primary; the others only fill gaps by canonical key.  */
  function extractListing (doc, base)
  {
    base = base || doc.baseURI;
    var strata = [
      extractJsonLd (doc, base),
      extractMicrodata (doc, base),
      extractDomCards (doc, base)
    ];
    var primaryIdx = 0;
    strata.forEach (function (s, i) {
      /* Ties favour the earlier, more trustworthy stratum.  */
      if (s.length > strata[primaryIdx].length)
        primaryIdx = i;
    });
    var primary = strata[primaryIdx];
    var index = {};
    primary.forEach (function (r) { index[r.key] = r; });
    strata.forEach (function (s, i) {
      if (i === primaryIdx)
        return;
      s.forEach (function (r) {
        if (index[r.key])
          fillGaps (index[r.key], r);
      });
    });
    return primary;
  }

  /* ------------------------------------------------------------ */
  /* Product pages: options and variants.                         */
  /* ------------------------------------------------------------ */

  /* Visible label text for a form control.  */
  function labelFor (doc, control)
  {
    if (control.id)
      {
        var l = doc.querySelector ('label[for="' + cssEscape (control.id) + '"]');
        if (l && l.textContent.trim ())
          return l.textContent.trim ();
      }
    var wrap = control.closest ("label");
    if (wrap && wrap.textContent.trim ())
      return wrap.textContent.trim ();
    return control.getAttribute ("aria-label") || control.getAttribute ("title")
      || control.getAttribute ("value") || "";
  }

  /* Minimal CSS.escape for environments that lack it.  */
  function cssEscape (s)
  {
    return (typeof CSS !== "undefined" && CSS.escape) ? CSS.escape (s)
      : String (s).replace (/[^a-zA-Z0-9_-]/g, "\\$&");
  }

  /* Human name of an option dimension from a <select>'s context.  */
  function dimensionName (doc, sel)
  {
    var n = labelFor (doc, sel)
      || (sel.closest ("fieldset") && sel.closest ("fieldset").querySelector ("legend")
          && sel.closest ("fieldset").querySelector ("legend").textContent)
      || sel.getAttribute ("name") || "Option";
    n = String (n).replace (/\s+/g, " ").replace (/[:*]\s*$/, "").trim ();
    /* Platform field names such as "options[Color]" yield "Color".  */
    var m = n.match (/\[([^\]]+)\]\s*$/);
    return (m ? m[1] : n).slice (0, 40);
  }

  /* Options read from the purchase form when no structured data
     declares them: <select> menus, radio fieldsets, ARIA radiogroups.  */
  function optionsFromForm (doc)
  {
    var scope = doc.querySelector ("form[action*=cart i], form[action*=basket i], "
                                   + "form[action*=bag i], [class*=product-form i], "
                                   + "[class*=variant i]") || doc;
    var dims = [];
    scope.querySelectorAll ("select").forEach (function (sel) {
      var values = Array.prototype.slice.call (sel.options)
        .filter (function (o) { return !OPTION_PLACEHOLDER_RE.test (o.textContent.trim ()); })
        .map (function (o) { return o.textContent.replace (/\s+/g, " ").trim (); });
      if (values.length > 1 || values.length === 1 && sel.options.length === 1)
        dims.push ({ name: dimensionName (doc, sel), values: values });
    });
    scope.querySelectorAll ("fieldset").forEach (function (fs) {
      var radios = fs.querySelectorAll ("input[type=radio]");
      if (radios.length < 2)
        return;
      var legend = fs.querySelector ("legend");
      var values = Array.prototype.slice.call (radios).map (function (r) {
        return labelFor (doc, r).replace (/\s+/g, " ").trim ();
      }).filter (Boolean);
      dims.push ({
        name: legend ? legend.textContent.replace (/\s+/g, " ").replace (/:.*$/, "").trim ()
          : (radios[0].getAttribute ("name") || "Option"),
        values: values
      });
    });
    scope.querySelectorAll ("[role=radiogroup]").forEach (function (g) {
      if (g.closest ("fieldset"))
        return;
      var values = Array.prototype.slice.call (g.querySelectorAll ("[role=radio]"))
        .map (function (r) {
          return (r.getAttribute ("aria-label") || r.textContent || "").replace (/\s+/g, " ").trim ();
        }).filter (Boolean);
      if (values.length > 1)
        dims.push ({ name: g.getAttribute ("aria-label") || "Option", values: values });
    });
    return dims;
  }

  /* Options, variants, price and image of a single product page.
     Returns a partial record (never null) whose `variantsKnown' is
     true when anything authoritative was found.  */
  function extractProductPage (doc, base)
  {
    base = base || doc.baseURI;
    var ld = extractJsonLd (doc, base);
    var canonical = doc.querySelector ('link[rel="canonical"]');
    var here = canonicalKey (absUrl (canonical && canonical.getAttribute ("href"), base) || base);
    /* The page's own product is the one whose address matches it, or
       failing that the one bearing variants, or failing that the first.  */
    var own = ld.filter (function (r) { return r.key === here; })[0]
      || ld.filter (function (r) { return r.variantsKnown; })[0]
      || ld[0] || null;
    var rec = own || makeRecord ({ url: base, source: "dom" });
    if (!rec.variantsKnown)
      {
        var dims = optionsFromForm (doc);
        if (dims.length)
          {
            rec.options = dims;
            rec.variantsKnown = true;
          }
        else
          /* A product with no option controls is a product with one
             form; that, too, is knowledge.  */
          rec.variantsKnown = true;
      }
    if (!rec.price)
      {
        var meta = doc.querySelector ('meta[property="product:price:amount"], '
                                      + 'meta[property="og:price:amount"]');
        var cur = doc.querySelector ('meta[property="product:price:currency"], '
                                     + 'meta[property="og:price:currency"]');
        if (meta)
          rec.price = priceFromAmounts ([parseAmount (meta.getAttribute ("content"))],
                                        cur && cur.getAttribute ("content"));
      }
    if (!rec.image)
      {
        var og = doc.querySelector ('meta[property="og:image"]');
        rec.image = og ? absUrl (og.getAttribute ("content"), base) : null;
      }
    return rec;
  }

  /* ------------------------------------------------------------ */
  /* Pagination.                                                  */
  /* ------------------------------------------------------------ */

  /* Ordinal of the page CURRENT addresses (1 if unstated), and the
     parameter that carries it.  */
  function pageOrdinal (current)
  {
    var u = new URL (current);
    var found = null;
    u.searchParams.forEach (function (v, k) {
      if (!found && PAGE_PARAMS.indexOf (k.toLowerCase ()) >= 0 && /^\d+$/.test (v))
        found = { param: k, n: parseInt (v, 10) };
    });
    if (found)
      return found;
    var m = u.pathname.match (/\/page\/(\d+)\/?$/i);
    if (m)
      return { param: null, path: true, n: parseInt (m[1], 10) };
    return { param: null, n: 1 };
  }

  /* True when CANDIDATE is CURRENT advanced by exactly one page:
     identical but for a page parameter (or /page/N path segment)
     bearing the next ordinal.  */
  function isIncrementOf (candidate, current)
  {
    var a;
    var b;
    try
      {
        a = new URL (candidate);
        b = new URL (current);
      }
    catch (e)
      {
        return false;
      }
    if (a.origin !== b.origin)
      return false;
    var cur = pageOrdinal (current);
    var cand = pageOrdinal (candidate);
    if (cand.n !== cur.n + 1)
      return false;
    /* Compare all else: strip page markers and compare canonically.  */
    function strip (u)
    {
      var x = new URL (u.href);
      PAGE_PARAMS.forEach (function (p) {
        Array.from (x.searchParams.keys ()).forEach (function (k) {
          if (k.toLowerCase () === p)
            x.searchParams.delete (k);
        });
      });
      x.pathname = x.pathname.replace (/\/page\/\d+\/?$/i, "");
      return canonicalKey (x.href);
    }
    return strip (a) === strip (b);
  }

  /* Address of the page following CURRENT in DOC's listing, or null.
     Consulted in order: rel=next links; next-like controls within a
     pagination container; any hyperlink that is exactly CURRENT with
     its page ordinal advanced by one.  Cross-origin results are
     refused, which keeps the harvest within the shop.  */
  function findNextPage (doc, current)
  {
    current = current || doc.baseURI;
    var origin = new URL (current).origin;
    function ok (href)
    {
      var abs = absUrl (href, current);
      if (!abs)
        return null;
      if (new URL (abs).origin !== origin)
        return null;
      if (canonicalKey (abs) === canonicalKey (current))
        return null;
      return abs;
    }

    var rel = doc.querySelector ('link[rel~="next" i][href], a[rel~="next" i][href]');
    if (rel && ok (rel.getAttribute ("href")))
      return ok (rel.getAttribute ("href"));

    var containers = doc.querySelectorAll ("[class*=paginat i], [class*=pager i], "
                                           + "nav[aria-label*=page i], [aria-label*=paginat i], "
                                           + "[role=navigation]");
    for (var i = 0; i < containers.length; i++)
      {
        var anchors = containers[i].querySelectorAll ("a[href]");
        for (var j = 0; j < anchors.length; j++)
          {
            var a = anchors[j];
            var label = (a.getAttribute ("aria-label") || a.getAttribute ("title")
                         || a.textContent || "").trim ();
            var cls = typeof a.className === "string" ? a.className : "";
            if (NEXT_TEXT_RE.test (label) || /\bnext\b/i.test (cls)
                || /^next( page)?$/i.test (a.getAttribute ("aria-label") || ""))
              {
                var r = ok (a.getAttribute ("href"));
                if (r)
                  return r;
              }
          }
      }

    var all = doc.querySelectorAll ("a[href]");
    for (var k = 0; k < all.length; k++)
      {
        var abs = ok (all[k].getAttribute ("href"));
        if (abs && isIncrementOf (abs, current))
          return abs;
      }
    return null;
  }

  /* True when EL, or an ancestor, is hidden by style or attribute.
     Computed style is consulted rather than layout boxes: Chromium's
     offscreen documents perform no layout, so every element in their
     frames has an empty box, visible or not, whereas style is still
     resolved.  */
  function isHidden (el)
  {
    var view = el.ownerDocument && el.ownerDocument.defaultView;
    for (var e = el; e && e.nodeType === 1; e = e.parentElement)
      {
        if (e.hidden || e.getAttribute ("aria-hidden") === "true")
          return true;
        if (view && view.getComputedStyle)
          {
            var cs = view.getComputedStyle (e);
            if (cs.display === "none" || cs.visibility === "hidden")
              return true;
          }
      }
    return false;
  }

  /* The visible, enabled "load more" control of DOC, or null.  */
  function findLoadMore (doc)
  {
    var els = doc.querySelectorAll ("button, a, [role=button], input[type=button]");
    for (var i = 0; i < els.length; i++)
      {
        var el = els[i];
        var t = (el.textContent || el.value || el.getAttribute ("aria-label") || "").trim ();
        if (!t || t.length > 40 || !LOAD_MORE_RE.test (t))
          continue;
        if (el.disabled || el.getAttribute ("aria-disabled") === "true")
          continue;
        if (isHidden (el))
          continue;
        return el;
      }
    return null;
  }

  /* Heuristic detection of a Shopify storefront, whose collections
     expose a JSON feed with every variant.  The `Shopify' global lives
     in the page's world, invisible to content scripts, so the test
     relies on markup the platform always emits instead.  */
  function isShopify (doc)
  {
    return !!doc.querySelector ('meta[name="shopify-digital-wallet"], '
                                + 'meta[name="shopify-checkout-api-token"], '
                                + 'link[href*="cdn.shopify.com"], '
                                + 'script[src*="cdn.shopify.com"], '
                                + 'link[href*="/cdn/shop/"]');
  }

  /* Records from one page of a Shopify `products.json' feed.  */
  function recordsFromShopifyFeed (json, origin, currency)
  {
    var list = (json && json.products) || [];
    return list.map (function (p) {
      var optNames = (p.options || []).map (function (o) { return o.name; });
      var variants = (p.variants || []).map (function (v) {
        var attrs = {};
        [v.option1, v.option2, v.option3].forEach (function (val, i) {
          /* Shopify names the sole dimension of a simple product
             "Title" with value "Default Title"; that is not an option.  */
          if (val && optNames[i] && !(optNames[i] === "Title" && val === "Default Title"))
            attrs[optNames[i]] = val;
        });
        return {
          title: v.title,
          price: priceFromAmounts ([parseAmount (v.price)], currency),
          available: typeof v.available === "boolean" ? v.available : null,
          attrs: attrs
        };
      });
      var amounts = variants.map (function (v) { return v.price && v.price.min; });
      var img = (p.images && p.images[0] && p.images[0].src) || null;
      return makeRecord ({
        url: origin + "/products/" + p.handle,
        name: p.title,
        image: img ? absUrl (img, origin) : null,
        price: priceFromAmounts (amounts, currency),
        variants: variants,
        options: optionsFromVariants (variants),
        variantsKnown: true,
        source: "shopify"
      });
    });
  }

  return {
    absUrl: absUrl,
    canonicalKey: canonicalKey,
    parseAmount: parseAmount,
    priceFromText: priceFromText,
    priceFromAmounts: priceFromAmounts,
    makeRecord: makeRecord,
    fillGaps: fillGaps,
    extractJsonLd: extractJsonLd,
    extractMicrodata: extractMicrodata,
    extractDomCards: extractDomCards,
    extractListing: extractListing,
    extractProductPage: extractProductPage,
    findNextPage: findNextPage,
    findLoadMore: findLoadMore,
    isIncrementOf: isIncrementOf,
    isShopify: isShopify,
    recordsFromShopifyFeed: recordsFromShopifyFeed
  };
}) ();

if (typeof module !== "undefined" && module.exports)
  module.exports = MokumokurenExtract;
