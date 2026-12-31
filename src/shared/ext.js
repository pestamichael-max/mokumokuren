/* ext.js -- Browser-namespace reconciliation for Mokumokuren.

   Copyright (C) 2026 Griswold & Hamilton.
   Project designation: GH-MOKUMOKUREN-001.

   PURPOSE
   -------
   Gecko-lineage browsers (LibreWolf, Firefox) expose the WebExtension
   surface under the global `browser', whose methods return promises;
   Chromium-lineage browsers (Brave) expose it under `chrome', whose
   Manifest V3 methods likewise return promises when no callback is
   supplied.  Every other module of this extension therefore addresses
   a single alias, `MMKR_EXT', and is thereby relieved of any knowledge
   of which lineage it inhabits.

   DESIGN
   ------
   The file is a classic (non-module) script, because content scripts
   injected through `scripting.executeScript' and scripts loaded by a
   background page cannot uniformly consume ES modules in both
   lineages.  It is idempotent: re-injection into a page that already
   holds the alias is harmless.

   A second alias, `MMKR_LINEAGE', records which family was detected,
   so that the few genuinely divergent code paths (the hidden document
   that hosts harvesting frames) may branch on a single, legible
   constant rather than on scattered feature probes.

   SOURCES
   -------
   MDN, "Chrome incompatibilities" (WebExtensions), on the `browser'
   versus `chrome' namespaces.
   Chrome for Developers, "Manifest V3: Promises".  */

/* `var' rather than `const' so that a second injection into the same
   isolated world rebinds rather than throws a redeclaration error.  */
var MMKR_EXT = (typeof globalThis.browser !== "undefined"
                && globalThis.browser.runtime)
  ? globalThis.browser
  : globalThis.chrome;

/* Gecko alone ships `runtime.getBrowserInfo'; its presence is the
   least ambiguous lineage test available to every script context.  */
var MMKR_LINEAGE = (MMKR_EXT && MMKR_EXT.runtime
                    && typeof MMKR_EXT.runtime.getBrowserInfo === "function")
  ? "gecko"
  : "chromium";
