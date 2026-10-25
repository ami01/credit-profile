#!/usr/bin/env python3
"""Build the browser extension: copies the shared core from web/core next to the popup.
  python3 extension/build.py
-> extension/dist/chrome/  (Chrome, Edge: chrome://extensions -> Developer mode -> Load unpacked)
   extension/dist/firefox/ (Firefox: about:debugging -> This Firefox -> Load Temporary Add-on -> manifest.json)
   extension/dist/credit-profile-{chrome,firefox}.zip (for the stores)"""
import json, os, shutil, zipfile
HERE = os.path.dirname(os.path.abspath(__file__))
CORE = os.path.join(HERE, "..", "web", "core")
FILES = ["popup.html", "popup.css", "popup.js", "lookup.js"]
CORE_FILES = ["util.js", "importers.js", "match.js"]
ICONS = ["icon-16.png", "icon-32.png", "icon-48.png", "icon-128.png"]   # rendered by store/make_assets.py

def build(browser):
    out = os.path.join(HERE, "dist", browser)
    shutil.rmtree(out, ignore_errors=True); os.makedirs(os.path.join(out, "core")); os.makedirs(os.path.join(out, "icons"))
    for f in FILES: shutil.copy(os.path.join(HERE, f), out)
    for f in CORE_FILES: shutil.copy(os.path.join(CORE, f), os.path.join(out, "core"))
    for f in ICONS: shutil.copy(os.path.join(HERE, "icons", f), os.path.join(out, "icons"))
    with open(os.path.join(HERE, "manifest.json"), encoding="utf-8") as f: m = json.load(f)
    if browser == "firefox":   # Firefox needs an id for storage; host access is granted per site by the user
        # Firefox's built-in data consent (140+): the DOI sent to Crossref, Europe PMC and NCBI comes from the page's
        # text or its address, so the add-on declares both kinds
        m["browser_specific_settings"] = {"gecko": {"id": "credit-profile@ami01.github.io", "strict_min_version": "140.0",
                                                    "data_collection_permissions": {"required": ["websiteContent", "browsingActivity"]}}}
    with open(os.path.join(out, "manifest.json"), "w", encoding="utf-8") as f: json.dump(m, f, indent=2)
    z = os.path.join(HERE, "dist", f"credit-profile-{browser}.zip")
    with zipfile.ZipFile(z, "w", zipfile.ZIP_DEFLATED) as zf:
        for dp, _, fs in os.walk(out):
            for f in fs: zf.write(os.path.join(dp, f), os.path.relpath(os.path.join(dp, f), out))
    print(out, "+", os.path.basename(z))

for b in ("chrome", "firefox"): build(b)
