/* credit-profile report page. State -> filter -> CP.analyze -> render. Offline-first:
   files are read locally; nothing leaves the browser. */
(function () {
  "use strict";
  const { h } = UI, $ = (id) => document.getElementById(id);
  /** replaceChildren that skips null/false (replaceChildren itself would print "null") */
  const fill = (el, ...kids) => el.replaceChildren(...kids.flat().filter((k) => k != null && k !== false));
  // authorship categories in fixed order; "not recorded" shares are neutral grey (missing information, not a category)
  const AUTH_COLOR = { "first-corr": "var(--s1)", first: "var(--s2)", corr: "var(--s3)", coauthor: "var(--s4)", "first-nr": "var(--other)", "coauthor-nr": "var(--unk)" };
  const AUTH = CP.AUTHORSHIP.map(([key, label]) => ({ key, label, color: AUTH_COLOR[key] }));
  const AUTH_FILTER = [["all", "Any authorship"], ["first", "First author"], ["corresponding", "Corresponding author"], ["both", "First & corresponding"], ["coauthor", "Co-author"]];
  const GROUP_COLORS = ["var(--s1)", "var(--s2)", "var(--s3)", "var(--s4)", "var(--s5)"];
  const ROLE_SHORT = { "conceptualization": "Concept", "data-curation": "Data", "formal-analysis": "Analysis", "funding-acquisition": "Funding",
    "investigation": "Investigation", "methodology": "Method", "project-administration": "Admin", "resources": "Resources", "software": "Software",
    "supervision": "Supervision", "validation": "Validation", "visualization": "Visual", "writing-original-draft": "Draft", "writing-review-editing": "Review" };

  const S = {
    works: [], cohorts: [], target: null, owner: null, candidates: [],
    sel: { level: "all" }, threshold: 0.4, years: [null, null], position: "all", rolesOnly: false, showAll: false,
    overrides: new Map(), examples: new Set(), custom: { words: "", topics: new Set(), useWords: true },
    groupBy: "field", colorOf: new Map(), tableView: new Set(), sort: "year",
  };

  /* ================================================================ loading */
  async function addFiles(files) {
    const added = [], errors = [];
    for (const f of files) {
      try {
        const text = await f.text();
        added.push(...ingest(text, f.name));
      } catch (e) { errors.push(f.name + ": " + e.message); }
    }
    finishLoad(added, errors);
  }

  function ingest(text, name) {
    const head = text.trimStart().slice(0, 200);
    if (head.startsWith("{") && /"(_cohort|cpSession)"/.test(text.slice(0, 2000))) {
      const d = JSON.parse(text);
      if (d._cohort) CP.checkFormat("cohort", d.format === undefined ? 0 : d.format);
      else if (d.cpSession) CP.checkFormat("session", d.cpSession);
      if (d._cohort) { S.cohorts = S.cohorts.filter((c) => c._cohort.subfield.id !== d._cohort.subfield.id).concat([d]); return []; }
      if (d.cpSession) { restore(d); return []; }
    }
    const ws = CP.importText(text, name);
    if (ws.author && !S.target) S.target = ws.author;
    return ws;
  }

  function finishLoad(added, errors = []) {
    S.works = CP.mergeWorks(S.works.concat(added));
    S.candidates = CP.authorCandidates(S.works);
    if (!S.target && S.candidates[0]) S.target = { name: S.candidates[0].name, names: S.candidates[0].names, orcid: S.candidates[0].orcid };
    linkTarget();
    assignColors();
    S.loadMsg = (added.length ? `Added ${added.length} record${added.length === 1 ? "" : "s"}. ` : "") + (errors.length ? "Could not read: " + errors.join("; ") : "");
    if (S.works.length) { $("load").classList.add("hidden"); $("main").classList.remove("hidden"); }
    ["btnSave", "btnCsv", "btnPrint"].forEach((b) => ($(b).disabled = !S.works.length));
    renderAll();
  }

  /** Colors follow the entity: fixed from the full (unfiltered) ranking, never repainted by filters. */
  function assignColors() {
    const counts = new Map();
    for (const w of mine()) { const g = groupName(w); if (g !== "Unclassified") counts.set(g, (counts.get(g) || 0) + 1); }
    S.colorOf = new Map([...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([g], i) => [g, GROUP_COLORS[i]]));
  }
  function groupName(w) {
    const s = w.subjects[0];
    if (!s) return "Unclassified";
    const sf = CP.subfield(s.sub);
    return S.groupBy === "subfield" ? sf.name : sf.fieldName;
  }

  /* ================================================================ filtering */
  const found = (w) => w.target != null || !!w.position;
  const mine = () => S.works.filter(found);

  function relevanceOf(w) { return CP.relevance(w, S.selResolved); }

  function resolveSel() {
    const sel = S.sel;
    if (sel.level !== "custom") return (S.selResolved = sel);
    const words = S.custom.words.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);
    const scores = CP.customScores(S.works, { keywords: S.custom.useWords ? words : [], examples: [...S.examples] });
    return (S.selResolved = { level: "custom", topics: S.custom.topics, scores });
  }

  /** -> [reason or null] why a work is out of the current view */
  function why(w) {
    if (!found(w)) return "author not identified on this paper";
    if (w.flag && S.overrides.get(w.key) !== "in") return "set aside: " + w.flag;
    if (S.years[0] && (!w.year || w.year < S.years[0])) return "before year range";
    if (S.years[1] && (!w.year || w.year > S.years[1])) return "after year range";
    if (S.position !== "all" && !CP.authorshipIs(w, S.position)) return "different authorship";
    if (S.rolesOnly && !(w.roles && w.roles.length)) return "no CRediT roles";
    const o = S.overrides.get(w.key);
    if (o === "out") return "excluded by you";
    if (o === "in") return null;
    if (S.sel.level !== "all" && relevanceOf(w) < S.threshold) return "below subject relevance";
    return null;
  }

  /* ================================================================ rendering */
  function renderAll() {
    if (!S.works.length) return;
    resolveSel();
    renderWho(); renderFilters(); renderCustom();
    const inView = S.works.filter((w) => !why(w));
    S.view = inView;
    const R = CP.analyze(inView, { all: S.works, cohorts: S.cohorts, groupBy: S.groupBy });
    S.R = R;
    renderNotices(R); renderTiles(R); renderCharts(R); renderPapers();
  }

  function renderWho() {
    const t = S.target || {}, all = S.works.length, f = mine().length;
    const sel = h("select", { "aria-label": "Whose profile", onchange: (e) => {
      const c = S.candidates[+e.target.value]; if (!c) return;
      setTarget({ name: c.name, names: c.names, orcid: c.orcid });
    } }, h("option", { value: "" }, "Choose a person in these files…"),
      S.candidates.map((c, i) => h("option", { value: i }, `${c.name} — on ${c.papers} paper${c.papers === 1 ? "" : "s"}`)));
    const nameIn = h("input", { type: "text", value: (t.names || [t.name || ""]).join("; "), size: 30, "aria-label": "Name variants" });
    const orcidIn = h("input", { type: "text", value: t.orcid || "", size: 20, placeholder: "0000-0000-0000-0000", "aria-label": "ORCID iD" });
    const apply = h("button", { onclick: () => setTarget({ name: nameIn.value.split(";")[0].trim(), names: nameIn.value.split(";").map((x) => x.trim()).filter(Boolean), orcid: CP.bareOrcid(orcidIn.value) }) }, "Apply");
    const byHow = {};
    for (const w of S.works) byHow[w.targetHow || "none"] = (byHow[w.targetHow || "none"] || 0) + 1;
    fill($("whoPanel"), 
      h("div", { class: "who" },
        h("div", null, h("div", { class: "small muted" }, "Profile of"), h("div", { class: "name" }, t.name || "—"),
          h("div", { class: "small muted" }, t.orcid ? "ORCID " + t.orcid + " · " : "", `found on ${f} of ${all} loaded papers`,
            byHow.orcid ? ` (${byHow.orcid} by ORCID)` : "", byHow.openalex ? ` (${byHow.openalex} as matched in the file)` : "")),
        h("label", { class: "field-label" }, "Pick from the files", sel),
        h("label", { class: "field-label" }, "or type name variants (separate with ;)", nameIn),
        h("label", { class: "field-label" }, "ORCID iD", orcidIn), apply),
      S.loadMsg ? h("div", { class: "small muted", style: { marginTop: "8px" } }, S.loadMsg) : null);
  }

  function setTarget(t) {
    S.target = t; linkTarget(); assignColors(); S.loadMsg = ""; renderAll();
  }
  /** Find the target on each paper, then classify: ambiguous papers are resolved with the author's
      other papers, and on a list that is not one person's only the author's papers count as theirs. */
  function linkTarget() {
    if (S.target) CP.attachTarget(S.works, S.target);
    S.owner = S.target ? CP.ownerShare(S.works) : null;
    CP.classifyAll(S.works, S.owner && S.owner.mixed ? { mine: S.works.filter(found) } : {});
    CP.checkWorks(S.works);
  }

  function renderFilters() {
    const subs = new Map(), fields = new Map();
    for (const w of mine()) if (w.subjects[0]) {
      const sf = CP.subfield(w.subjects[0].sub);
      subs.set(sf.id, [sf.name, (subs.get(sf.id) || [0, 0])[1] + 1]);
      fields.set(sf.field, [sf.fieldName, (fields.get(sf.field) || [0, 0])[1] + 1]);
    }
    const val = S.sel.level === "all" ? "all" : S.sel.level === "custom" ? "custom" : S.sel.level + ":" + S.sel.id;
    const opt = (v, label) => h("option", { value: v, selected: v === val }, label);
    const subject = h("select", { "aria-label": "Subject", onchange: (e) => {
      const v = e.target.value;
      S.sel = v === "all" ? { level: "all" } : v === "custom" ? { level: "custom" } : { level: v.split(":")[0], id: v.split(":")[1] };
      renderAll();
    } }, opt("all", "All subjects"), opt("custom", "Custom subject…"),
      h("optgroup", { label: "Fields" }, [...fields.entries()].sort((a, b) => b[1][1] - a[1][1]).map(([id, [n, c]]) => opt("field:" + id, `${n} (${c})`))),
      h("optgroup", { label: "Subfields" }, [...subs.entries()].sort((a, b) => b[1][1] - a[1][1]).map(([id, [n, c]]) => opt("subfield:" + id, `${n} (${c})`))));
    const rel = h("input", { type: "range", min: 0.1, max: 1, step: 0.05, value: S.threshold, "aria-label": "Minimum subject relevance",
      oninput: (e) => { S.threshold = +e.target.value; relOut.textContent = Math.round(S.threshold * 100) + "%"; schedule(); } });
    const relOut = h("span", { class: "small" }, Math.round(S.threshold * 100) + "%");
    const yr = S.R && S.R.yearRange, allYears = mine().map((w) => w.year).filter(Boolean);
    const yMin = allYears.length ? Math.min(...allYears) : "", yMax = allYears.length ? Math.max(...allYears) : "";
    const y0 = h("input", { type: "number", value: S.years[0] || "", placeholder: yMin, min: 1900, max: 2100, "aria-label": "From year",
      onchange: (e) => { S.years[0] = +e.target.value || null; renderAll(); } });
    const y1 = h("input", { type: "number", value: S.years[1] || "", placeholder: yMax, min: 1900, max: 2100, "aria-label": "To year",
      onchange: (e) => { S.years[1] = +e.target.value || null; renderAll(); } });
    const pos = h("select", { "aria-label": "Authorship", onchange: (e) => { S.position = e.target.value; renderAll(); } },
      AUTH_FILTER.map(([k, l]) => h("option", { value: k, selected: S.position === k }, l)));
    const roles = h("input", { type: "checkbox", checked: S.rolesOnly, onchange: (e) => { S.rolesOnly = e.target.checked; renderAll(); } });
    const reset = h("button", { onclick: () => {
      Object.assign(S, { sel: { level: "all" }, threshold: 0.4, years: [null, null], position: "all", rolesOnly: false }); renderAll();
    } }, "Reset");
    void yr;
    fill($("filters"), 
      h("label", { class: "field-label" }, "Years", h("span", { class: "row", style: { gap: "4px" } }, y0, "–", y1)),
      h("label", { class: "field-label" }, "Subject", subject),
      S.sel.level !== "all" ? h("label", { class: "field-label" }, "Min. relevance", h("span", { class: "row", style: { gap: "6px" } }, rel, relOut)) : null,
      h("label", { class: "field-label" }, "Authorship", pos),
      h("label", { class: "field-label" }, "Role data", h("span", { class: "row", style: { gap: "6px", height: "34px" } }, roles, h("span", null, "only papers with CRediT roles"))),
      reset);
  }

  let timer;
  function schedule() { clearTimeout(timer); timer = setTimeout(renderAll, 120); }

  /* ---------------------------------------------------------------- custom subject builder */
  /** Words -> OpenAlex topics that occur in this author's papers; strong matches pre-ticked. */
  function findTopics(text) {
    S.custom.words = text;
    const ws = text.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);
    const present = new Set(); for (const w of mine()) for (const [id] of w.topics || []) present.add(id);
    S.custom.offer = CP.topicsMatching(ws).filter((t) => present.has(t.id));
    S.custom.topics = new Set(S.custom.offer.filter((t) => t.strong).map((t) => t.id));
  }

  function renderCustom() {
    const p = $("customPanel");
    if (S.sel.level !== "custom") { p.classList.add("hidden"); return; }
    p.classList.remove("hidden");
    const words = h("input", { type: "text", value: S.custom.words, size: 60, placeholder: "e.g. meteorology, monsoon, cyclone, precipitation, aerosol",
      "aria-label": "Describe the subject in words" });
    const find = h("button", { class: "primary", onclick: () => { findTopics(words.value); renderAll(); } }, "Find topics");
    words.addEventListener("keydown", (e) => { if (e.key === "Enter") find.click(); });
    const useWords = h("input", { type: "checkbox", checked: S.custom.useWords, onchange: (e) => { S.custom.useWords = e.target.checked; renderAll(); } });
    const offer = S.custom.offer || [];
    const groups = new Map();
    for (const t of offer) (groups.get(t.sub) || groups.set(t.sub, []).get(t.sub)).push(t);
    const list = h("div", { class: "topics" }, offer.length ? [...groups.entries()].map(([sid, ts]) => {
      const all = ts.every((t) => S.custom.topics.has(t.id));
      return h("div", { class: "grp" },
        h("label", null, h("input", { type: "checkbox", checked: all, onchange: (e) => {
          ts.forEach((t) => (e.target.checked ? S.custom.topics.add(t.id) : S.custom.topics.delete(t.id))); renderAll(); } }),
          " " + CP.subfield(sid).name, h("span", { class: "muted" }, ` · ${CP.subfield(sid).fieldName}`)),
        h("div", { class: "kids" }, ts.map((t) => h("label", null,
          h("input", { type: "checkbox", checked: S.custom.topics.has(t.id), onchange: (e) => {
            e.target.checked ? S.custom.topics.add(t.id) : S.custom.topics.delete(t.id); renderAll(); } }), " " + t.name))));
    }) : h("div", { class: "small muted" }, S.custom.words ? "No OpenAlex topics in this author's papers match those words. Keyword matching and example papers still apply."
      : "Type words that describe the subject and press Find topics."));
    fill(p, 
      h("h3", { style: { margin: "0 0 4px", fontSize: "15px" } }, "Custom subject"),
      h("div", { class: "small muted" }, "Three ways to say what counts, combined: OpenAlex topics found from your words; the words themselves as keywords; and example papers you star (★) in the table below (similar papers score high)."),
      h("div", { class: "row", style: { marginTop: "10px" } }, words, find),
      list,
      h("label", { class: "small row", style: { gap: "6px" } }, useWords, "Also count papers that literally contain these words"),
      h("div", { class: "small muted", style: { marginTop: "4px" } }, `${S.custom.topics.size} topics selected · ${S.examples.size} example paper${S.examples.size === 1 ? "" : "s"} starred`));
  }

  /* ---------------------------------------------------------------- notices, tiles */
  function renderNotices(R) {
    const n = [];
    const lost = S.works.length - mine().length, o = S.owner;
    if (o && o.mixed) n.push(`This does not look like one person's publication list: ${S.target.name} is on ${o.on} of the ${o.of} papers that list authors. A lab's, a journal's or a search's export mixes many people's work. ${o.on === 1 ? `Only the paper with ${S.target.name} on it is counted.` : `Only the ${o.on} papers with ${S.target.name} on them are counted.`} If that is the wrong person, pick another above, or load a list exported from one person's profile (ORCID, Google Scholar, Scopus).`);
    else if (lost) n.push(`${lost} loaded paper${lost === 1 ? "" : "s"} could not be linked to ${S.target ? S.target.name : "the chosen person"} (name not found, or ambiguous). Add name variants or an ORCID above, or check them in the table ("show all").`);
    if (R.unmatched) n.push(`${R.unmatched} paper${R.unmatched === 1 ? " has" : "s have"} CRediT roles, but the author could not be matched among the contributors.`);
    const flagged = mine().filter((w) => w.flag && S.overrides.get(w.key) !== "in").length;
    if (flagged) n.push(`${flagged} record${flagged === 1 ? " is" : "s are"} set aside by data checks (editorial items, or a year that is probably not the publication year). They are listed in the table with the reason; set "Use" to "in" to count one.`);
    const fromText = R.works ? S.view.filter((w) => w.rolesFrom === "statement" && w.roles.length).length : 0;
    if (fromText) n.push(`Roles on ${fromText} paper${fromText === 1 ? " were" : "s were"} read from a free-text "Author contributions" statement, not from structured CRediT metadata. Check them in the table.`);
    if (R.statementOnly) n.push(`${R.statementOnly} paper${R.statementOnly === 1 ? " has" : "s have"} a free-text contribution statement that could not be read as CRediT roles.`);
    fill($("notices"), ...n.map((t) => h("div", { class: "notice" }, t)));
  }

  function tile(lab, val, sub, meter) {
    return h("div", { class: "tile" }, h("div", { class: "lab" }, lab), h("div", { class: "val" }, val), sub ? h("div", { class: "sub" }, sub) : null,
      meter != null ? h("div", { class: "meter", role: "meter", "aria-valuenow": Math.round(meter * 100), "aria-valuemin": 0, "aria-valuemax": 100 },
        h("span", { style: { width: Math.round(meter * 100) + "%" } })) : null);
  }

  /** first / corresponding counts; corresponding only out of the papers where the source records it */
  function authorshipTile(R) {
    const a = R.authorship, first = a["first-corr"] + a.first + a["first-nr"], corr = a["first-corr"] + a.corr;
    return tile("First / corresponding", R.corrRecorded ? `${first} / ${corr}` : `${first} / –`,
      (R.corrRecorded ? `${a["first-corr"]} both · corresponding recorded on ${R.corrRecorded} of ${R.works}` : "corresponding author not recorded in these files")
      + (R.solo ? ` · ${R.solo} solo` : ""));
  }

  function renderTiles(R) {
    const total = mine().length, cov = R.works ? R.covered / R.works : 0;
    const scope = S.sel.level === "all" ? "all subjects" : "this subject";
    const t = [
      tile("Papers in view", String(R.works), `of ${total} by this author · ${scope}`),
      tile("Years active", R.yearRange ? (R.yearRange[0] === R.yearRange[1] ? String(R.yearRange[0]) : R.yearRange[0] + "–" + R.yearRange[1]) : "–",
        R.yearRange ? `${R.yearRange[1] - R.yearRange[0] + 1} years` : ""),
      authorshipTile(R),
      tile("Distinct co-authors", String(R.coauthors.distinct), R.coauthors.top[0] ? "most often: " + R.coauthors.top[0].name : ""),
      tile("With CRediT role data", `${R.covered}`, `${Math.round(cov * 100)}% of papers in view — read this first`, cov),
    ];
    t.push(R.citations ? tile("Citations · h-index", `${UI.fmt(R.citations.total)} · ${R.citations.h}`, `from ${R.citations.papers} papers with counts · ${scope}`)
      : tile("Citations · h-index", "–", "no citation counts in these files (online fetch adds them)"));
    fill($("tiles"), ...t);
  }

  /* ---------------------------------------------------------------- chart cards */
  function card(id, title, desc, draw, table, tools = []) {
    const body = h("div", { class: "body" }), wide = S.tableView.has(id);
    const tbtn = h("button", { "aria-pressed": wide, onclick: () => { wide ? S.tableView.delete(id) : S.tableView.add(id); renderCharts(S.R); } }, wide ? "Chart" : "Table");
    const c = h("section", { class: "card", id: "card-" + id },
      h("header", null, h("div", null, h("h3", null, title), desc ? h("div", { class: "desc" }, desc) : null), h("div", { class: "tools" }, ...tools, table ? tbtn : null)), body);
    requestAnimationFrame(() => {
      if (wide && table) fill(body, UI.table(table[0], table[1]));
      else draw(body);
    });
    return c;
  }
  const empty = (msg) => (el) => fill(el, h("div", { class: "empty" }, msg));

  function renderCharts(R) {
    const cards = [];
    const years = R.perYear.map((y) => y.year);

    // 1. papers per year by subject group
    const groups = R.groupsOrder.map((g) => ({ key: g, label: g, color: S.colorOf.get(g) || (g === "Unclassified" ? "var(--unk)" : "var(--other)") }));
    const gToggle = h("select", { "aria-label": "Group subjects by", style: { padding: "2px 6px", fontSize: "12px" },
      onchange: (e) => { S.groupBy = e.target.value; assignColors(); renderAll(); } },
      h("option", { value: "field", selected: S.groupBy === "field" }, "by field"), h("option", { value: "subfield", selected: S.groupBy === "subfield" }, "by subfield"));
    cards.push(card("years", "Papers per year", "Stacked by subject. Click a year to filter to it.", (el) => {
      if (!years.length) return empty("No publication years in view.")(el);
      fill(el, UI.legend(groups), h("div"));
      UI.columns(el.lastChild, { cats: years, series: groups, value: (i, k) => R.perYear[i].groups[k] || 0,
        onCat: (i) => { S.years = [years[i], years[i]]; renderAll(); } });
    }, [["Year", "Papers", ...groups.map((g) => g.label)], R.perYear.map((y) => [y.year, y.total, ...groups.map((g) => y.groups[g.key] || 0)])], [gToggle]));

    // 2. author position over time
    const ps = AUTH.filter((c) => R.authorship[c.key]);   // only categories that occur: colors stay fixed per category
    cards.push(card("positions", "Authorship over time", "First author usually did the work; the corresponding author answers for the paper. Grey: the source does not say who is corresponding.", (el) => {
      if (!years.length) return empty("No publication years in view.")(el);
      fill(el, UI.legend(ps), h("div"));
      UI.columns(el.lastChild, { cats: years, series: ps, value: (i, k) => R.authorshipPerYear[i][k] || 0 });
    }, [["Year", ...ps.map((p) => p.label)], R.authorshipPerYear.map((y) => [y.year, ...ps.map((p) => y[p.key] || 0)])]));

    // 3. CRediT roles by position
    const order = CP.ROLE_KEYS.slice().sort((a, b) => R.roles[b].papers - R.roles[a].papers);
    const pos3 = AUTH.filter((c) => CP.ROLE_KEYS.some((s) => R.roles[s].by[c.key]));
    cards.push(card("roles", "CRediT roles", R.covered ? `Papers in which the author held each role, of ${R.covered} with role data (${Math.round(100 * R.covered / Math.max(1, R.works))}% of papers in view).` : "",
      R.covered ? (el) => {
        fill(el, UI.legend(pos3), h("div"));
        UI.hbars(el.lastChild, { max: R.covered, series: pos3, valueText: (r) => `${r.total} (${Math.round(100 * r.total / R.covered)}%)`,
          rows: order.map((s) => ({ label: CP.ROLES[s], total: R.roles[s].papers, parts: R.roles[s].by,
            tip: () => [{ value: R.roles[s].papers, label: "papers" }, { value: R.roles[s].fractional.toFixed(1), label: "fractional credit (shared roles split)" }]
              .concat(pos3.filter((p) => R.roles[s].by[p.key]).map((p) => ({ value: R.roles[s].by[p.key], label: p.label, color: p.color }))) })) });
      } : empty("No structured CRediT roles for this author in the papers in view. Add JATS XML files from PubMed Central, or a credit-profile .jsonl (online fetch) to get roles."),
      R.covered ? [["Role", "Papers", "% of covered", "Fractional", ...AUTH.map((c) => c.label)], order.map((s) => { const r = R.roles[s];
        return [CP.ROLES[s], r.papers, Math.round(100 * r.share) + "%", r.fractional.toFixed(1), ...AUTH.map((c) => r.by[c.key])]; })] : null));

    // 4. role index
    const fi = R.field && R.field.indexed ? R.field : null;
    const idxOrder = CP.ROLE_KEYS.slice().sort((a, b) => (R.roles[b].index ?? -1) - (R.roles[a].index ?? -1));
    const idxSeries = [R.indexed && { k: "co", label: "vs. co-authors", color: "var(--s1)", src: R.roles }, fi && { k: "fi", label: "vs. field cohort", color: "var(--s2)", src: fi.roles }].filter(Boolean);
    // what the field index rests on, as the CLI's profile prints it: cohort sizes, papers not compared
    const fieldNote = R.field ? [
      ...R.field.cohorts.map((c) => `Field cohort ${c.subfield.name}: ${c.with_roles} papers with roles, ${c.slots} slots (sample ${c.sampled} of ${c.population.toLocaleString()}${c.pmc_only ? ", PMC only" : ""}, built ${c.built}); ${c.compared} of this author's papers compared${c.ownDropped ? `, ${c.ownDropped} own papers excluded` : ""}.` +
        (c.with_roles < 100 ? " Small cohort: the field index will be noisy." : "")),
      ...Object.entries(R.field.missing).map(([sid, n]) => `Not compared: ${n} paper${n === 1 ? "" : "s"} in ${(sid !== "?" && CP.subfield(sid).name) || "subfield " + sid} (no cohort loaded).`),
      fi ? `Against the field: leadership ${fmtIdx(fi.groups.leadership)}, hands-on ${fmtIdx(fi.groups["hands-on"])}.`
        : `Field index not shown: needs at least ${CP.MIN_PAPERS} compared papers (have ${R.field.compared}).`] : [];
    cards.push(card("index", "Role index", "Observed ÷ expected for the same author position and team size. 1× = typical. Dot = index, line = 95% interval.",
      idxSeries.length ? (el) => {
        const lv = R.baseline.levels;
        fill(el, idxSeries.length > 1 ? UI.legend(idxSeries) : h("div"), h("div"),
          h("div", { class: "small muted", style: { marginTop: "6px" } },
            `Baseline: ${R.baseline.slots} co-author slots from ${R.baseline.coauthors} co-authors; matched on position + team size for ${lv["position+band"]} papers, position only ${lv.position}, pooled ${lv.all}.`,
            lv.all * 2 > R.covered ? " Mostly pooled: the index partly reflects author position, not just behaviour." : "",
            ` Leadership ${fmtIdx(R.groups.leadership)}, hands-on ${fmtIdx(R.groups["hands-on"])}.`),
          ...fieldNote.map((t) => h("div", { class: "small muted", style: { marginTop: "4px" } }, t)));
        UI.dotCI(el.children[1], { rows: idxOrder.map((s) => ({ label: CP.ROLES[s], pts: idxSeries.map((se) => {
          const v = se.src[s]; return { index: v.index, lo: v.lo, hi: v.hi, color: se.color,
            tip: `${se.label} · held ${v.observed}, expected ${v.expected.toFixed(1)} · 95% ${v.lo != null ? v.lo.toFixed(2) + "–" + v.hi.toFixed(2) : "–"}` }; }) })) });
      } : empty((R.covered < CP.MIN_PAPERS ? `Needs at least ${CP.MIN_PAPERS} papers with role data (have ${R.covered}).` : "No co-authors with recorded roles to compare against.") + (fieldNote.length ? " " + fieldNote.join(" ") : "")),
      idxSeries.length ? [["Role", ...idxSeries.flatMap((se) => [se.label + " index", "95% CI", "held", "expected"])],
        idxOrder.map((s) => [CP.ROLES[s], ...idxSeries.flatMap((se) => { const v = se.src[s];
          return [v.index == null ? "–" : v.index.toFixed(2), v.lo == null ? "" : v.lo.toFixed(2) + "–" + v.hi.toFixed(2), v.observed, v.expected.toFixed(1)]; })])] : null));

    // 5. roles over time
    const bins = R.roleBins, active = CP.ROLE_KEYS.filter((s) => R.roles[s].papers);
    cards.push(card("roletime", "Roles over time", "Share of papers with role data in which the author held each role. Darker = more often.",
      bins.length && active.length ? (el) => UI.heatmap(el, { rows: active.map((s) => CP.ROLES[s]), cols: bins, value: (r, c) => bins[c].share[active[r]] })
        : empty("Needs papers with role data."),
      bins.length ? [["Role", ...bins.map((b) => b.label + " (n=" + b.n + ")")], active.map((s) => [CP.ROLES[s], ...bins.map((b) => b.share[s] == null ? "–" : Math.round(100 * b.share[s]) + "%")])] : null));

    // 6. subjects
    const top = R.subfields.slice(0, 12);
    cards.push(card("subjects", "Subjects", "Main subfield of each paper in view. Click a bar to filter to that subfield.", top.length ? (el) =>
      UI.hbars(el, { series: [{ key: "n", label: "Papers", color: "var(--s1)" }], labelW: 200,
        rows: top.map((sf) => ({ label: sf.name, total: sf.n, parts: { n: sf.n }, note: sf.fieldName + " · " + sf.domainName,
          onClick: () => { S.sel = { level: "subfield", id: sf.id }; renderAll(); } })) })
      : empty("No paper could be classified. Titles alone are often too short: abstracts or keywords help."),
      [["Subfield", "Field", "Papers"], R.subfields.map((sf) => [sf.name, sf.fieldName, sf.n]).concat(R.unclassified ? [["Unclassified", "", R.unclassified]] : [])]));

    // 7. collaboration
    cards.push(card("coauthors", "Frequent co-authors", `${R.coauthors.distinct} distinct co-authors in view.`, R.coauthors.top.length ? (el) =>
      UI.hbars(el, { series: [{ key: "n", label: "Papers", color: "var(--s1)" }], rows: R.coauthors.top.map((c) => ({ label: c.name, total: c.n, parts: { n: c.n }, note: "joint papers" })) })
      : empty("No co-authors recorded."), [["Co-author", "Joint papers"], R.coauthors.top.map((c) => [c.name, c.n])]));
    cards.push(card("teams", "Team size", "Number of authors per paper.", (el) =>
      UI.hbars(el, { series: [{ key: "n", label: "Papers", color: "var(--s1)" }], labelW: 90, rows: R.teamSizes.map((t) => ({ label: t.band + " authors", total: t.n, parts: { n: t.n }, note: "papers" })) }),
      [["Authors", "Papers"], R.teamSizes.map((t) => [t.band, t.n])]));

    // every card is always shown, whatever the source: an empty card says what is missing and how to get it
    const oaRows = Object.entries(R.oa || {}).sort((a, b) => b[1] - a[1]);
    cards.push(card("oa", "Open access", "Access status of papers in view.", oaRows.length ? (el) =>
      UI.hbars(el, { series: [{ key: "n", label: "Papers", color: "var(--s1)" }], labelW: 90, rows: oaRows.map(([k, n]) => ({ label: k, total: n, parts: { n }, note: "papers" })) })
      : empty("No open-access status in these files. An online fetch (credit-profile .jsonl) adds it."), oaRows.length ? [["Status", "Papers"], oaRows] : null));
    cards.push(card("venues", "Main venues", "", R.venues.length ? (el) =>
      UI.hbars(el, { series: [{ key: "n", label: "Papers", color: "var(--s1)" }], labelW: 220, rows: R.venues.map((v) => ({ label: v.name, total: v.n, parts: { n: v.n }, note: "papers" })) })
      : empty("No journal or venue names in these files."), R.venues.length ? [["Venue", "Papers"], R.venues.map((v) => [v.name, v.n])] : null));
    fill($("charts"), ...cards);
  }
  const fmtIdx = (g) => (g.index == null ? "–" : `${g.index.toFixed(2)} (${g.lo.toFixed(2)}–${g.hi.toFixed(2)})`);

  /* ---------------------------------------------------------------- papers table */
  function renderPapers() {
    const showRel = S.sel.level !== "all", custom = S.sel.level === "custom";
    let rows = S.showAll ? S.works.slice() : mine();
    const key = { year: (w) => -(w.year || 0), relevance: (w) => -relevanceOf(w), title: (w) => (w.title || "").toLowerCase() }[S.sort];
    rows.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
    const inN = S.view.length;
    const head = ["Use", custom ? "★" : null, "Year", "Title", "Authorship", "Subject", showRel ? "Relevance" : null, "Roles", "Status"].filter((x) => x != null);
    const LIMIT = 600;
    const body = rows.slice(0, LIMIT).map((w) => {
      const reason = why(w), o = S.overrides.get(w.key) || "auto";
      const tri = h("button", { class: "tri " + (o === "auto" ? "" : o), title: "Auto follows the filters; In / Out override them for this paper",
        onclick: () => { const n = { auto: "in", in: "out", out: "auto" }[o]; n === "auto" ? S.overrides.delete(w.key) : S.overrides.set(w.key, n); saveOverrides(); renderAll(); } },
        o === "auto" ? "auto" : o === "in" ? "in" : "out");
      const star = custom ? h("button", { class: "star" + (S.examples.has(w.key) ? " on" : ""), "aria-label": "Use as example paper", "aria-pressed": S.examples.has(w.key),
        onclick: () => { S.examples.has(w.key) ? S.examples.delete(w.key) : S.examples.add(w.key); renderAll(); } }, S.examples.has(w.key) ? "★" : "☆") : null;
      const title = w.doi ? h("a", { href: "https://doi.org/" + w.doi, target: "_blank", rel: "noopener noreferrer" }, w.title || w.doi) : (w.title || "(untitled)");
      const s0 = w.subjects[0];
      const how = { openalex: "OpenAlex label", lexicon: "Matched: " + (s0 && s0.evidence || []).join(", "),
        context: "Weak match (" + (s0 && s0.evidence || []).join(", ") + "), resolved using the author's other papers" };
      const subj = s0 ? h("span", { class: "chip", title: how[s0.how] + (s0.topic ? " · topic: " + s0.topic : "") },
        CP.subfield(s0.sub).name, s0.how === "context" ? " ·" : "") : h("span", { class: "muted", title: "Not enough evidence in title/abstract/keywords" }, "–");
      const rel = relevanceOf(w);
      return h("tr", { class: reason ? "off" : "" }, [
        h("td", null, tri), custom ? h("td", null, star) : null, h("td", null, w.year || "–"),
        h("td", null, title, w.venue ? h("div", { class: "small muted" }, w.venue) : null),
        h("td", { title: w.position ? `author slot: ${w.position}` : "" }, w.position ? CP.AUTHORSHIP_LABEL[CP.authorship(w)] : "–"), h("td", null, subj),
        showRel ? h("td", null, h("span", { class: "relbar" }, h("span", { style: { width: Math.round(rel * 100) + "%" } })), Math.round(rel * 100) + "%") : null,
        h("td", null, (w.roles || []).map((r) => h("span", { class: "chip role", title: CP.ROLES[r] + (w.rolesFrom === "statement" ? " (read from the free-text statement)" : "") },
          ROLE_SHORT[r] + (w.rolesFrom === "statement" ? "*" : "")))),
        h("td", { class: "small muted" }, reason || "in view"),
      ].filter(Boolean));
    });
    const sortSel = h("select", { "aria-label": "Sort papers", style: { padding: "2px 6px", fontSize: "12px" }, onchange: (e) => { S.sort = e.target.value; renderPapers(); } },
      [["year", "newest first"], ["relevance", "most relevant"], ["title", "title A–Z"]].map(([k, l]) => h("option", { value: k, selected: S.sort === k }, l)));
    const all = h("label", { class: "small row", style: { gap: "4px" } }, h("input", { type: "checkbox", checked: S.showAll, onchange: (e) => { S.showAll = e.target.checked; renderPapers(); } }), "show papers without this author");
    fill($("papersCard"), 
      h("header", null, h("div", null, h("h3", null, "Papers"), h("div", { class: "desc" }, `${inN} in view of ${rows.length} listed. "Use" overrides the filters per paper: auto → in → out.`)),
        h("div", { class: "tools" }, all, sortSel)),
      h("div", { class: "papers-wrap" }, h("table", { class: "data" }, h("thead", null, h("tr", null, head.map((x) => h("th", null, x)))), h("tbody", null, body))),
      rows.length > LIMIT ? h("div", { class: "small muted" }, `Showing the first ${LIMIT}. Export CSV for all.`) : null);
  }

  /* ================================================================ persistence and export */
  function saveOverrides() {
    try { localStorage.setItem("cp-overrides", JSON.stringify([...S.overrides])); } catch (e) { /* private mode: fine */ }
  }
  function loadOverrides() {
    try { S.overrides = new Map(JSON.parse(localStorage.getItem("cp-overrides") || "[]")); } catch (e) { S.overrides = new Map(); }
  }
  function download(name, text, type) {
    const a = h("a", { href: URL.createObjectURL(new Blob([text], { type })), download: name });
    document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  const slug = () => CP.fold((S.target && S.target.name) || "profile").replace(/ /g, "-") || "profile";

  function saveSession() {
    download(slug() + ".cp-session.json", JSON.stringify({ cpSession: CP.FORMATS.session, saved: new Date().toISOString(), target: S.target, works: S.works, cohorts: S.cohorts,
      overrides: [...S.overrides], examples: [...S.examples], custom: { words: S.custom.words, topics: [...S.custom.topics], useWords: S.custom.useWords },
      sel: S.sel, threshold: S.threshold, years: S.years, position: S.position }), "application/json");
  }
  function restore(d) {
    S.works = d.works || []; S.cohorts = d.cohorts || []; S.target = d.target; S.overrides = new Map(d.overrides || []);
    S.examples = new Set(d.examples || []); S.custom = { words: (d.custom || {}).words || "", topics: new Set((d.custom || {}).topics || []), useWords: (d.custom || {}).useWords !== false };
    Object.assign(S, { sel: d.sel || { level: "all" }, threshold: d.threshold || 0.4, years: d.years || [null, null], position: d.position || "all" });
  }
  function exportCsv() {
    const q = (v) => '"' + String(v ?? "").replace(/"/g, '""') + '"';
    const head = ["in_view", "reason", "year", "title", "venue", "doi", "position", "authorship", "n_authors", "subfield", "field", "relevance", "roles", "citations"];
    const lines = [head.join(",")].concat(S.works.map((w) => {
      const r = why(w), sf = w.subjects[0] ? CP.subfield(w.subjects[0].sub) : null;
      return [!r, r || "", w.year, w.title, w.venue, w.doi, w.position, w.position ? CP.authorship(w) : "", w.authors.length || w.nAuthors, sf && sf.name, sf && sf.fieldName,
        relevanceOf(w).toFixed(2), (w.roles || []).join(";"), w.cited].map(q).join(",");
    }));
    download(slug() + "-papers.csv", lines.join("\n"), "text/csv");
  }

  /* ================================================================ wiring */
  function init() {
    loadOverrides();
    const open = () => $("fileInput").click();
    $("btnOpen").onclick = open; $("btnOpen2").onclick = open;
    $("fileInput").onchange = (e) => { addFiles([...e.target.files]); e.target.value = ""; };
    const paste = () => { $("pasteText").value = ""; $("pasteDlg").showModal(); };
    $("btnPaste").onclick = paste; $("btnPaste2").onclick = paste;
    $("pasteDlg").addEventListener("close", () => {
      if ($("pasteDlg").returnValue !== "ok" || !$("pasteText").value.trim()) return;
      try { finishLoad(ingest($("pasteText").value, "pasted.txt")); } catch (e) { finishLoad([], ["pasted text: " + e.message]); }
    });
    const demo = () => {
      S.works = []; S.target = null; S.cohorts = [];
      const ws = UI.demoWorks().map((w) => CP.makeWork(w));
      S.target = { name: "Asha Example", names: ["Asha Example"], orcid: "0000-0000-0000-0000" };
      finishLoad(ws);
      S.loadMsg = "Demo: a fictional researcher who moved from plasma physics into meteorology. Try Subject → Custom subject… and type: meteorology, monsoon, cyclone, aerosol, precipitation.";
      renderWho();
    };
    $("btnDemo").onclick = demo; $("btnDemo2").onclick = demo;
    $("btnSave").onclick = saveSession; $("btnCsv").onclick = exportCsv; $("btnPrint").onclick = () => window.print();
    $("btnTheme").onclick = () => {
      const r = document.documentElement, dark = r.dataset.theme ? r.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
      r.dataset.theme = dark ? "light" : "dark";
      try { localStorage.setItem("cp-theme", r.dataset.theme); } catch (e) { /* ignore */ }
    };
    try { const t = localStorage.getItem("cp-theme"); if (t) document.documentElement.dataset.theme = t; } catch (e) { /* ignore */ }
    const dz = $("drop");
    document.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("over"); });
    document.addEventListener("dragleave", (e) => { if (!e.relatedTarget) dz.classList.remove("over"); });
    document.addEventListener("drop", (e) => { e.preventDefault(); dz.classList.remove("over"); if (e.dataTransfer.files.length) addFiles([...e.dataTransfer.files]); });
    let rz; addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(() => S.R && renderCharts(S.R), 150); });
    // a report built with tools/build.py --data opens with its files already loaded
    if (Array.isArray(globalThis.CP_PRELOAD) && globalThis.CP_PRELOAD.length) {
      const added = [], errors = [];
      for (const f of globalThis.CP_PRELOAD) { try { added.push(...ingest(f.text, f.name)); } catch (e) { errors.push(f.name + ": " + e.message); } }
      finishLoad(added, errors);
    }
    applyHash(demo);
    addEventListener("hashchange", () => applyHash(demo));
  }
  /** URL settings, e.g. report.html#demo&custom=meteorology,monsoon&from=2015&authorship=corresponding
      (used for sharing a view). */
  function applyHash(demo) {
    const q = new URLSearchParams(location.hash.slice(1));
    if (["light", "dark"].includes(q.get("theme"))) document.documentElement.dataset.theme = q.get("theme");
    if (q.has("demo")) demo();
    if (!S.works.length) return;
    if (q.get("from")) S.years[0] = +q.get("from") || null;
    if (q.get("to")) S.years[1] = +q.get("to") || null;
    if (AUTH_FILTER.some(([k]) => k === q.get("authorship"))) S.position = q.get("authorship");
    if (q.get("custom")) { S.sel = { level: "custom" }; findTopics(q.get("custom")); }
    else if (/^(field|subfield|domain):\w+$/.test(q.get("subject") || "")) { const [level, id] = q.get("subject").split(":"); S.sel = { level, id }; }
    if (q.get("min")) S.threshold = Math.min(1, Math.max(0.1, +q.get("min") || 0.4));
    renderAll();
  }

  // never fail silently: show script errors on the page (a malformed file should be visible, not a blank chart)
  const showError = (msg) => {
    const box = document.getElementById("errors") || document.body.insertBefore(h("div", { id: "errors", class: "wrap" }), document.body.firstChild);
    box.append(h("div", { class: "notice", role: "alert" }, "Something went wrong: " + msg));
  };
  addEventListener("error", (e) => showError(e.message + (e.lineno ? ` (${(e.filename || "").split("/").pop()}:${e.lineno})` : "")));
  addEventListener("unhandledrejection", (e) => showError(String(e.reason && e.reason.stack || e.reason)));
  UI.state = S;   // for debugging in the console
  document.addEventListener("DOMContentLoaded", init);
})();
