/* sw.js -- Chromium service-worker entry point for Mokumokuren.

   Copyright (C) 2026 Griswold & Hamilton.
   Project designation: GH-MOKUMOKUREN-001.

   PURPOSE
   -------
   A Manifest V3 service worker is named by a single file in the
   manifest; this file merely gathers the shared namespace shim and
   the controller into that one worker.  The harvester does not run
   here (a service worker has no DOM in which to create frames); it
   runs in the offscreen document instead.  Gecko does not use this
   file at all: its manifest lists the scripts directly.

   SOURCES
   -------
   Chrome for Developers, "Extension service worker basics"
   (importScripts in classic service workers).  */

importScripts ("../shared/ext.js", "controller.js");
