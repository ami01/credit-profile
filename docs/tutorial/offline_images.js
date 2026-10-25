// Example images of an offline-mode profile (credit-profile local) in the report page, with every person's
// name blurred: the profile's owner, the person picker, co-authors and the papers table.
//   node docs/tutorial/offline_images.js CHROME PROFILE.jsonl OUT_DIR
const { launch, sleep } = require("./cdp.js"); const fs = require("fs"), path = require("path");
const [CHROME, FILE, OUT] = process.argv.slice(2);
const ROOT = path.join(__dirname, "..", "..");
const BLUR = `#whoPanel { filter: blur(16px); } #card-coauthors .body, #papersCard, #notices, .blur-name { filter: blur(9px); }`;
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const b = await launch(CHROME, { profile: path.join(OUT, ".chrome-profile"), port: 9391, width: 1280, height: 900, scale: 2 });
  const t = await b.tab("file://" + path.join(ROOT, "web/dist/credit-profile.html"));
  await t.files("#fileInput", [path.resolve(FILE)]); await sleep(3000);
  await t.eval(`(() => { const s = document.createElement("style"); s.textContent = ${JSON.stringify(BLUR)}; document.head.append(s);
    // a tile line that names someone ("most often: …")
    document.querySelectorAll("#tiles .tile *").forEach((e) => { if (!e.children.length && /most often/i.test(e.textContent)) e.classList.add("blur-name"); });
    return 1; })()`);
  await sleep(500);
  const box = (sel) => t.eval(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();
    return [r.x, r.y + scrollY, r.width, r.height]; })()`);
  const shot = async (name, [x, y, w, h]) => {
    const r = await t.s("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x, y, width: w, height: h, scale: 1 } });
    fs.writeFileSync(path.join(OUT, name), Buffer.from(r.data, "base64")); console.log("  " + path.join(OUT, name));
  };
  const main = await box("#main"), tiles = await box("#tiles");
  await shot("offline-overview.png", [main[0], main[1], main[2], tiles[1] + tiles[3] - main[1] + 16]);   // who, filters, tiles
  for (const id of ["roles", "index", "coauthors"]) await shot(`offline-${id}.png`, await box("#card-" + id));
  fs.rmSync(path.join(OUT, ".chrome-profile"), { recursive: true, force: true });
  b.close(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
