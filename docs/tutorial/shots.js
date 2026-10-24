// Screenshots for the tutorial (run by make.py): the live eLife article, the extension's popup on it,
// and the report page's section positions (record.js scrolls to them).
const { launch, sleep } = require("./cdp.js"); const path = require("path"), crypto = require("crypto");
const [CHROME, ROOT, V] = process.argv.slice(2);
const ARTICLE = "https://elifesciences.org/articles/106976";
(async () => {
  const ext = path.join(V, "ext");
  const b = await launch(CHROME, { profile: path.join(V, "prof-shots"), ext, port: 9341 });
  // report page: where each section starts, to check the scroll stops in record.js
  const r = await b.tab("file://" + path.join(ROOT, "web/dist/credit-profile.html"));
  await r.files("#fileInput", [path.join(V, "run/eisen.jsonl")]); await sleep(2500);
  const heads = await r.eval(`[...document.querySelectorAll("#main h2, #main h3")].map((el) => [Math.round(el.getBoundingClientRect().top + scrollY), el.textContent.trim().slice(0, 50)])`);
  console.log("report sections (y, heading):\n" + heads.map((h) => "  " + h.join("  ")).join("\n"));
  // the article, without its cookie banner
  const art = await b.tab(ARTICLE); await sleep(6000);
  await art.eval(`(() => { for (const id of ["CybotCookiebotDialog", "CybotCookiebotDialogBodyUnderlay"]) document.getElementById(id)?.remove(); document.body.style.overflow = "auto"; window.scrollTo(0, 0); return true; })()`);
  await sleep(500); await art.shot(path.join(V, "shots/elife-article.png"), "png");
  // the popup, opened as a tab on that article (an unpacked extension's id is derived from its path)
  const id = [...crypto.createHash("sha256").update(ext).digest("hex").slice(0, 32)].map((c) => "abcdefghijklmnop"[parseInt(c, 16)]).join("");
  const pop = await b.tab(`chrome-extension://${id}/popup.html?url=${encodeURIComponent(ARTICLE)}`, 420, 580);
  let txt = ""; for (let i = 0; i < 60 && (!txt || txt.includes("Reading this page")); i++) { await sleep(500); txt = await pop.eval("document.body.innerText").catch(() => ""); }
  await pop.shot(path.join(V, "shots/popup.png"), "png");
  await pop.eval(`document.querySelector("details").open = true; document.getElementById("out").scrollTop = 1e6;`); await sleep(300);
  await pop.shot(path.join(V, "shots/popup-where.png"), "png");
  console.log("popup:", txt.split("\n").slice(0, 4).join(" | "));
  b.close(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
