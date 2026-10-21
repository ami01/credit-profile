/* credit-profile core: everything the report shows, computed from a filtered work list.
   The role statistics are a port of the Python CLI (same baselines, same thresholds). */
(function (CP) {
  "use strict";
  const MIN_PAPERS = 5, MIN_CELL = 10;
  CP.MIN_PAPERS = MIN_PAPERS;

  /* ---------------------------------------------------------------- data checks */
  // Records that are not research papers by this person, or whose year is probably not the publication year.
  // Sets w.flag (a reason) or null; the page sets flagged works aside, and "in" overrides that per paper.
  const EDITORIAL_TYPES = new Set(["book-review", "paratext", "editorial", "erratum", "retraction", "peer-review"]);
  const EDITORIAL_TITLE = /^(book reviews?|announcements?|editorial board|(table of )?contents|index|front matter|back matter|news|papers to be published\b.*)$/i;
  const GAP = 10;   // years without output after which a small late tail is suspect (archive digitisation dates)

  CP.checkWorks = function (works) {
    for (const w of works) {
      w.flag = null;
      if (EDITORIAL_TYPES.has(w.type) || EDITORIAL_TITLE.test((w.title || "").trim()))
        w.flag = "editorial item, not a research paper";
      // a year inside the DOI ("j.1365-2133.1975.tb03035.x") well before the recorded year
      const dy = /[./(]((?:19|20)\d\d)[.)]/.exec(w.doi || "");
      if (!w.flag && dy && w.year && w.year - +dy[1] > 2) w.flag = `dated ${w.year}, but its DOI says ${dy[1]}`;
    }
    // a long silence followed by a small tail: usually old papers re-dated when an archive went online
    const ys = works.filter((w) => w.year && !w.flag && (w.target != null || w.position)).map((w) => w.year).sort((a, b) => a - b);
    for (let i = 1; ys.length >= 10 && i < ys.length; i++) {
      if (ys[i] - ys[i - 1] < GAP || ys.length - i > 0.15 * ys.length) continue;
      const after = ys[i], gap = ys[i] - ys[i - 1];
      for (const w of works) if (!w.flag && w.year >= after)
        w.flag = `dated ${w.year}, after a ${gap}-year gap in output: possibly an archive or online date`;
      break;
    }
    return works;
  };

  /* ---------------------------------------------------------------- baselines */
  // cells[key] = [slots, {role: holders}] for key in "pos|band", "pos", "" (coarser back-offs).
  // Slots without recorded roles are skipped: not recorded != no role.
  function addSlots(cells, rolesList, skip) {
    const n = rolesList.length; let added = 0;
    rolesList.forEach((roles, i) => {
      if (i === skip || !roles || !roles.length) return;
      added++;
      const p = CP.slot(i, n);
      for (const key of [p + "|" + CP.band(n), p, ""]) {
        const cell = cells[key] || (cells[key] = [0, Object.fromEntries(CP.ROLE_KEYS.map((s) => [s, 0]))]);
        cell[0]++;
        for (const s of roles) if (s in cell[1]) cell[1][s]++;
      }
    });
    return added;
  }
  CP._addSlots = addSlots;

  /** Observed / expected per role; cellsFor(work) -> cells or null (not compared). */
  function roleIndex(cov, cellsFor) {
    const exp = Object.fromEntries(CP.ROLE_KEYS.map((s) => [s, 0])), levels = { "position+band": 0, position: 0, all: 0, none: 0 }, used = [];
    for (const w of cov) {
      const cells = cellsFor(w);
      if (!cells) { levels.none++; continue; }
      const n = w.authors.length || w.nAuthors || 1, p = w.target != null ? CP.slot(w.target, n) : w.position || "middle";
      let pick = null;
      for (const [key, lab] of [[p + "|" + CP.band(n), "position+band"], [p, "position"], ["", "all"]])
        if ((cells[key] && cells[key][0] >= MIN_CELL) || (key === "" && cells[key])) { pick = [key, lab]; break; }
      if (!pick) { levels.none++; continue; }
      levels[pick[1]]++; used.push(w);
      const [slots, held] = cells[pick[0]];
      for (const s of CP.ROLE_KEYS) exp[s] += held[s] / slots;
    }
    const out = {};
    for (const s of CP.ROLE_KEYS) {
      const o = used.filter((w) => w.roles.includes(s)).length, [lo, hi] = CP.byar(o, exp[s]);
      out[s] = { observed: o, expected: exp[s], index: exp[s] ? o / exp[s] : null, lo, hi };
    }
    const groups = {};
    for (const [name, members] of [["leadership", CP.LEADERSHIP], ["hands-on", CP.HANDS_ON]]) {
      const o = members.reduce((a, s) => a + out[s].observed, 0), e = members.reduce((a, s) => a + out[s].expected, 0), [lo, hi] = CP.byar(o, e);
      groups[name] = { index: e ? o / e : null, lo, hi };
    }
    const scored = Object.values(out).filter((v) => v.index != null);
    groups.breadth = { above: scored.filter((v) => v.index >= 1).length, clearlyAbove: scored.filter((v) => v.lo >= 1).length, of: scored.length };
    return { roles: out, groups, levels, compared: used.length };
  }

  function coauthorIndex(cov) {
    const cells = {}, people = new Set(); let slots = 0, excluded = 0;
    for (const w of cov) {
      slots += addSlots(cells, w.authors.map((a) => a.roles), w.target);
      w.authors.forEach((a, i) => {
        if (i === w.target) return;
        if (a.roles.length) people.add(a.orcid || CP.fold(a.name)); else excluded++;
      });
    }
    const r = roleIndex(cov, () => cells);
    r.baseline = { slots, coauthors: people.size, excluded };
    r.indexed = cov.length >= MIN_PAPERS && slots > 0;
    return r;
  }

  /** cohorts: [{_cohort: meta, papers:[{doi, roles:[[slug]]}]}] from `credit-profile cohort`. */
  function fieldIndex(cov, allWorks, cohorts) {
    const mine = new Set(allWorks.map((w) => w.doi).filter(Boolean)), bySid = {}, info = [];
    for (const c of cohorts) {
      const cells = {}; let slots = 0, dropped = 0;
      for (const p of c.papers) {
        if (p.doi && mine.has(String(p.doi).toLowerCase())) { dropped++; continue; }
        slots += addSlots(cells, p.roles);
      }
      bySid[String(c._cohort.subfield.id)] = cells;
      info.push(Object.assign({}, c._cohort, { slots, ownDropped: dropped, compared: 0 }));
    }
    const ids = Object.keys(bySid), only = ids.length === 1 ? ids[0] : null;
    const sidFor = (w) => (w.subjects[0] ? w.subjects[0].sub : only);
    const r = roleIndex(cov, (w) => bySid[sidFor(w)] || null);
    const missing = {};
    for (const w of cov) {
      const sid = sidFor(w), c = info.find((x) => String(x.subfield.id) === sid);
      if (c) c.compared++; else missing[sid || "?"] = (missing[sid || "?"] || 0) + 1;
    }
    return Object.assign(r, { cohorts: info, missing, indexed: r.compared >= MIN_PAPERS });
  }

  /* ---------------------------------------------------------------- the report */
  const inc = (m, k, n = 1) => m.set(k, (m.get(k) || 0) + n);
  /** -> {category: n} with every CP.AUTHORSHIP key present */
  const countBy = (ws, f) => ws.reduce((o, w) => (o[f(w)]++, o), Object.fromEntries(CP.AUTHORSHIP.map(([k]) => [k, 0])));

  /** works: the filtered set (target attached). all: every loaded work (for cohort self-exclusion). */
  CP.analyze = function (works, { all = works, cohorts = [], groupBy = "field", topGroups = 5 } = {}) {
    const cov = works.filter((w) => w.roles && w.roles.length);
    const R = {
      works: works.length, covered: cov.length,
      located: works.filter((w) => w.position).length,
      unmatched: works.filter((w) => w.hasRoles && w.target == null).length,
      statementOnly: works.filter((w) => w.statement && !w.hasRoles).length,
    };

    // per-role table (papers, share, fractional credit, by position) + co-author index
    const co = coauthorIndex(cov);
    R.roles = {};
    for (const s of CP.ROLE_KEYS) {
      const held = cov.filter((w) => w.roles.includes(s));
      R.roles[s] = Object.assign({
        papers: held.length, share: cov.length ? held.length / cov.length : 0,
        fractional: held.reduce((a, w) => a + 1 / Math.max(1, w.authors.filter((x) => x.roles.includes(s)).length), 0),
        lead: held.filter((w) => (w.degree || {})[s] === "lead").length,
        by: countBy(held, CP.authorship),   // papers per authorship category
      }, co.roles[s]);
    }
    R.groups = co.groups; R.baseline = Object.assign(co.baseline, { levels: co.levels }); R.indexed = co.indexed;
    R.field = cohorts.length ? fieldIndex(cov, all, cohorts) : null;

    // timeline, by subject group and by authorship category
    const years = works.map((w) => w.year).filter(Boolean);
    R.yearRange = years.length ? [Math.min(...years), Math.max(...years)] : null;
    const groupOf = (w) => {
      const s = w.subjects[0];
      if (!s) return "Unclassified";
      const sf = CP.subfield(s.sub);
      return groupBy === "subfield" ? sf.name : groupBy === "domain" ? sf.domainName : sf.fieldName;
    };
    const gTot = new Map();
    for (const w of works) inc(gTot, groupOf(w));
    const ranked = [...gTot.entries()].filter(([g]) => g !== "Unclassified").sort((a, b) => b[1] - a[1]);
    const keep = new Set(ranked.slice(0, topGroups).map((g) => g[0]));
    R.groupsOrder = ranked.slice(0, topGroups).map((g) => g[0]);
    if (ranked.length > topGroups) R.groupsOrder.push("Other");
    if (gTot.has("Unclassified")) R.groupsOrder.push("Unclassified");
    R.perYear = []; R.authorshipPerYear = [];
    if (R.yearRange) for (let y = R.yearRange[0]; y <= R.yearRange[1]; y++) {
      const ws = works.filter((w) => w.year === y), g = {};
      for (const w of ws) {
        const k = keep.has(groupOf(w)) || groupOf(w) === "Unclassified" ? groupOf(w) : "Other";
        g[k] = (g[k] || 0) + 1;
      }
      R.perYear.push({ year: y, total: ws.length, groups: g });
      R.authorshipPerYear.push(Object.assign({ year: y }, countBy(ws, CP.authorship)));
    }
    R.authorship = countBy(works, CP.authorship);
    R.corrRecorded = works.filter((w) => w.corresponding != null).length;
    R.solo = works.filter((w) => (w.authors.length || w.nAuthors) === 1).length;

    // roles over time: share of covered papers per role, in year bins (>= 2 bins, ~5 years each)
    R.roleBins = [];
    const cy = cov.map((w) => w.year).filter(Boolean);
    if (cy.length) {
      const lo = Math.min(...cy), hi = Math.max(...cy), span = hi - lo + 1, width = span <= 6 ? 1 : span <= 15 ? 3 : 5;
      for (let a = lo; a <= hi; a += width) {
        const ws = cov.filter((w) => w.year >= a && w.year < a + width);
        R.roleBins.push({ label: width === 1 ? String(a) : a + "–" + String(Math.min(hi, a + width - 1)).slice(-2), n: ws.length,
          share: Object.fromEntries(CP.ROLE_KEYS.map((s) => [s, ws.length ? ws.filter((w) => w.roles.includes(s)).length / ws.length : null])) });
      }
    }

    // subjects (primary label per paper)
    const subs = new Map();
    for (const w of works) if (w.subjects[0]) inc(subs, w.subjects[0].sub);
    R.subfields = [...subs.entries()].sort((a, b) => b[1] - a[1]).map(([id, n]) => Object.assign(CP.subfield(id), { n }));
    R.unclassified = works.filter((w) => !w.subjects.length).length;

    // collaboration
    const co2 = new Map(), coName = new Map(), bands = new Map();
    for (const w of works) {
      inc(bands, CP.band(w.authors.length || w.nAuthors || 1));
      w.authors.forEach((a, i) => {
        if (i === w.target) return;
        const k = a.orcid || CP.nameKey(a);
        if (!k) return;
        inc(co2, k);
        if (!coName.has(k) || a.name.length > coName.get(k).length) coName.set(k, a.name);
      });
    }
    R.coauthors = { distinct: co2.size, top: [...co2.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, n]) => ({ name: coName.get(k), n })) };
    R.teamSizes = ["1-2", "3-5", "6-10", "11-20", "21+"].map((b) => ({ band: b, n: bands.get(b) || 0 }));

    // venues
    const ven = new Map();
    for (const w of works) if (w.venue) inc(ven, w.venue);
    R.venues = [...ven.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([name, n]) => ({ name, n }));

    // citations and h-index, only where counts exist (online sources); never imputed
    const cited = works.filter((w) => w.cited != null).map((w) => w.cited).sort((a, b) => b - a);
    R.citations = cited.length ? { papers: cited.length, total: cited.reduce((a, b) => a + b, 0),
      h: cited.filter((c, i) => c >= i + 1).length } : null;
    const oa = new Map();
    for (const w of works) if (w.oa && w.oa.status) inc(oa, w.oa.status);
    R.oa = oa.size ? Object.fromEntries(oa) : null;
    return R;
  };
})(globalThis.CP = globalThis.CP || {});
