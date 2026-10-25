/* credit-profile extension popup: read the open article, show each author's CRediT roles,
   and collect papers into a .jsonl for the report page. */
(async function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const SOURCE = { page: "Listed on this article page", crossref: "Deposited with Crossref by the publisher", europepmc: "From the Europe PMC full text" };
  const store = chrome.storage.local;

  // one paper, also when the page and Crossref give different versions' DOIs (eLife '...106976' and '...106976.3')
  const same = (a, b) => !!(a.doi && b.doi && CP.conceptDoi(a.doi) === CP.conceptDoi(b.doi));
  async function collected() { return (await store.get("collected")).collected || []; }
  async function refreshButtons(current) {
    const rows = await collected();
    $("download").textContent = `Download collected (${rows.length})`;
    $("download").disabled = $("clear").disabled = !rows.length;
    if (current) {
      const have = rows.some((r) => same(r, current));
      $("collect").disabled = have || !current.contributors.length;
      $("collect").textContent = have ? "Collected" : "Collect this paper";
    }
  }

  function render(r) {
    const w = r.work, out = $("out");
    $("paper").replaceChildren();
    if (w && w.title) { $("paper").append(h("b", null, w.title)); }
    if (w) $("paper").append(document.createTextNode([w.year, w.venue, w.doi && "doi:" + w.doi].filter(Boolean).map((x) => " · " + x).join("")));
    else $("paper").textContent = r.note || "This does not look like an article page.";
    const fromStatement = w && w.rolesFrom === "statement";
    out.append(h("p", "source" + (r.source ? "" : " none"), r.source
      ? SOURCE[r.source] + (fromStatement ? ", read from the Author contributions statement *" : "") + "."
      : "No CRediT roles found for this paper."));
    if (w && w.authors.length) {
      const ol = h("ol", "authors");
      for (const a of w.authors) {
        const li = h("li"), chips = h("div", "chips");
        li.append(h("span", "name", a.name + (fromStatement && a.roles.length ? " *" : "")));
        for (const s of a.roles) chips.append(h("span", "chip" + (a.degree[s] === "lead" ? " lead" : ""), (CP.ROLES[s] || s) + (a.degree[s] ? ` (${a.degree[s]})` : "")));
        if (!a.roles.length && r.source) chips.append(h("span", "muted small", "no roles listed"));
        li.append(chips); ol.append(li);
      }
      out.append(ol);
    }
    const det = h("details"); det.append(h("summary", null, "Where we looked"));
    const ul = h("ul", "small"); r.tried.forEach((t) => ul.append(h("li", null, `${t.source === "page" ? "This page" : t.source === "crossref" ? "Crossref" : "Europe PMC"}: ${t.outcome}`)));
    det.append(ul);
    if (w && w.statement) { det.append(h("p", "muted small", "Statement: " + w.statement.slice(0, 600))); }
    out.append(det);
  }

  let current = null;
  try {
    // popup.html?url=... reads that tab instead of the active one (the end-to-end test opens the popup as a tab)
    const want = new URLSearchParams(location.search).get("url");
    const [tab] = await chrome.tabs.query(want ? { url: want } : { active: true, currentWindow: true });
    let html = null;
    try {
      const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => document.documentElement.outerHTML });
      html = res && res.result;
    } catch (e) { /* browser pages and the PDF viewer cannot be read; the DOI in the address may still do */ }
    const r = await CP.lookupArticle(html, { url: tab.url || "" });
    render(r);
    if (r.work && r.source) current = CP.workToRow(r.work, r.source);
  } catch (e) {
    $("paper").textContent = "Something went wrong: " + e.message;
  }
  await refreshButtons(current);

  $("collect").onclick = async () => {
    const rows = (await collected()).filter((x) => !same(x, current));
    await store.set({ collected: rows.concat([current]) });
    refreshButtons(current);
  };
  $("download").onclick = async () => {
    const text = (await collected()).map((x) => JSON.stringify(x)).join("\n") + "\n";
    const a = h("a"); a.href = URL.createObjectURL(new Blob([text], { type: "application/x-ndjson" }));
    a.download = "credit-roles-" + new Date().toISOString().slice(0, 10) + ".jsonl";
    document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  };
  $("clear").onclick = async () => { await store.set({ collected: [] }); refreshButtons(current); };
})();
