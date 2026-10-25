/* credit-profile core: shared helpers and the CRediT vocabulary.
   Every core file attaches to one namespace, CP, so the same code runs in a page,
   under Node (tests), and in the browser extension (extension/). No DOM needed. */
(function (CP) {
  "use strict";

  // NISO CRediT (ANSI/NISO Z39.104-2022): slug -> display label
  CP.ROLES = {
    "conceptualization": "Conceptualization",
    "data-curation": "Data curation",
    "formal-analysis": "Formal analysis",
    "funding-acquisition": "Funding acquisition",
    "investigation": "Investigation",
    "methodology": "Methodology",
    "project-administration": "Project administration",
    "resources": "Resources",
    "software": "Software",
    "supervision": "Supervision",
    "validation": "Validation",
    "visualization": "Visualization",
    "writing-original-draft": "Writing – original draft",
    "writing-review-editing": "Writing – review & editing",
  };
  CP.ROLE_KEYS = Object.keys(CP.ROLES);

  // Version of each contract file (credit-profile FORMATS must agree for jsonl and cohort).
  // No version = format 0, written before versions existed, read as before; a newer
  // version is refused rather than misread. A session's version is its cpSession value.
  CP.FORMATS = { jsonl: 1, cohort: 1, session: 1 };
  CP.checkFormat = function (kind, v) {
    if (!Number.isInteger(v) || v < 0) throw new Error(`not a credit-profile ${kind} file (format ${JSON.stringify(v)})`);
    if (v > CP.FORMATS[kind]) throw new Error(`${kind} format ${v} is newer than this page reads (up to ${CP.FORMATS[kind]}). Get the latest credit-profile.html.`);
  };
  CP.LEADERSHIP = ["conceptualization", "supervision", "funding-acquisition", "project-administration"];
  CP.HANDS_ON = ["investigation", "data-curation", "software", "formal-analysis", "validation"];

  const ALIASES = { // folded label variants seen in publisher XML
    "visualisation": "visualization", "conceptualisation": "conceptualization",
    "writing original draft preparation": "writing-original-draft",
    "original draft": "writing-original-draft", "writing draft": "writing-original-draft",
    "original draft preparation": "writing-original-draft",
    "writing review": "writing-review-editing", "review and editing": "writing-review-editing",
    "writing reviewing and editing": "writing-review-editing",
  };

  /** lowercase, strip accents and punctuation: 'Müller-Lüdenscheidt' -> 'muller ludenscheidt' */
  CP.fold = function (s) {
    return String(s || "").normalize("NFKD").replace(/[̀-ͯ]/g, "")
      .toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
  };

  CP.bareOrcid = function (s) {
    const m = /(\d{4}-\d{4}-\d{4}-\d{3}[\dX])/i.exec(s || "");
    return m ? m[1].toUpperCase() : null;
  };

  CP.DOI_RE = /\b(10\.\d{4,9}\/[^\s"<>{}]+)/i;
  /** '10.1371/Journal.PONE.1.' or 'https://doi.org/...' -> '10.1371/journal.pone.1' */
  CP.normDoi = function (s) {
    const m = CP.DOI_RE.exec(decodeURIComponent(String(s || "").replace(/%(?![0-9a-f]{2})/gi, "%25")));
    return m ? m[1].replace(/[.,;:)\]]+$/, "").toLowerCase() : null;
  };
  /** A version's DOI -> the article's: eLife '10.7554/elife.106976.3' and F1000-platform
      '10.12688/f1000research.12345.2' give each version its own DOI. Other DOIs are unchanged. */
  CP.conceptDoi = (doi) => doi && doi.replace(/^(10\.7554\/elife\.\d+|10\.12688\/[a-z0-9-]+\.\d+)\.\d+$/, "$1");

  /** Map a role label or CRediT term URI to a ROLES slug, or null. */
  CP.roleSlug = function (text, uri) {
    const m = /\/(?:contributor-roles|credit)\/([a-z-]+)\/?$/.exec(uri || "");
    if (m && CP.ROLES[m[1]]) return m[1];
    let t = CP.fold(text);
    if (!t) return null;
    const dash = (x) => x.replace(/ /g, "-");
    if (CP.ROLES[dash(t)]) return dash(t);
    if (ALIASES[t]) return ALIASES[t];
    const t2 = t.replace(/ and /g, " ");
    if (CP.ROLES[dash(t2)]) return dash(t2);
    for (const k in ALIASES) if (t.startsWith(k)) return ALIASES[k];
    return null;
  };

  /** Split a label such as "Conceptualization, Data curation" into slugs (Europe PMC packs them). */
  CP.roleSlugs = function (text, uri) {
    const one = CP.roleSlug(text, uri);
    if (one) return [one];
    return String(text || "").split(/[,;]/).map((p) => CP.roleSlug(p)).filter(Boolean);
  };

  /** "Doe, Jane A." | "Jane A. Doe" | "Doe JA" -> {name, family, given} */
  // initialsLast: false -> a trailing capital is not an initial ("Sravani V" is Sravani V); article page
  // metadata gives names in the order they are written, Vancouver "Doe JA" is for reference lists
  CP.splitName = function (raw, { initialsLast = true } = {}) {
    const s = String(raw || "").replace(/\s+/g, " ").replace(/[{}]/g, "").trim();
    if (!s) return { name: "", family: "", given: "" };
    if (s.includes(",")) {
      const [family, ...rest] = s.split(",");
      const given = rest.join(",").trim();
      return { name: (given + " " + family.trim()).trim(), family: family.trim(), given };
    }
    const parts = s.split(" ");
    // a given name and then 2+ single capitals: those are the family name ("Deepika K S", as in South India)
    let run = 0;
    while (run < parts.length - 1 && /^[A-Z]$/.test(parts[parts.length - 1 - run])) run++;
    if (run >= 2) return { name: s, family: parts.slice(-run).join(" "), given: parts.slice(0, -run).join(" ") };
    // Vancouver style "Doe JA": trailing token of 1-3 capitals is initials
    if (initialsLast && parts.length > 1 && /^[A-Z]{1,3}$/.test(parts[parts.length - 1])) {
      const given = parts.pop().split("").join(". ") + ".";
      return { name: given + " " + parts.join(" "), family: parts.join(" "), given };
    }
    const particles = /^(van|von|der|den|de|del|della|da|di|du|le|la|al|el|bin|ibn)$/i;
    let i = parts.length - 1;
    while (i > 1 && particles.test(parts[i - 1])) i--;
    return { name: s, family: parts.slice(i).join(" "), given: parts.slice(0, i).join(" ") };
  };

  /** Stable identity key for a person name: "family|first initial". */
  CP.nameKey = function (a) {
    const fam = CP.fold(a.family || CP.splitName(a.name).family);
    const giv = CP.fold(a.given || CP.splitName(a.name).given);
    return fam ? fam + "|" + giv.slice(0, 1) : "";
  };

  CP.slot = (i, n) => (n === 1 ? "first" : i === 0 ? "first" : i === n - 1 ? "last" : "middle");

  /* Authorship categories shown in the report: first author and corresponding author, kept apart
     because they often differ (first = did the work, corresponding = answers for it). When the
     source does not say who is corresponding (BibTeX, RIS, most older papers) that stays visible
     as "not recorded" instead of being counted as "not corresponding".
     The role index still uses author slots (CP.slot): cohorts and offline files have no corresponding flag. */
  CP.AUTHORSHIP = [
    ["first-corr", "First & corresponding"], ["first", "First only"], ["corr", "Corresponding only"], ["coauthor", "Co-author"],
    ["first-nr", "First, corresponding not recorded"], ["coauthor-nr", "Not first, corresponding not recorded"],
  ];
  CP.AUTHORSHIP_LABEL = Object.fromEntries(CP.AUTHORSHIP);
  /** w.position + w.corresponding (true | false | null = not recorded) -> category key */
  CP.authorship = function (w) {
    const first = w.position === "first";
    if (w.corresponding === true) return first ? "first-corr" : "corr";
    if (w.corresponding === false) return first ? "first" : "coauthor";
    return first ? "first-nr" : "coauthor-nr";
  };
  /** filter values: "first" and "corresponding" include papers that are both */
  CP.authorshipIs = function (w, f) {
    const c = CP.authorship(w);
    return f === "all" || (f === "first" ? c.startsWith("first") : f === "corresponding" ? c === "first-corr" || c === "corr"
      : f === "both" ? c === "first-corr" : f === "coauthor" ? c === "coauthor" : false);
  };

  CP.band = function (n) {
    for (const [hi, lab] of [[2, "1-2"], [5, "3-5"], [10, "6-10"], [20, "11-20"]]) if (n <= hi) return lab;
    return "21+";
  };

  /** 95% CI for an observed/expected ratio, O ~ Poisson (Byar's approximation). */
  CP.byar = function (o, e, z = 1.96) {
    if (!(e > 0)) return [null, null];
    const lo = o === 0 ? 0 : (o * Math.pow(1 - 1 / (9 * o) - z / (3 * Math.sqrt(o)), 3)) / e;
    const o1 = o + 1;
    return [lo, (o1 * Math.pow(1 - 1 / (9 * o1) + z / (3 * Math.sqrt(o1)), 3)) / e];
  };

  CP.decodeEntities = function (s) {
    const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", minus: "−",
      lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", hellip: "…", middot: "·", thinsp: " ", ensp: " ", emsp: " ", shy: "" };
    return String(s || "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) =>
      e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : +e.slice(1))
        : named[e.toLowerCase()] ?? m);
  };
})(globalThis.CP = globalThis.CP || {});
