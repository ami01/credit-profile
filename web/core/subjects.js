/* credit-profile core: subject of each paper, offline.

   1. OpenAlex labels (from the .jsonl or, online, the API) are used as given.
   2. Otherwise BM25 ranks the 4,516 OpenAlex topics (CP_LEXICON, built by
      tools/build_lexicon.py) against the paper: each topic is a short document (its name,
      twice, plus its keywords), the paper's title (x2), keywords and abstract are the query.
      Terms are words and adjacent word pairs, so "boundary layer" outranks "layer" alone.
      Topic scores roll up to subfields; matched terms are kept as evidence ("why?").
   3. Custom subjects: OpenAlex topics found from the user's words, the words as keywords,
      and/or example papers (TF-IDF similarity to them). */
(function (CP) {
  "use strict";
  let IDX = null;

  CP.lexicon = () => globalThis.CP_LEXICON || { subfields: {}, topics: [] };

  /** fold + crude plural folding, so "cyclones" meets "cyclone" */
  const stem = (t) => t.length > 4 && /[^su]s$/.test(t) && !/ss$|is$/.test(t) ? (/ies$/.test(t) ? t.slice(0, -3) + "y" : t.slice(0, -1)) : t;
  CP.norm = (s) => CP.fold(s).split(" ").filter(Boolean).map(stem).join(" ");
  const STOP = new Set(("a an and are as at be by for from has have in into is it its of on or our that the their this to " +
    "was were which with we these those using use used based study studies results result show shows paper new between than " +
    "can also may two one three more most such both over under via during after before within while among here " +
    "research analysis application method technique effect impact system approach case note toward towards").split(" "));

  /* MeSH check tags and study-design descriptors: on nearly every MEDLINE record, they say
     nothing about the subject ("Humans", "Male", "Rats", "Hydrogen-Ion Concentration"). They
     keep a small weight so a paper with nothing else is not left empty-handed. */
  const GENERIC_MESH = new Set([
    "Humans", "Animals", "Male", "Female", "Pregnancy", "Infant, Newborn", "Infant", "Child, Preschool",
    "Child", "Adolescent", "Young Adult", "Adult", "Middle Aged", "Aged", "Aged, 80 and over",
    "Mice", "Rats", "Rabbits", "Dogs", "Cats", "Guinea Pigs", "Cricetinae", "Swine", "Cattle", "Sheep",
    "In Vitro Techniques", "Time Factors", "Age Factors", "Sex Factors", "Risk Factors", "Species Specificity",
    "Hydrogen-Ion Concentration", "Temperature", "Kinetics", "Reference Values", "Dose-Response Relationship, Drug",
    "Retrospective Studies", "Prospective Studies", "Follow-Up Studies", "Cohort Studies", "Cross-Sectional Studies",
    "Case-Control Studies", "Longitudinal Studies", "Treatment Outcome", "Prognosis", "Prevalence", "Incidence",
    "Surveys and Questionnaires", "Questionnaires", "Reproducibility of Results", "Sensitivity and Specificity",
    "Statistics as Topic", "Clinical Trials as Topic", "Random Allocation", "Double-Blind Method", "Single-Blind Method",
    "Placebos", "Cells, Cultured", "Cell Line", "Cell Line, Tumor", "Disease Models, Animal", "Models, Biological",
    "Models, Theoretical", "Molecular Sequence Data", "Computer Simulation", "Time", "Research", "Methods",
  ].map(CP.fold));
  /** "*Humans/epidemiology" -> generic: a MeSH heading's descriptor decides; strains count as the animal */
  CP.isGenericKeyword = function (k) {
    const d = CP.fold(String(k).replace(/^\*/, "").split("/")[0]);
    return GENERIC_MESH.has(d) || /^(mice|rats) /.test(d);   // "Rats, Wistar", "Mice, Inbred C57BL"
  };

  /** text -> terms: content words and adjacent content-word pairs (pairs never cross , ; . :) */
  function terms(text) {
    const out = [];
    for (const seg of String(text || "").split(/[;,.:!?()\[\]]/)) {
      const ws = CP.norm(seg).split(" ").filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w));
      for (let i = 0; i < ws.length; i++) { out.push(ws[i]); if (i + 1 < ws.length) out.push(ws[i] + " " + ws[i + 1]); }
    }
    return out;
  }

  function index() {
    if (IDX) return IDX;
    const L = CP.lexicon(), postings = new Map(), lens = [];
    L.topics.forEach((t, ti) => {
      const tf = new Map();
      for (const x of terms(t[1] + " ; " + t[1] + " ; " + t[3].join(" ; "))) tf.set(x, (tf.get(x) || 0) + 1);
      let len = 0;
      for (const [x, c] of tf) { (postings.get(x) || postings.set(x, []).get(x)).push([ti, c]); len += c; }
      lens.push(len);
    });
    const N = L.topics.length || 1, avg = lens.reduce((a, b) => a + b, 0) / N, idf = new Map();
    for (const [x, ps] of postings) idf.set(x, Math.log(1 + (N - ps.length + 0.5) / (ps.length + 0.5)) * (x.includes(" ") ? 1.5 : 1));
    return (IDX = { postings, idf, lens, avg });
  }

  /** CP.subfield('1902') -> {id, name, field, fieldName, domain, domainName} */
  CP.subfield = function (id) {
    const s = CP.lexicon().subfields[id];
    return s ? { id, name: s[0], field: s[1], fieldName: s[2], domain: s[3], domainName: s[4] }
             : { id, name: "Subfield " + id, field: "?", fieldName: "Unknown field", domain: "?", domainName: "Unknown" };
  };

  /** BM25 score of every topic for a paper. -> {strict:[[ti, s]], loose:[[ti, s]], ev}
      strict: topics with two distinct matching terms (a word pair counts as two).
      loose:  also topics with one matching word that is in the topic's name (names are
              indexed twice, so tf >= 2) - too ambiguous alone, usable with author context. */
  function scoreTopics(w) {
    const { postings, idf, lens, avg } = index(), k1 = 1.2, b = 0.75;
    const q = new Map();   // query term -> weight (title counts double, repeats capped)
    const kw = (generic) => w.keywords.filter((k) => CP.isGenericKeyword(k) === generic).join(" ; ");
    const weak = new Set(terms(kw(true)));   // from generic MeSH only: adds score, never counts as evidence
    for (const [txt, m] of [[w.title, 2], [kw(false), 1.5], [kw(true), 0.1], [w.abstract, 1]])
      for (const x of terms(txt)) { q.set(x, Math.min((q.get(x) || 0) + m, 4)); if (m > 0.1) weak.delete(x); }
    const score = new Map(), ev = new Map(), named = new Set();
    for (const [x, qw] of q) {
      const ps = postings.get(x);
      if (!ps) continue;
      for (const [ti, tf] of ps) {
        const s = qw * idf.get(x) * (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * lens[ti] / avg));
        score.set(ti, (score.get(ti) || 0) + s);
        if (weak.has(x)) continue;
        (ev.get(ti) || ev.set(ti, new Map()).get(ti)).set(x, s);
        if (tf >= 2) named.add(ti);
      }
    }
    const strict = [], loose = [];
    for (const [ti, s] of score) {
      if (!ev.has(ti)) continue;
      const units = [...ev.get(ti).keys()].reduce((a, x) => a + (x.includes(" ") ? 2 : 1), 0);
      if (units >= 2) strict.push([ti, s]);
      if (units >= 2 || named.has(ti)) loose.push([ti, s]);
    }
    const by = (a, b2) => b2[1] - a[1], top = strict.sort(by).slice(0, 10), cand = loose.sort(by).slice(0, 30);
    // keep the evidence of these candidates only: a long abstract touches thousands of topics, and a
    // 24,000-paper library holding all of them ran the page out of memory
    const keep = new Map(top.concat(cand).map(([ti]) => [ti, ev.get(ti)]));
    return { strict: top, loose: cand, ev: keep };
  }

  /** ranked topics -> subjects [{sub, score (share), how, topic, evidence}] and w.topics */
  function toSubjects(w, tops, ev, how) {
    const L = CP.lexicon(), tsum = tops.reduce((a, t) => a + t[1], 0);
    w.topics = tops.slice(0, 10).map(([ti, sc]) => [L.topics[ti][0], sc / tsum]);
    // topic -> subfield: best topic plus a damped share of the others (big subfields have many topics)
    const sub = new Map();
    for (const [ti, s] of tops.slice(0, 10)) {
      const sid = L.topics[ti][2], e = sub.get(sid) || { best: 0, bestTi: ti, rest: 0 };
      if (s > e.best) { e.rest += e.best; e.best = s; e.bestTi = ti; } else e.rest += s;
      sub.set(sid, e);
    }
    const ranked = [...sub.entries()].map(([sid, e]) => [sid, e.best + 0.25 * e.rest, e.bestTi]).sort((a, b2) => b2[1] - a[1]).slice(0, 6);
    const total = ranked.reduce((a, r) => a + r[1], 0);
    return ranked.map(([sid, s, ti]) => ({ sub: sid, score: s / total, how, topic: L.topics[ti][1],
      evidence: [...ev.get(ti).entries()].sort((a, b2) => b2[1] - a[1]).map((e) => e[0])
        .filter((x, i, arr) => !arr.some((y) => y !== x && y.includes(x))).slice(0, 5) }))
      .filter((x, i) => i === 0 || x.score >= 0.15);
  }

  const MIN_SCORE = 12;
  const CONTEXT_MAX = 2.5;   // most the author's subject mix can multiply a candidate's own score by

  /** One paper on its own. -> [{sub, score (share 0-1), how:"lexicon", topic, evidence}] ; [] when
      unsure. Also sets w.topics = [[topic id, share]] and keeps w._cand for the context pass. */
  CP.classify = function (w, opts = {}) {
    const { strict, loose, ev } = scoreTopics(w);
    Object.defineProperty(w, "_cand", { value: { loose, ev }, enumerable: false, configurable: true, writable: true });
    w.topics = [];
    if (!strict.length || strict[0][1] < (opts.minScore ?? MIN_SCORE)) return [];
    return toSubjects(w, strict, ev, "lexicon");
  };

  /** Classify a set of papers by one author, in two passes:
      1. each paper on its own evidence (CP.classify);
      2. ambiguous or weak papers of the author (opts.mine, default all) are re-ranked with the
         subject mix of those same papers as a prior:
         a short title like "Western disturbances and winter precipitation" has candidates in
         control engineering ("disturbance") and atmospheric science ("precipitation"); the
         author's other papers decide. Such results are marked how:"context".
      The prior is capped (CONTEXT_MAX), so even a strong mix cannot override a paper's own
      evidence. Pass opts.mine on a list that is not one person's: other people's papers must not
      set the author's mix, and are classified on their own evidence only.
      OpenAlex labels (how:"openalex") are never replaced. */
  CP.classifyAll = function (works, opts = {}) {
    const mine = opts.mine || works;
    const L = CP.lexicon();
    for (const w of works) {
      const lex = CP.classify(w);    // always run: it also fills w.topics
      if (!w.subjects.some((s) => s.how === "openalex")) w.subjects = lex;
    }
    // prior: share of confidently classified papers per subfield and per field
    const confident = mine.filter((w) => w.subjects[0] && (w.subjects[0].how === "openalex" || w.subjects[0].score >= 0.35));
    if (confident.length < 3) return works;
    const pSub = new Map(), pField = new Map();
    for (const w of confident) {
      const sf = CP.subfield(w.subjects[0].sub);
      pSub.set(sf.id, (pSub.get(sf.id) || 0) + 1 / confident.length);
      pField.set(sf.field, (pField.get(sf.field) || 0) + 1 / confident.length);
    }
    for (const w of mine) {
      if (w.subjects.some((s) => s.how === "openalex") || !w._cand) continue;
      const cur = w.subjects[0];
      if (cur && cur.score >= 0.5) continue;   // clear on its own evidence: keep, even if unusual for the author
      const adj = [];
      for (const [ti, s] of w._cand.loose) {
        const sid = L.topics[ti][2], fid = (L.subfields[sid] || [])[1];
        const prior = (pSub.get(sid) || 0) + 0.5 * (pField.get(fid) || 0);
        if (prior >= 0.05 && s >= 4) adj.push([ti, s * Math.min(1 + 6 * prior, CONTEXT_MAX)]);
      }
      if (!adj.length) continue;
      adj.sort((a, b2) => b2[1] - a[1]);
      // switch only when the context pick clearly beats the paper's own best guess
      const own = cur ? (w._cand.loose.find(([ti]) => L.topics[ti][2] === cur.sub) || [0, 0])[1] : 0;
      if (cur && adj[0][1] < own * 1.5) continue;
      if (adj[0][1] < MIN_SCORE / 2) continue;
      w.subjects = toSubjects(w, adj, w._cand.ev, "context");
    }
    return works;
  };

  /** Topics matching any of the words: "meteorology, monsoon" -> [{id, name, sub, strength, strong}],
      strongest first. A word in the topic name counts 3, in a keyword 1; "strong" topics
      (name hit, or keyword hits on 2+ of the words / 3+ keywords) are the default selection. */
  CP.topicsMatching = function (words) {
    const ws = words.map(CP.norm).filter((x) => x.length > 2);
    if (!ws.length) return [];
    const has = (hay, w) => (" " + hay + " ").includes(" " + w);
    const out = [];
    for (const t of CP.lexicon().topics) {
      const name = CP.norm(t[1]), kws = t[3].map(CP.norm);
      let strength = 0, nameHit = false, wordsHit = 0, kwHits = 0;
      for (const w of ws) {
        const n = has(name, w), k = kws.filter((kw) => has(kw, w)).length;
        if (n || k) wordsHit++;
        nameHit = nameHit || n; kwHits += k; strength += (n ? 3 : 0) + k;
      }
      if (strength) out.push({ id: t[0], name: t[1], sub: t[2], strength, strong: nameHit || wordsHit >= 2 || kwHits >= 3 });
    }
    return out.sort((a, b) => b.strength - a.strength);
  };

  /** Relevance (0-1) of a work to a subject selection:
      {level:"all"} | {level:"domain"|"field"|"subfield", id}
      | {level:"custom", topics:Set(topic id), scores: Map(key -> 0-1) from keywords/examples} */
  CP.relevance = function (w, sel) {
    if (!sel || sel.level === "all") return 1;
    if (sel.level === "custom") {
      let t = 0;
      for (const [id, sh] of w.topics || []) if (sel.topics && sel.topics.has(id)) t += sh;
      // topic share is diluted across ~10 topics: 0.35 of the mass already means "clearly about it"
      return Math.max(Math.min(1, t / 0.35), (sel.scores && sel.scores.get(w.key)) || 0);
    }
    let r = 0;
    for (const s of w.subjects) {
      const sf = CP.subfield(s.sub);
      if ((sel.level === "subfield" && s.sub === sel.id) || (sel.level === "field" && sf.field === sel.id) ||
          (sel.level === "domain" && sf.domain === sel.id)) r += s.score;
    }
    return Math.min(r, 1);
  };

  /* ---------------------------------------------------------------- custom subjects */

  /** bag of words of a paper, for similarity to example papers */
  function paperTerms(w) {
    const out = new Map();
    for (const [txt, m] of [[w.title, 2], [w.keywords.join(" "), 2], [w.abstract, 1]])
      for (const t of terms(txt)) if (!t.includes(" ")) out.set(t, (out.get(t) || 0) + m);
    return out;
  }

  /** Score works against a custom subject. keywords: ["monsoon", "tropical cyclone"];
      examples: [work key]. -> Map(key -> 0-1) */
  CP.customScores = function (works, { keywords = [], examples = [] } = {}) {
    const kws = keywords.map(CP.norm).filter(Boolean), scores = new Map();
    const vecs = new Map(works.map((w) => [w.key, paperTerms(w)])), df = new Map();
    for (const v of vecs.values()) for (const t of v.keys()) df.set(t, (df.get(t) || 0) + 1);
    const N = works.length, tfidf = (v) => {
      const o = new Map(); let n = 0;
      for (const [t, c] of v) { const x = (1 + Math.log(c)) * Math.log(1 + N / df.get(t)); o.set(t, x); n += x * x; }
      n = Math.sqrt(n) || 1; for (const [t, x] of o) o.set(t, x / n); return o;
    };
    const tv = new Map([...vecs].map(([k, v]) => [k, tfidf(v)]));
    let centroid = null;
    const ex = examples.filter((k) => tv.has(k));
    if (ex.length) {
      centroid = new Map();
      for (const k of ex) for (const [t, x] of tv.get(k)) centroid.set(t, (centroid.get(t) || 0) + x / ex.length);
    }
    const sims = new Map();
    if (centroid) {
      for (const [k, v] of tv) { let s = 0; for (const [t, x] of v) s += x * (centroid.get(t) || 0); sims.set(k, s); }
      // calibrate: the weakest example scores 1
      const floor = Math.min(...ex.map((k) => sims.get(k))) || 1;
      for (const [k, s] of sims) sims.set(k, Math.min(1, s / floor));
    }
    for (const w of works) {
      let kw = 0;
      if (kws.length) {
        const text = " " + CP.norm([w.title, w.keywords.join(" "), w.abstract].join(" ")) + " ";
        const hit = kws.filter((k) => text.includes(" " + k + " ")).length;
        kw = hit ? Math.min(1, 0.5 + 0.25 * hit) : 0;
      }
      scores.set(w.key, Math.max(kw, sims.get(w.key) || 0));
    }
    for (const k of examples) scores.set(k, 1);
    return scores;
  };
})(globalThis.CP = globalThis.CP || {});
