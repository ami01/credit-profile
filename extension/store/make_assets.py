#!/usr/bin/env python3
"""Render the extension's icons and its store images with headless Chrome. The PNGs are committed, so
building the extension needs none of this.

    python3 extension/store/make_assets.py

-> extension/icons/icon-{16,32,48,128}.png        from icon-16.svg (16 px) and icon.svg
   extension/store/images/screenshot-{1,2}.png    1280x800, from the real popup captures in docs/tutorial/build/shots
   extension/store/images/promo-small.png         440x280
Needs Chrome or Chromium (CHROME, or Playwright's Chrome for Testing) and ffmpeg (to drop the alpha
channel, which the Chrome Web Store refuses in screenshots). Run `python3 docs/tutorial/make.py shots` first."""
import glob, os, subprocess, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
EXT = os.path.dirname(HERE)
ROOT = os.path.dirname(EXT)
ICONS = os.path.join(EXT, "icons")
IMAGES = os.path.join(HERE, "images")
SHOTS = os.path.join(ROOT, "docs", "tutorial", "build", "shots")
FONT = "system-ui, -apple-system, 'Segoe UI', sans-serif"


def chrome():
    if os.environ.get("CHROME"):
        return os.environ["CHROME"]
    found = sorted(glob.glob(os.path.expanduser("~/Library/Caches/ms-playwright/chromium-*/chrome-mac*/"
                                                "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing")))
    if not found:
        sys.exit("No Chrome for Testing found: set CHROME to a Chrome or Chromium binary")
    return found[-1]


def render(html, w, h, out, alpha=False):
    with tempfile.NamedTemporaryFile("w", suffix=".html", delete=False) as f:
        f.write(f'<!doctype html><html><head><meta charset="utf-8"><style>html,body{{margin:0;width:{w}px;height:{h}px;overflow:hidden;'
                f'background:{"transparent" if alpha else "#fff"}}}</style></head><body>{html}</body></html>')
    shot = out if alpha else out + ".rgba.png"
    subprocess.run([chrome(), "--headless=new", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1",
                    "--allow-file-access-from-files", f"--default-background-color={'00000000' if alpha else 'ffffffff'}",
                    f"--window-size={w},{h}", f"--screenshot={shot}", "file://" + f.name], check=True, capture_output=True)
    os.unlink(f.name)
    if not alpha:
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", shot, "-pix_fmt", "rgb24", out], check=True)
        os.unlink(shot)
    print("  " + os.path.relpath(out, ROOT))


def icons():
    for size in (16, 32, 48, 128):
        svg = os.path.join(ICONS, "icon-16.svg" if size == 16 else "icon.svg")
        # the store's 128 px icon is 96 px of artwork with 16 px of transparent padding
        art = 96 if size == 128 else size
        render(f'<img src="file://{svg}" style="display:block;margin:{(size - art) // 2}px;width:{art}px;height:{art}px">',
               size, size, os.path.join(ICONS, f"icon-{size}.png"), alpha=True)


def browser(popup, width):
    """The live article in a plain browser frame with the popup open over it, `width` px wide (16:9 page)."""
    k = width / 1200
    return f'''<div style="position:relative;width:{width}px;height:{round(40 * k) + round(width * 9 / 16)}px;border-radius:12px;overflow:hidden;
      box-shadow:0 12px 40px rgba(20,30,60,.25);background:#fff">
      <div style="height:{round(40 * k)}px;background:#eef0f3;border-bottom:1px solid #dde0e4;display:flex;align-items:center;gap:10px;padding:0 12px">
        <div style="flex:1;background:#fff;border-radius:16px;padding:4px 14px;font:{round(14 * k)}px {FONT};color:#3b4048">elifesciences.org/articles/106976</div>
        <img src="file://{ICONS}/icon-32.png" style="width:{round(26 * k)}px;height:{round(26 * k)}px;outline:3px solid #ffd666;outline-offset:2px;border-radius:6px"></div>
      <img src="file://{SHOTS}/elife-article.png" style="display:block;width:100%">
      <img src="file://{SHOTS}/{popup}" style="position:absolute;top:{round(52 * k)}px;right:{round(16 * k)}px;width:{round(420 * k)}px;
        border:1px solid #d0d4da;border-radius:10px;box-shadow:0 12px 40px rgba(0,0,0,.28)"></div>'''


def screenshots():
    os.makedirs(IMAGES, exist_ok=True)
    bg = "background:linear-gradient(180deg,#eef2fb,#dfe6f6)"
    head = f"font:700 34px/1.25 {FONT};color:#16181d;margin:0;letter-spacing:-.01em"
    render(f'''<div style="width:1280px;height:800px;{bg};padding:34px 60px 0;box-sizing:border-box">
      <p style="{head};text-align:center">Who did what on this paper: each author's CRediT roles</p>
      <p style="font:20px {FONT};color:#4b5260;text-align:center;margin:8px 0 26px">Click the button on any article page.</p>
      <div style="display:flex;justify-content:center">{browser("popup.png", 1040)}</div></div>''',
           1280, 800, os.path.join(IMAGES, "screenshot-1.png"))
    li = f"font:21px/1.45 {FONT};color:#2b3038;margin:0 0 18px"
    render(f'''<div style="width:1280px;height:800px;{bg};display:flex;align-items:center;gap:56px;padding:0 70px;box-sizing:border-box">
      <div style="flex:1">
        <p style="{head};margin-bottom:28px">From the article itself, or from open sources</p>
        <p style="{li}"><b>1.</b> Roles listed on the page, or its Author contributions statement</p>
        <p style="{li}"><b>2.</b> Roles the publisher deposited with <b>Crossref</b></p>
        <p style="{li}"><b>3.</b> The open-access full text in <b>Europe PMC</b></p>
        <p style="{li}">"Where we looked" shows what each source said.</p>
        <p style="{li};margin-top:30px">Collect papers as you read and download them for the <span style="white-space:nowrap">credit-profile</span> report page.
        Only the paper's DOI is sent, and only to these sources.</p>
      </div>
      <img src="file://{SHOTS}/popup-where.png" style="width:470px;border:1px solid #d0d4da;border-radius:12px;box-shadow:0 12px 40px rgba(20,30,60,.25)"></div>''',
           1280, 800, os.path.join(IMAGES, "screenshot-2.png"))
    render(f'''<div style="width:440px;height:280px;background:linear-gradient(160deg,#3c6ae2,#2346b3);display:flex;flex-direction:column;
        justify-content:center;padding:0 34px;box-sizing:border-box;color:#fff">
      <div style="display:flex;align-items:center;gap:16px"><img src="file://{ICONS}/icon.svg" style="width:72px;height:72px;margin:-4px;filter:drop-shadow(0 4px 10px rgba(0,0,40,.35))">
        <span style="font:700 34px {FONT};letter-spacing:-.01em">credit-profile</span></div>
      <p style="font:500 21px/1.35 {FONT};margin:20px 0 0;color:#e8eefc">Each author's CRediT roles, for the paper you are reading</p></div>''',
           440, 280, os.path.join(IMAGES, "promo-small.png"))


if __name__ == "__main__":
    for f in ("elife-article.png", "popup.png", "popup-where.png"):
        if not os.path.exists(os.path.join(SHOTS, f)):
            sys.exit(f"missing {os.path.join(SHOTS, f)}: run python3 docs/tutorial/make.py run shots")
    icons(); screenshots()
