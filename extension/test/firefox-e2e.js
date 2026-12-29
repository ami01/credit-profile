// End-to-end check of the Firefox build in a real, headless Firefox (online: live PLOS, Crossref, Europe PMC).
//   python3 extension/build.py && node extension/test/firefox-e2e.js /path/to/firefox
// Not part of the offline tests. Driven over WebDriver BiDi (Firefox 138+; Node 22+ for WebSocket).
// Test-only changes go to a temporary copy of extension/dist/firefox: host access to the article site stands in
// for the click that grants activeTab, and a background script opens each article and then the popup as a tab
// for it (BiDi cannot open extension pages itself).
const { spawn } = require("child_process"); const fs = require("fs"), os = require("os"), path = require("path");
const FIREFOX = process.argv[2];
if (!FIREFOX) { console.error("usage: node extension/test/firefox-e2e.js /path/to/firefox"); process.exit(2); }
const UUID = "6f0e6d2e-1c1a-4c55-9f3e-0c7d2a4b9e11", ID = "credit-profile@ami01.github.io", PORT = 9461;
// [name, address of the tab, source the popup must report, papers Collect adds]
const CASES = [["page", "https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0321637", "page", 1],   // roles listed per author (eLife refuses automated browsers)
               // DOI in the address only
               ["crossref", "https://api.crossref.org/works/10.7554/elife.106976.3", "crossref", 1],
               ["europepmc", "https://api.crossref.org/works/10.1371/journal.pone.0267212", "europepmc", 1]];   // no Crossref roles
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cp-ff-")), EXT = path.join(tmp, "ext"), PROFILE = path.join(tmp, "profile");
fs.cpSync(path.join(__dirname, "..", "dist", "firefox"), EXT, { recursive: true });
const man = JSON.parse(fs.readFileSync(path.join(EXT, "manifest.json")));
man.host_permissions.push("https://journals.plos.org/*"); man.background = { scripts: ["test-open.js"] };
fs.writeFileSync(path.join(EXT, "manifest.json"), JSON.stringify(man));
fs.writeFileSync(path.join(EXT, "test-open.js"), `browser.runtime.onMessage.addListener(async (m) => {
  const page = await browser.tabs.create({ url: m.url });
  await new Promise((r) => { const f = (id, info) => { if (id === page.id && info.status === "complete") { browser.tabs.onUpdated.removeListener(f); r(); } }; browser.tabs.onUpdated.addListener(f); });
  await new Promise((r) => setTimeout(r, 2000));
  await browser.tabs.create({ url: "popup.html?url=" + encodeURIComponent(m.url) + "&t=" + m.name });
});
browser.tabs.create({ url: "test-start.html" });`);
fs.writeFileSync(path.join(EXT, "test-start.html"), "<!doctype html><title>start</title>");
fs.mkdirSync(PROFILE);
fs.writeFileSync(path.join(PROFILE, "user.js"), [
  `user_pref("extensions.webextensions.uuids", ${JSON.stringify(JSON.stringify({ [ID]: UUID }))});`,
  `user_pref("browser.shell.checkDefaultBrowser", false);`, `user_pref("browser.aboutwelcome.enabled", false);`,
  `user_pref("datareporting.policy.dataSubmissionEnabled", false);`, `user_pref("toolkit.telemetry.enabled", false);`,
  `user_pref("browser.startup.homepage_override.mstone", "ignore");`,
].join("\n"));
// system access: reading the popup page (a privileged context) from the test
const proc = spawn(FIREFOX, ["--headless", `--remote-debugging-port=${PORT}`, "-remote-allow-system-access", "--profile", PROFILE, "--no-remote", "about:blank"],
  { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1" } });
let log = ""; proc.stderr.on("data", (d) => (log += d));
const done = (code) => { proc.kill(); setTimeout(() => { fs.rmSync(tmp, { recursive: true, force: true }); process.exit(code); }, 500); };

(async () => {
  let ws;
  for (let i = 0; i < 100 && !ws; i++) {
    await sleep(300);
    if (!log.includes("WebDriver BiDi listening")) continue;
    ws = new WebSocket(`ws://127.0.0.1:${PORT}/session`); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  }
  if (!ws) throw new Error("Firefox did not start:\n" + log.slice(-800));
  let n = 0; const pend = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => { const id = ++n; pend.set(id, (d) => d.type === "error" ? rej(new Error(method + ": " + d.error + " " + d.message)) : res(d.result)); ws.send(JSON.stringify({ id, method, params })); });
  const evalIn = async (ctx, expr) => (await send("script.evaluate", { expression: expr, target: { context: ctx }, awaitPromise: true, resultOwnership: "none" })).result.value;
  const find = async (re) => { for (let i = 0; i < 120; i++) { const t = (await send("browsingContext.getTree", {})).contexts.find((c) => re.test(c.url)); if (t) return t.context; await sleep(250); } throw new Error("no tab " + re); };

  await send("session.new", { capabilities: {} });
  await send("webExtension.install", { extensionData: { type: "path", path: EXT } });
  const start = await find(/test-start\.html/);
  let failed = 0;
  for (const [name, url, want, adds] of CASES) {
    await evalIn(start, `browser.runtime.sendMessage(${JSON.stringify({ url, name })}).catch(() => 0), 1`);
    const pop = await find(new RegExp("popup\\.html.*t=" + name));
    for (let i = 0; i < 200; i++) {   // Europe PMC full text can take up to a minute
      await sleep(500);
      const txt = (await evalIn(pop, "document.body.innerText")) || "";
      if (!txt.includes("Reading this page") && /Where we looked|went wrong/.test(txt)) break;
    }
    const r = JSON.parse(await evalIn(pop, `(async () => {
      const lis = [...document.querySelectorAll("ol.authors li")], before = ((await browser.storage.local.get("collected")).collected || []).length;
      const b = document.getElementById("collect"); if (!b.disabled) b.click(); await new Promise((r) => setTimeout(r, 400));
      return JSON.stringify({ source: document.querySelector(".source")?.textContent || "", authors: lis.length, withRoles: lis.filter((l) => l.querySelector(".chip")).length,
        where: [...document.querySelectorAll("details li")].map((l) => l.textContent).join(" / "),
        collected: ((await browser.storage.local.get("collected")).collected || []).length - before });
    })()`));
    // the popup's source line, e.g. "Deposited with Crossref by the publisher."
    const got = /article page/.test(r.source) ? "page" : /Crossref/.test(r.source) ? "crossref" : /Europe PMC/.test(r.source) ? "europepmc" : "none";
    const ok = got === want && r.withRoles > 0 && r.withRoles === r.authors && r.collected === adds;
    failed += !ok;
    console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${got} (want ${want}), ${r.withRoles}/${r.authors} authors with roles, collected ${r.collected} (want ${adds})\n     where we looked: ${r.where}`);
  }
  console.log(failed ? `${failed} of ${CASES.length} failed` : `all ${CASES.length} passed`);
  done(failed ? 1 : 0);
})().catch((e) => { console.error(e.message); done(1); });
