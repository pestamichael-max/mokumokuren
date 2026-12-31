# Makefile -- Build, test and package Mokumokuren (GH-MOKUMOKUREN-001).
#
# Copyright (C) 2026 Griswold & Hamilton.
#
# PURPOSE: assemble two unpacked extensions from one source tree --
# build/brave (Chromium lineage) and build/librewolf (Gecko lineage) --
# differing only in their manifest; package them for installation;
# and run the test suite.  Targets follow the GNU Coding Standards,
# section 7.2.6 "Standard Targets for Users": all, check, dist, clean.
#
# SOURCES: GNU Coding Standards, section 7.2 "Makefile Conventions".

SHELL = /bin/sh
VERSION = 0.1.0
PACKAGE = mokumokuren
NODE = node
ZIP = zip

SOURCES = $(shell find src -type f)

.PHONY: all brave librewolf check check-unit check-e2e dist clean

all: brave librewolf

# Each build directory is the source tree plus the lineage manifest.
brave: build/brave/manifest.json
librewolf: build/librewolf/manifest.json

build/brave/manifest.json: manifests/chromium.json $(SOURCES)
	rm -rf build/brave
	mkdir -p build/brave
	cp -R src build/brave/src
	cp manifests/chromium.json $@

build/librewolf/manifest.json: manifests/gecko.json $(SOURCES)
	rm -rf build/librewolf
	mkdir -p build/librewolf
	cp -R src build/librewolf/src
	cp manifests/gecko.json $@

# Unit tests need only Node; the end-to-end test needs Playwright and
# a Chromium build that accepts --load-extension.
check: check-unit check-e2e

check-unit:
	for f in $(SOURCES); do case $$f in *.js) $(NODE) --check $$f || exit 1;; esac; done
	$(NODE) tests/unit.js

check-e2e: brave
	NODE_PATH="$${NODE_PATH:-$$(npm root -g)}" $(NODE) tests/e2e.mjs

# The .xpi is an ordinary zip with the manifest at its root.
dist: all
	mkdir -p dist
	rm -f dist/$(PACKAGE)-$(VERSION)-brave.zip dist/$(PACKAGE)-$(VERSION)-librewolf.xpi
	cd build/brave && $(ZIP) -qr ../../dist/$(PACKAGE)-$(VERSION)-brave.zip .
	cd build/librewolf && $(ZIP) -qr ../../dist/$(PACKAGE)-$(VERSION)-librewolf.xpi .

clean:
	rm -rf build dist
