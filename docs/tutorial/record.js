// Records the tutorial (run by make.py): virtual time at 25 fps, a frame is saved only when the screen changes.
const { launch, sleep } = require("./cdp.js"); const fs = require("fs"), path = require("path");
// V: shared work files (run/, shots/, stage/); W: this voice's (narration.json with sentence timings, frames)
const [CHROME, ROOT, V, W] = process.argv.slice(2), [LEAD, TAIL] = process.argv.slice(6).map(Number);
const FPS = 25, DT = 1 / FPS;
const narr = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(W, "narration.json"))).map((n) => [n.id, n]));
const T = (f) => fs.readFileSync(path.join(V, "run", f), "utf8").replace(/\n+$/, "").split("\n");
const frames = []; let fileNo = 0;
fs.rmSync(path.join(W, "frames"), { recursive: true, force: true }); fs.mkdirSync(path.join(W, "frames"));

// captions change exactly when a sentence starts (make.py's voice step records each sentence's start)
const sentences = (id) => narr[id].sentences.map((s) => ({ at: LEAD + s.at, s: s.text }));
// a cue inside a sentence: its start, plus its share of the sentence's length
const at = (id, words) => {
  const s = narr[id].sentences.find((x) => x.text.includes(words)); if (!s) throw new Error(words);
  return LEAD + s.at + s.dur * s.text.indexOf(words) / s.text.length;
};

async function record(tab, id, D, frameAt, setCap) {
  const caps = sentences(id); let lastKey = null;
  console.log(`scene ${id}: ${D.toFixed(1)}s`);
  for (let i = 0; i * DT < D - 1e-9; i++) {
    const t = i * DT, ci = caps.filter((c) => t >= c.at).length - 1, cap = ci >= 0 ? caps[ci].s : "";
    const key = (await frameAt(t)) + "|" + ci;
    if (key !== lastKey) {
      await setCap(cap);
      const f = path.join(W, "frames", String(++fileNo).padStart(5, "0") + ".jpg");
      await tab.shot(f); frames.push({ f, d: DT }); lastKey = key;
    } else frames[frames.length - 1].d += DT;
  }
  return D;
}

(async () => {
  const b = await launch(CHROME, { profile: path.join(W, "prof-rec"), port: 9343 });
  const stage = await b.tab("file://" + path.join(V, "stage", "stage.html"));
  // caption bar drawn into whatever page is on screen
  const CAP_CSS = { position: "fixed", left: "0", right: "0", bottom: "0", minHeight: "76px", padding: "14px 120px", background: "rgba(12,14,18,.86)",
    color: "#fff", font: "500 21px/1.4 system-ui, -apple-system, sans-serif", textAlign: "center", alignItems: "center", justifyContent: "center", zIndex: "99999" };
  const cap = (tab) => (text) => tab.eval(`(() => {
      let c = document.getElementById("__cap");
      if (!c) { c = document.createElement("div"); c.id = "__cap"; Object.assign(c.style, ${JSON.stringify(CAP_CSS)}); document.body.append(c); }
      c.textContent = ${JSON.stringify(text)}; c.style.display = ${JSON.stringify(text ? "flex" : "none")}; return 1; })()`);
  const dur = (id, min = 0) => Math.max(LEAD + narr[id].dur + TAIL, min);
  const timeline = [];

  // 1 title
  await stage.eval(`stage.show("title")`);
  const ch = ["the command line", "the report page", "full texts and offline", "the browser extension"].map((w) => at("title", w));
  timeline.push(await record(stage, "title", dur("title"), (t) => stage.eval(`stage.title(${t}, ${JSON.stringify(ch)})`), cap(stage)));

  // 2 install
  await stage.eval(`stage.show("install")`);
  const ver = T("t_version.txt")[0];
  timeline.push(await record(stage, "install", dur("install"), (t) => stage.eval(`stage.install(${t}, ${JSON.stringify(ver)}, ${at("install", "It is one Python")}, ${at("install", "The report page")})`), cap(stage)));

  // 3 search + fetch
  await stage.eval(`stage.show("terminal")`);
  const cSearch = `credit-profile search "Jonathan A Eisen"`, cFetch = "credit-profile fetch --openalex A5059066311 --limit 80 -o eisen.jsonl";
  const tF = at("fetch", "Then fetch");
  const s3 = [{ cmd: cSearch, at: 0.5 }, { out: T("t_search.txt").slice(0, 4), at: 0.5 + cSearch.length / 28 + 0.5, rate: 30 },
              { cmd: cFetch, at: tF }, { out: T("t_fetch.txt"), at: tF + cFetch.length / 28 + 0.6, rate: 28 },
              { hl: "A5059066311    Jonathan A. Eisen", from: at("fetch", "Here, Jonathan"), to: tF },
              { hl: "roles found for 15", from: at("fetch", "It writes one line"), to: 99 }];
  const end3 = tF + cFetch.length / 28 + 0.6 + T("t_fetch.txt").length / 28 + 1.5;
  timeline.push(await record(stage, "fetch", dur("fetch", end3), (t) => stage.eval(`stage.term(${t}, ${JSON.stringify(s3)}, "credit-profile: search and fetch")`), cap(stage)));

  // 4 profile
  const prof = T("t_profile.txt"); const upto = prof.findIndex((l) => l.startsWith("breadth")) + 1;
  const cProf = "credit-profile profile eisen.jsonl";
  const s4 = [{ cmd: cProf, at: 0.5 }, { out: prof.slice(0, upto), at: 0.5 + cProf.length / 28 + 0.5, rate: 60 },
              { hl: "works: 80", from: at("profile", "Fifteen"), to: at("profile", "For each role") },
              { hl: "Role                         papers", from: at("profile", "For each role"), to: at("profile", "Above one") },
              { hl: "Supervision                      11", from: at("profile", "Supervision stands"), to: 99 }];
  timeline.push(await record(stage, "profile", dur("profile"), (t) => stage.eval(`stage.term(${t}, ${JSON.stringify(s4)}, "credit-profile: profile")`), cap(stage)));

  // 5 report page (real page, real file)
  const rep = await b.tab("file://" + path.join(ROOT, "web/dist/credit-profile.html"));
  await sleep(800);
  const tLoad = at("report", "Add the JSON"), stops = [[at("report", "You get papers"), 600], [at("report", "each role with"), 990], [at("report", "roles over time"), 1520],
    [at("report", "co-authors, team"), 1940], [at("report", "and venues"), 2350], [at("report", "Notices at the top"), 0]];
  let loaded = false;
  const ease = (x) => x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
  const scrollAt = (t) => { let y = 0, from = 0; for (const [s, to] of stops) { if (t < s) break; const p = Math.min(1, (t - s) / 1.2); y = from + (to - from) * ease(p); from = to; } return Math.round(y); };
  timeline.push(await record(rep, "report", dur("report"), async (t) => {
    if (!loaded && t >= tLoad) { await rep.files("#fileInput", [path.join(V, "run", "eisen.jsonl")]); await sleep(2500); loaded = true; }
    const y = scrollAt(t); await rep.eval(`window.scrollTo(0, ${y})`); return loaded + ":" + y;
  }, cap(rep)));
  await rep.s("Page.close").catch(() => {});

  // 6 full texts: a real run on the example data (examples/fulltext/text)
  const cList = "credit-profile fulltext quoc-bao-pham.jsonl", cFill = "credit-profile fulltext quoc-bao-pham.jsonl examples/fulltext/text";
  const ftList = T("t_ft_list.txt").slice(0, 7), ftFill = T("t_ft_fill.txt");
  const tFill = at("fulltext", "Run fulltext with that folder");
  const s6 = [{ cmd: cList, at: 0.5 }, { out: ftList, at: 0.5 + cList.length / 28 + 0.4, rate: 25 },
              { hl: "have no CRediT roles", from: at("fulltext", "lists the works"), to: tFill },
              { cmd: cFill, at: tFill }, { out: ftFill, at: tFill + cFill.length / 28 + 0.5, rate: 12 },
              { hl: "roles (statement)", from: at("fulltext", "Here, four"), to: 99 }];
  timeline.push(await record(stage, "fulltext", dur("fulltext"), (t) => stage.eval(`stage.term(${t}, ${JSON.stringify(s6)}, "credit-profile: fulltext")`), cap(stage)));

  // 6b offline: the local command, then a profile built offline (report page images, names blurred)
  await stage.eval(`stage.show("offline")`);
  const pOff = { over: at("offline", "It keeps one person"), index: at("offline", "This profile was built") };
  timeline.push(await record(stage, "offline", dur("offline"), (t) => stage.eval(`stage.offline(${t}, ${JSON.stringify(pOff)})`), cap(stage)));

  // 7 extension (real screenshots: the live eLife page and the extension's popup on it)
  await stage.eval(`stage.show("extension")`);
  const p7 = { click: at("extension", "click its button"), popup: at("extension", "click its button") + 0.7, where: at("extension", "shows where it looked"), collect: at("extension", "Collect papers") };
  timeline.push(await record(stage, "extension", dur("extension"), (t) => stage.eval(`stage.ext(${t}, ${JSON.stringify(p7)})`), cap(stage)));

  // 8 outro
  await stage.eval(`stage.show("outro")`);
  timeline.push(await record(stage, "outro", dur("outro"), async () => "outro", cap(stage)));

  // concat list for ffmpeg, scene durations for the audio
  const list = frames.map((x) => `file '${x.f}'\nduration ${x.d.toFixed(4)}`).join("\n") + `\nfile '${frames[frames.length - 1].f}'\n`;
  fs.writeFileSync(path.join(W, "frames.txt"), list);
  fs.writeFileSync(path.join(W, "timeline.json"), JSON.stringify(timeline));
  console.log(frames.length, "unique frames,", timeline.reduce((a, b) => a + b, 0).toFixed(1), "s");
  b.close(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
