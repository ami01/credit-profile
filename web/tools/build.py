#!/usr/bin/env python3
"""Inline web/report.html and its scripts into one self-contained file you can email,
open from a USB stick, or use with no internet:  python3 web/tools/build.py
-> web/dist/credit-profile.html

With --data, the files are embedded and the report opens already loaded: the same
page and charts whether the data came from an online fetch or offline exports.
  python3 web/tools/build.py --data jane.jsonl -o jane.html
  python3 web/tools/build.py --data refs.ris paper1.xml paper2.xml -o profile.html"""
import argparse, json, os, re
WEB = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
ap.add_argument("--data", nargs="+", default=[], help=".jsonl, .bib, .ris, CSL-JSON, JATS .xml, cohort-*.json")
ap.add_argument("-o", "--output", help="default: web/dist/credit-profile.html")
args = ap.parse_args()

html = open(os.path.join(WEB, "report.html"), encoding="utf-8").read()
block = re.search(r"<!-- build:scripts.*?-->(.*?)<!-- /build:scripts -->", html, re.S)
parts = []
if args.data:   # before the app script, which reads CP_PRELOAD on start
    files = [{"name": os.path.basename(p), "text": open(p, encoding="utf-8").read()} for p in args.data]
    parts.append("<script>var CP_PRELOAD = " + json.dumps(files, ensure_ascii=False).replace("</", "<\\/") + ";</script>")
for src in re.findall(r'<script src="([^"]+)"></script>', block.group(1)):
    js = open(os.path.join(WEB, src), encoding="utf-8").read()
    parts.append(f"<script>/* {src} */\n" + js.replace("</script", "<\\/script") + "\n</script>")
out = html[:block.start()] + "\n".join(parts) + html[block.end():]
path = args.output or os.path.join(WEB, "dist", "credit-profile.html")
os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
open(path, "w", encoding="utf-8").write(out)
print(f"{path}  ({os.path.getsize(path) // 1024} KB" + (f", {len(args.data)} file(s) embedded)" if args.data else ")"))
