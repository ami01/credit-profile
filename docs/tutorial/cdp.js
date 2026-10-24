// Minimal Chrome DevTools Protocol driver for the tutorial recording (Node 26: fetch + WebSocket built in).
const { spawn } = require("child_process");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function launch(chrome, { port = 9341, profile, ext, width = 1280, height = 720, scale = 1.5 } = {}) {
  const args = ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run",
    "--no-default-browser-check", "--hide-scrollbars", "--force-color-profile=srgb", "about:blank"];
  if (ext) args.push(`--load-extension=${ext}`, `--disable-extensions-except=${ext}`);
  const proc = spawn(chrome, args, { stdio: "ignore" });
  let ver; for (let i = 0; i < 60 && !ver; i++) { try { ver = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); } catch { await sleep(200); } }
  const ws = new WebSocket(ver.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  let n = 0; const pend = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const id = ++n; pend.set(id, (d) => d.error ? rej(new Error(method + ": " + d.error.message)) : res(d.result)); ws.send(JSON.stringify({ id, method, params, sessionId })); });
  async function tab(url = "about:blank", w = width, h = height) {
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const s = (m, p) => send(m, p, sessionId);
    await s("Page.enable"); await s("Runtime.enable");
    await s("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: scale, mobile: false });
    await s("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
    const t = {
      s, targetId,
      async go(u, wait = 1500) { await s("Page.navigate", { url: u }); await sleep(wait); },
      async eval(expr) { const r = await s("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400)); return r.result.value; },
      async shot(file, fmt = "jpeg") { const r = await s("Page.captureScreenshot", { format: fmt, quality: fmt === "jpeg" ? 90 : undefined }); require("fs").writeFileSync(file, Buffer.from(r.data, "base64")); },
      async files(selector, paths) {
        const { root } = await s("DOM.getDocument", {}); const { nodeId } = await s("DOM.querySelector", { nodeId: root.nodeId, selector });
        await s("DOM.setFileInputFiles", { nodeId, files: paths });
      },
    };
    if (url !== "about:blank") await t.go(url);
    return t;
  }
  return { send, tab, close: () => { try { ws.close(); } catch {} proc.kill(); } };
}
module.exports = { launch, sleep };
