/* credit-profile core: offline importers. Every parser returns Work records:

   { key, doi, title, year, venue, type, abstract, keywords:[], url,
     authors: [{name, family, given, orcid, roles:[slug], degree:{slug:lead|equal|supporting}}],
     nAuthors, position, target,          // target = index into authors (set by CP.attachTarget)
     hasRoles, statement, subjects:[{sub, score, how}], cited, oa:{status,url}, from:[source] }

   No network. Formats: BibTeX, RIS, CSL-JSON, JATS XML, saved article pages (.html), credit-profile .jsonl,
   and plain text (reference lists, or one DOI per line). */
(function (CP) {
  "use strict";

  CP.makeWork = function (w) {
    const authors = (w.authors || []).map((a) => {
      const n = a.family !== undefined ? a : CP.splitName(a.name || a);
      return { name: n.name || [n.given, n.family].filter(Boolean).join(" "), family: n.family || "", given: n.given || "",
               orcid: CP.bareOrcid(a.orcid), roles: a.roles || [], degree: a.degree || {}, corresponding: a.corresponding ?? null };
    });
    const out = {
      doi: CP.normDoi(w.doi), title: clean(w.title), year: +w.year || null, venue: clean(w.venue),
      type: w.type || null, abstract: clean(w.abstract), keywords: (w.keywords || []).map(clean).filter(Boolean),
      url: w.url || null, authors, nAuthors: authors.length || w.nAuthors || null, position: w.position || null,
      target: w.target ?? null, storedTarget: w.target ?? null, storedPosition: w.position || null, storedCorresponding: w.corresponding ?? null, statement: w.statement || null, subjects: w.subjects || [],
      cited: w.cited ?? null, oa: w.oa || null, from: [].concat(w.from || []), openalex: w.openalex || null,
    };
    out.hasRoles = authors.some((a) => a.roles.length);
    // no structured roles, but a CRediT-style free-text statement: read the roles from it
    if (!out.hasRoles && out.statement && authors.length && CP.parseStatement(authors, out.statement).assigned) {
      out.hasRoles = true; out.rolesFrom = "statement";
    }
    out.key = workKey(out);
    return out;
  };

  /* ------------------------------------------------------------------ free-text CRediT statements */
  // Two common shapes:
  //   role first (MDPI, Frontiers): "Conceptualization, R.C., A.A. (Alireza Arabameri) and Q.B.P.; data curation, R.C."
  //   name first (Elsevier):       "Romulus Costache: Conceptualization, Methodology. Alireza Arabameri: Data curation."
  // Only CRediT role names are read; prose such as "R.C. designed the study" yields nothing.
  const letters = (s) => CP.fold(s).split(" ").filter(Boolean).map((p) => p[0]).join("");

  /** "R.C." | "A.A. (Aman Arora)" | "Romulus Costache" -> index into authors, or null when not unique */
  function whoIs(authors, tok) {
    const full = /\(([^)]+)\)/.exec(tok), bare = tok.replace(/\(.*\)/, "").trim();
    // initials ("R.C.", "QBP", "Ch.L."): need a dot, or no lower case -- "Bo Li" is a name
    if (full || !/^(?:[A-Z][a-z]?\.?[\s-]*){1,5}$/.test(bare) || (!bare.includes(".") && bare !== bare.toUpperCase())) {   // a written-out name
      const name = full ? full[1] : bare, w = name.split(/\s+/);
      let [i] = CP.matchAuthor({ names: [name] }, authors);
      if (i == null && w.length >= 2) [i] = CP.matchAuthor({ names: [w.slice(1).concat(w[0]).join(" ")] }, authors);   // family name first: "Wei Yuehan"
      return i;
    }
    const ini = bare.replace(/[^A-Za-z]/g, "").toLowerCase();
    const parts = authors.map((a) => ({ all: letters((a.given || CP.splitName(a.name).given) + " " + (a.family || CP.splitName(a.name).family)),
      fam: letters(a.family || CP.splitName(a.name).family).slice(0, 1) }));
    // exact initials first ("Q.B.P." = Quoc Bao Pham); then first + family initial ("R.C." = Romulus Dumitru Costache)
    for (const ok of [(p) => p.all === ini, (p) => ini.length >= 2 && p.all[0] === ini[0] && p.fam === ini[ini.length - 1]]) {
      const hits = parts.map((p, i) => (ok(p) ? i : -1)).filter((i) => i >= 0);
      if (hits.length === 1) return hits[0];
      if (hits.length > 1) return null;
    }
    return null;
  }
  const roleList = (s) => s.split(/[,;]|\band\b|&(?!\s*editing)/i).map((p) => CP.roleSlug(p.replace(/[—–-]/g, " "))).filter(Boolean);
  const people = (s) => s.replace(/\.\s*$/, ".").split(/,\s*(?:and\s+)?|\s+and\s+|\s*&\s*/).map((x) => x.trim()).filter(Boolean);   // "S., and V.L."
  const slugOf = (x) => CP.roleSlug(x.replace(/[—–-]/g, " "));
  // a role label followed by ":" starts a clause even without ";" or ". " before it, as when a PDF's line
  // breaks become spaces (AGU: "Conceptualization: Zahra Kalantari Formal analysis: Mahdi Panahi")
  const ROLE_COLON = /(?<=\S)\s+(?=(?:conceptuali[sz]ation|data curation|formal analysis|funding acquisition|investigation|methodology|project administration|resources|software|supervision|validation|visuali[sz]ation|writing\s*[–—-]\s*(?:original draft(?: preparation)?|review (?:&|and) editing))\s*:)/gi;
  const ALL_AUTHORS = /^all(?: the)?(?: co-?)?(?: authors)?$/i;
  const add = (f, slugs) => slugs.forEach((x) => f.includes(x) || f.push(x));

  /** The names that end seg: the shortest tail after ". " or "; " whose names are all authors ("…draft.
      B.S.N.R.", "PGN, RSM"); else the shortest such tail where some are ("S.S., S., and V.L.": "S." is not
      unique); else up to four words with no punctuation before them ("…Visualization Leila Ghasemi").
      -> [start of the tail, [indices], [unresolved names]] or null */
  function namesAtEnd(authors, seg) {
    const cuts = [...seg.matchAll(/[.;]\s+/g)].map((m) => m.index + m[0].length).sort((a, b) => b - a).concat([0]);
    let partial = null;
    // "All authors" is everyone
    const resolve = (toks) => toks.flatMap((t) => (ALL_AUTHORS.test(t.replace(/^[\s.]+|[\s.]+$/g, "")) ? authors.map((_, i) => i) : [whoIs(authors, t)]));
    for (let k = 0; k < cuts.length; k++) {
      let c = cuts[k];
      const toks = people(seg.slice(c)), ids = resolve(toks);
      if (toks.length && ids.every((i) => i != null)) {
        // grow while the longer tail names the same people: "MacVicar" -> "Bruce J. MacVicar"
        for (const c2 of cuts.slice(k + 1)) {
          if (resolve(people(seg.slice(c2))).join() !== ids.join()) break;
          c = c2;
        }
        return [c, ids, []];
      }
      if (!partial && ids.some((i) => i != null) && !toks.some((t) => slugOf(t)))
        partial = [c, ids.filter((i) => i != null), toks.filter((t) => resolve([t]).includes(null))];
    }
    if (partial) return partial;
    const words = [...seg.matchAll(/\S+/g)];
    for (let n = 1; n <= Math.min(4, words.length - 1); n++) {
      const tail = seg.slice(words[words.length - n].index), i = slugOf(tail) ? null : whoIs(authors, tail);
      if (i == null) continue;
      // grow while the longer tail is the same person and no role ends in it: "Ngoc" -> "Thi Do Anh Ngoc"
      while (n + 1 < words.length && !/[.;,:]$/.test(words[words.length - n - 1][0]) && whoIs(authors, seg.slice(words[words.length - n - 1].index)) === i) n++;
      return [words[words.length - n].index, [i], []];
    }
    return null;
  }

  /** "Conceptualization, R.C., A.A. and Q.B.P.; data curation, R.C." -- the label ends at the first ", " ": "
      or ". "; clauses end at ";", or at ". " before "Label:" (PLOS). */
  function roleFirst(authors, t, found, unresolved) {
    for (const clause of t.split(/;|\.\s+(?=[A-Z][A-Za-z –—&-]{2,45}:)/)) {
      const m = /^\s*([A-Za-z][^,:.]*?)\s*[,:.]\s+([\s\S]+)$/.exec(clause), slug = m && slugOf(m[1]);
      if (!slug) continue;
      for (const tok of people(m[2])) {
        if (ALL_AUTHORS.test(tok.replace(/^[\s.]+|[\s.]+$/g, ""))) { found.forEach((f) => add(f, [slug])); continue; }
        const i = whoIs(authors, tok);
        i == null ? unresolved.push(tok) : add(found[i], [slug]);
      }
    }
  }

  /** "Name: role, role. Name2, Name3: role." -- the roles after each colon end where the next names begin. */
  function nameFirst(authors, t, found, unresolved) {
    const parts = t.split(/:\s*/), hit = namesAtEnd(authors, parts[0]);   // skips a preamble: "All authors contributed … Ying Nie: …"
    let ids = hit ? hit[1] : [];
    if (hit) unresolved.push(...hit[2]); else if (parts.length > 1 && parts[0].trim()) unresolved.push(parts[0].trim());
    for (let k = 1; k < parts.length; k++) {
      const last = k === parts.length - 1, nxt = last ? null : namesAtEnd(authors, parts[k]);
      let roles = "";
      if (last) roles = parts[k];
      else if (nxt) roles = parts[k].slice(0, nxt[0]);   // may be empty: "Wei Chen: . Jagabandhu Roy: …"
      else {                               // the next name is no author ("reza fahtiganji"): roles end at the last ". "
        const cut = [...parts[k].matchAll(/[.;]\s+/g)].pop();
        if (cut) { roles = parts[k].slice(0, cut.index); unresolved.push(parts[k].slice(cut.index + cut[0].length).trim()); }
      }
      ids.forEach((i) => add(found[i], roleList(roles)));
      ids = nxt ? nxt[1] : [];
      if (nxt) unresolved.push(...nxt[2]);
    }
  }

  /** eLife: "Name, Name, Role, Role; Name, Role"; ACS: "Name role, role; Name role" (no comma after the name) */
  function namesThenRoles(authors, t, found, unresolved) {
    // not at the dot of initials: "H.G.A Data curation, Investigation. S.M.R. Data curation"
    for (const clause of t.split(/;|(?<!\b[A-Z][a-z]?)\.\s+(?=[A-Z])/)) {
      const items = clause.split(",").map((x) => x.replace(/^[\s.]+|[\s.]+$/g, "")).filter(Boolean);
      const slugs = items.map(slugOf);
      // MDPI without a colon: "M.M. Conceptualization, methodology, data analysis" / "D.A., M.A.H. and A.M.E.
      // Supervision": the names end in the item where the first role starts; non-CRediT phrases after it are skipped
      const h = items.findIndex((x, j) => !slugs[j] && namesThenRole(authors, x));
      if (h >= 0 && items.slice(0, h).every((x) => whoIs(authors, x) != null)) {
        const lead = namesThenRole(authors, items[h]), ids = items.slice(0, h).map((x) => whoIs(authors, x)).concat(lead.ids);
        ids.forEach((i) => add(found[i], [lead.slug].concat(slugs.slice(h + 1).filter(Boolean))));
        continue;
      }
      let k = items.findIndex((_, j) => slugs.slice(j).every(Boolean));
      if (k === -1 && items.length === 1 && !slugs[0]) k = 1;   // "Jay Falletta formal analysis": one role
      if (k < 1) continue;                 // needs a name before the roles
      items.slice(0, k).forEach((tok, n) => {
        let i = whoIs(authors, tok), extra = [];
        if (i == null && n === k - 1) {    // "Jeremy Kohlitz conceptualization": the first role follows the name
          const w = tok.split(/\s+/);
          for (let j = 1; j < w.length; j++) {
            const slug = slugOf(w.slice(j).join(" ")), who = slug ? whoIs(authors, w.slice(0, j).join(" ")) : null;
            if (who != null) { i = who; extra = [slug]; break; }
          }
        }
        if (i == null) { if (slugs.slice(k).length) unresolved.push(tok); }   // a clause with no role names no one
        else add(found[i], extra.concat(slugs.slice(k)));
      });
    }
  }

  /** "M.A.H. and A.M.E. Supervision" -> {ids, slug}: initials, then the first role; else null */
  function namesThenRole(authors, tok) {
    const w = tok.split(/\s+/);
    for (let j = 1; j < w.length; j++) {
      const slug = slugOf(w.slice(j).join(" "));
      if (!slug) continue;
      const names = people(w.slice(0, j).join(" "));
      if (!names.every((x) => /^(?:[A-Z][a-z]?\.[\s-]*){1,5}$/.test(x))) return null;   // initials only: "Jay Falletta formal analysis" is handled below
      const ids = names.map((x) => whoIs(authors, x));
      return ids.length && ids.every((i) => i != null) ? { ids, slug } : null;
    }
    return null;
  }

  /** Assign roles from a statement onto authors (in place). Each shape is tried; the one that gives roles to the
      most authors is kept (on a tie the earlier, with its unresolved names). -> {assigned, unresolved:[tokens]} */
  CP.parseStatement = function (authors, statement) {
    const text = CP.decodeEntities(String(statement || ""))
      .replace(/^\s*(?:credit(?: authorship contribution statement)?|author(?:s'?|'s)? contributions?(?: statement)?)\s*:?\s*/i, "")
      .replace(/©[\s\S]*$/, "")                                         // a page's footer run into the text
      .replace(/All authors (?:have )?read[^.]*(?:\.|$)/gi, " ")        // only that sentence: roles may follow
      .replace(/\s*\((?:lead|equal|supporting)\)/gi, "")
      .replace(/\breview,\s*(and|&)\s*editing\b/gi, "review $1 editing")   // "Supervision, review, and editing"
      .replace(/\s+/g, " ").trim().replace(ROLE_COLON, "; ");
    // also as "X: conceptualization, methodology" for "X contributed toward conceptualization, methodology"
    // (only CRediT role names count, so "contributed to the study design" still gives nothing)
    const verbs = text.replace(/\s+(?:contributed (?:to(?:wards?)?|in)|(?:was|were) (?:involved in|responsible for))\s+/gi, ": ");
    let best = null;                       // on a tie the earlier wins, with its unresolved names
    for (const t of verbs !== text ? [text, verbs] : [text])
      for (const shape of [roleFirst, nameFirst, namesThenRoles]) {
        const found = authors.map(() => []), unresolved = [];
        shape(authors, t, found, unresolved);
        if (!best || found.filter((f) => f.length).length > best.found.filter((f) => f.length).length) best = { found, unresolved };
      }
    let assigned = 0;
    authors.forEach((a, i) => { if (best.found[i].length && !a.roles.length) { a.roles = best.found[i]; assigned++; } });
    return { assigned, unresolved: best.unresolved };
  };

  function clean(s) { return s ? CP.decodeEntities(String(s)).replace(/\s+/g, " ").trim() : null; }
  function titleKey(w) { return w.title ? "t:" + CP.fold(w.title).slice(0, 90) + "|" + (w.year || "") : null; }
  function workKey(w) { return w.doi ? "doi:" + w.doi : titleKey(w) || "x:" + Math.random().toString(36).slice(2); }

  /** Merge records describing the same paper (DOI, else folded title + year). Later
      sources fill gaps; role data replaces an author list that has none. */
  CP.mergeWorks = function (works) {
    const byKey = new Map(), alias = new Map();
    for (const w of works) {
      const keys = [w.doi && "doi:" + CP.conceptDoi(w.doi), titleKey(w)].filter(Boolean);
      let hit = keys.map((k) => alias.get(k)).find(Boolean);
      // two different DOIs are two papers, even with the same title and year (series parts "I", "II"; replies),
      // unless they are versions of one article
      if (hit && w.doi && hit.doi && CP.conceptDoi(w.doi) !== CP.conceptDoi(hit.doi)) hit = null;
      if (!hit) { byKey.set(w.key, w); keys.forEach((k) => alias.has(k) || alias.set(k, w)); continue; }
      for (const f of ["doi", "title", "year", "venue", "type", "abstract", "url", "statement", "cited", "oa", "openalex", "position", "storedPosition", "storedCorresponding"])
        if (hit[f] == null && w[f] != null) hit[f] = w[f];
      if (!hit.keywords.length) hit.keywords = w.keywords;
      if (w.subjects.length && !hit.subjects.some((s) => s.how === "openalex")) hit.subjects = w.subjects;
      if ((w.hasRoles && !hit.hasRoles) || (!hit.authors.length && w.authors.length)) {
        hit.authors = w.authors; hit.hasRoles = w.hasRoles; hit.target = w.target; hit.storedTarget = w.storedTarget; hit.rolesFrom = w.rolesFrom;
      } else if (!hit.authors.some((a) => a.corresponding) && w.authors.some((a) => a.corresponding) && w.authors.length === hit.authors.length) {
        hit.authors.forEach((a, i) => (a.corresponding = w.authors[i].corresponding));   // same list, only w knows who corresponds
      }
      hit.nAuthors = hit.authors.length || hit.nAuthors || w.nAuthors;
      hit.from = [...new Set(hit.from.concat(w.from))];
      keys.forEach((k) => alias.set(k, hit));
    }
    return [...byKey.values()];
  };

  /** Pick a parser from the file name and content. -> Work[] */
  CP.importText = function (text, filename = "") {
    const ext = (filename.split(".").pop() || "").toLowerCase(), head = text.trimStart().slice(0, 400);
    if (ext === "bib" || /^@\w+\s*[{(]/m.test(head)) return CP.parseBibTeX(text);
    if (ext === "ris" || /^TY  - /m.test(head)) return CP.parseRIS(text);
    if (ext === "jsonl" || head.startsWith('{"_author"')) return CP.parseJSONL(text);
    if (/<full-text-retrieval-response[\s>]/.test(text.slice(0, 3000))) { const w = CP.parseElsevierXML(text); return w ? [w] : []; }
    if (ext === "html" || ext === "htm" || /^(?:<\?xml[^>]*>\s*)?(?:<!doctype html|<html[\s>])/i.test(head)) { const w = CP.parseArticleHTML(text); return w ? [w] : []; }
    if (ext === "xml" || ext === "nxml" || /<article[\s>]/.test(head) || head.startsWith("<?xml")) {
      const w = CP.parseJATS(text); return w ? [w] : [];
    }
    if (ext === "json" || head.startsWith("[") || head.startsWith("{")) return CP.parseCSLJSON(text);
    return CP.parseRefText(text);
  };

  /* ------------------------------------------------------------------ BibTeX */
  const TEX = { '"': "\u0308", "'": "\u0301", "`": "\u0300", "^": "\u0302", "~": "\u0303", "=": "\u0304",
                ".": "\u0307", u: "\u0306", v: "\u030c", H: "\u030b", c: "\u0327", k: "\u0328" };
  const TEXSYM = { ss: "ß", o: "ø", O: "Ø", ae: "æ", AE: "Æ", aa: "å", AA: "Å", l: "ł", L: "Ł", i: "ı" };
  function detex(s) {
    return String(s || "").replace(/\\[{}]/g, "")   // escaped braces: "\{IAEA\}"
      .replace(/\\([a-zA-Z]+)\s*\{(\w)\}|\\([^a-zA-Z\s])\s*\{?(\w)\}?/g, (m, c1, l1, c2, l2) => {
        const c = c1 || c2, l = l1 || l2; return TEX[c] ? (l + TEX[c]).normalize("NFC") : l; })
      .replace(/\\([a-zA-Z]+)\b\s*/g, (m, c) => TEXSYM[c] ?? (/^(textendash|textemdash)$/.test(c) ? "–" : ""))
      .replace(/--/g, "–").replace(/[{}]/g, "").replace(/\\&/g, "&").replace(/~/g, " ");
  }

  CP.parseBibTeX = function (text) {
    const out = [], strings = {};
    let i = 0;
    while ((i = text.indexOf("@", i)) !== -1) {
      const m = /^@(\w+)\s*([{(])/.exec(text.slice(i, i + 60));
      if (!m) { i++; continue; }
      const type = m[1].toLowerCase(), close = m[2] === "{" ? "}" : ")";
      let j = i + m[0].length, depth = 1;
      const start = j;
      // an entry also ends where a line starts the next one: a brace left open in one entry (seen in a real
      // 34,000-entry export) must not swallow the rest of the file. Escaped braces ("\{IAEA\}") do not count.
      const next = text.slice(start).search(/\n@\w+\s*[{(]/), end = next < 0 ? text.length : start + next;
      while (j < end && depth) {
        const ch = text[j];
        if (text[j - 1] !== "\\") {
          if (ch === "{" || (ch === "(" && close === ")")) depth++;
          else if (ch === "}" || (ch === ")" && close === ")")) depth--;
        }
        j++;
      }
      const body = text.slice(start, depth ? j : j - 1);
      i = j;
      if (type === "comment" || type === "preamble") continue;
      const fields = bibFields(type === "string" ? "," + body : body.slice(body.indexOf(",") + 1), strings);
      if (type === "string") { Object.assign(strings, fields); continue; }
      const orcids = {};  // Web of Science: ORCID-Numbers = {Doe, Jane/0000-...; Roe, R/...}
      for (const part of (fields["orcid-numbers"] || "").split(";")) {
        const [nm, id] = part.split("/"); if (nm && id) orcids[CP.nameKey(CP.splitName(nm))] = id;
      }
      const authors = splitBibAuthors(fields.author || "").map((a) => {
        const n = CP.splitName(a); return Object.assign(n, { orcid: orcids[CP.nameKey(n)] || null });
      });
      out.push(CP.makeWork({
        title: detex(fields.title), year: (/\d{4}/.exec(fields.year || fields.date || "") || [])[0],
        venue: detex(fields.journal || fields.journaltitle || fields.booktitle || fields.publisher), type,
        doi: fields.doi || (CP.DOI_RE.exec(fields.url || "") || [])[1], abstract: detex(fields.abstract),
        keywords: detex(fields.keywords || fields["author-keywords"] || "").split(/[;,]/), url: fields.url,
        authors, from: "bibtex",
      }));
    }
    return out;
  };

  function bibFields(s, strings) {
    const f = {}, re = /,?\s*([\w:+.-]+)\s*=\s*/g;
    let m;
    while ((m = re.exec(s))) {
      let j = re.lastIndex, val = "";
      for (;;) {   // value parts joined with #
        while (/\s/.test(s[j])) j++;
        if (s[j] === "{") {
          let d = 1, k = j + 1; while (k < s.length && d) { if (s[k] === "{") d++; else if (s[k] === "}") d--; k++; }
          val += s.slice(j + 1, k - 1); j = k;
        } else if (s[j] === '"') {
          let k = j + 1, d = 0; while (k < s.length && !(s[k] === '"' && d === 0)) { if (s[k] === "{") d++; if (s[k] === "}") d--; k++; }
          val += s.slice(j + 1, k); j = k + 1;
        } else {
          const w = /^[^,#}\s]+/.exec(s.slice(j)); const tok = w ? w[0] : "";
          val += strings[tok.toLowerCase()] ?? tok; j += tok.length;
        }
        while (/\s/.test(s[j])) j++;
        if (s[j] === "#") { j++; continue; }
        break;
      }
      f[m[1].toLowerCase()] = val.replace(/\s+/g, " ").trim();
      re.lastIndex = j;
    }
    return f;
  }

  function splitBibAuthors(s) {   // split on top-level " and "
    const out = []; let d = 0, cur = "";
    const toks = s.split(/(\s+and\s+|[{}])/i);
    for (const t of toks) {
      if (t === "{") d++; else if (t === "}") d--;
      if (d === 0 && /^\s+and\s+$/i.test(t)) { out.push(cur); cur = ""; } else cur += t;
    }
    out.push(cur);
    return out.map((a) => detex(a).trim()).filter((a) => a && a.toLowerCase() !== "others");
  }

  /* ------------------------------------------------------------------ RIS */
  CP.parseRIS = function (text) {
    const out = [];
    let r = null;
    for (const line of text.split(/\r?\n/)) {
      const m = /^([A-Z][A-Z0-9])  -\s?(.*)$/.exec(line);
      if (!m) { if (r && r._last && line.trim()) r[r._last][r[r._last].length - 1] += " " + line.trim(); continue; }
      const [, tag, val] = m;
      if (tag === "TY") { r = { TY: [val] }; continue; }
      if (!r) continue;
      if (tag === "ER") { out.push(risWork(r)); r = null; continue; }
      (r[tag] = r[tag] || []).push(val.trim()); r._last = tag;
    }
    if (r) out.push(risWork(r));
    return out;
  };
  function risWork(r) {
    const g = (...tags) => { for (const t of tags) if (r[t] && r[t][0]) return r[t][0]; return null; };
    return CP.makeWork({
      title: g("TI", "T1", "CT"), year: (/\d{4}/.exec(g("PY", "Y1", "DA") || "") || [])[0],
      venue: g("JO", "T2", "JF", "JA", "BT"), type: (g("TY") || "").toLowerCase(), doi: g("DO") || (CP.DOI_RE.exec(g("UR") || "") || [])[1],
      abstract: g("AB", "N2"), keywords: r.KW || [], url: g("UR", "L2"),
      authors: (r.AU || r.A1 || []).map((a) => CP.splitName(a)), from: "ris",
    });
  }

  /* ------------------------------------------------------------------ CSL-JSON */
  CP.parseCSLJSON = function (text) {
    let d = JSON.parse(text);
    if (!Array.isArray(d)) d = d.items || d.results || [d];
    return d.filter((x) => x && (x.title || x.DOI)).map((x) => CP.makeWork({
      title: Array.isArray(x.title) ? x.title[0] : x.title,
      year: ((x.issued || x.published || {})["date-parts"] || [[]])[0][0],
      venue: [].concat(x["container-title"] || [])[0], type: x.type, doi: x.DOI, abstract: stripTags(x.abstract),
      keywords: [].concat(x.keyword || x.subject || []).join(";").split(/[;,]/), url: x.URL,
      authors: (x.author || []).map((a) => ({ name: a.literal || [a.given, a.family].filter(Boolean).join(" "),
        family: a.family || a.literal || "", given: a.given || "", orcid: a.ORCID })),
      from: "csl-json",
    }));
  };
  function stripTags(s) { return s ? String(s).replace(/<[^>]+>/g, " ") : null; }

  /* ------------------------------------------------------------------ credit-profile .jsonl */
  CP.parseJSONL = function (text) {
    const out = []; let who = null;
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      const r = JSON.parse(line);
      if (r._author) { CP.checkFormat("jsonl", r.format === undefined ? 0 : r.format); who = r._author; continue; }
      const sf = r.subfield;
      out.push(CP.makeWork({
        title: r.title, year: r.year, type: r.type, doi: r.doi, openalex: r.openalex,
        venue: r.venue, cited: r.cited, oa: r.oa ? { status: r.oa } : null,
        authors: (r.contributors || []).map((c) => ({ name: c.name, family: c.family, given: "", orcid: c.orcid, roles: c.roles, degree: c.degree, corresponding: c.corresponding })),
        corresponding: r.corresponding,
        nAuthors: r.n_authors, position: r.position, target: r.target_index, statement: r.statement,
        subjects: sf ? [{ sub: String(sf.id), score: 1, how: "openalex" }] : [], from: "credit-profile",
      }));
      const w = out[out.length - 1];
      if (r.roles_from === "statement" && w.hasRoles) w.rolesFrom = "statement";   // read by the CLI from a statement
    }
    if (who) out.author = { name: who.name, names: who.names || [who.name], orcid: who.orcid, openalex: who.id, fromFile: true };
    return out;
  };

  /* ------------------------------------------------------------------ JATS XML */
  // Regex-level reader: JATS front matter is regular enough, and DOMParser does not
  // exist under Node or in extension service workers.
  // (?=[\s>]) not \b: "\b" would let <fn> match <fn-group> and <contrib> match <contrib-group>
  const tagRe = (t) => new RegExp("<" + t + "(?=[\\s>])([^>]*)>([\\s\\S]*?)</" + t + ">", "g");
  const first = (xml, t) => { const m = tagRe(t).exec(xml); return m ? m[2] : null; };
  const all = (xml, t) => [...xml.matchAll(tagRe(t))].map((m) => ({ attrs: m[1], body: m[2] }));
  const attr = (attrs, name) => { const m = new RegExp("(?:^|\\s)(?:[\\w-]+:)?" + name + '\\s*=\\s*["\']([^"\']*)', "i").exec(attrs || ""); return m ? m[1] : null; };
  const txt = (s) => s == null ? "" : CP.decodeEntities(String(s).replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

  CP.parseJATS = function (xml) {
    xml = xml.replace(/<!DOCTYPE[^>]*>/, "").replace(/<(\/?)[\w-]+:([\w-]+)/g, "<$1$2");  // drop namespaces
    const meta = first(xml, "article-meta") || xml;
    const authors = [];
    // a <contrib> without contrib-type takes its group's: PLOS lists the academic editor in
    // <contrib-group content-type="editor">, and that person is not an author
    const groups = all(meta, "contrib-group"), contribs = (groups.length ? groups : [{ attrs: "", body: meta }])
      .flatMap((g) => all(g.body, "contrib").map((c) => [c, attr(g.attrs, "content-type") || "author"]));
    for (const [c, gtype] of contribs) {
      if (!["author", "authors"].includes((attr(c.attrs, "contrib-type") || gtype).toLowerCase())) continue;
      const fam = txt(first(c.body, "surname")), giv = txt(first(c.body, "given-names"));
      let orcid = null;
      for (const id of all(c.body, "contrib-id")) orcid = orcid || CP.bareOrcid(txt(id.body));
      const roles = [], degree = {};
      for (const r of all(c.body, "role")) {
        const uri = attr(r.attrs, "vocab-term-identifier") || attr(r.attrs, "content-type") || "";
        const deg = attr(r.attrs, "degree-contribution") || attr(r.attrs, "specific-use");
        for (const s of CP.roleSlugs(attr(r.attrs, "vocab-term") || txt(r.body), uri))
          if (!roles.includes(s)) { roles.push(s); if (deg) degree[s] = deg; }
      }
      const corresponding = attr(c.attrs, "corresp") === "yes" || all(c.body, "xref").some((x) => attr(x.attrs, "ref-type") === "corresp") || null;
      authors.push({ name: [giv, fam].filter(Boolean).join(" ") || txt(first(c.body, "collab")), family: fam, given: giv, orcid, roles, degree, corresponding });
    }
    if (!authors.some((a) => a.corresponding)) correspFromNote(authors, xml);
    let statement = null;
    const body = (s) => txt(s.replace(tagRe("title"), " "));   // the section's text without its heading
    for (const fn of all(xml, "fn")) if (attr(fn.attrs, "fn-type") === "con") { statement = body(fn.body); break; }
    // <sec>, or <notes> as MDPI uses in PMC: <notes><title>Author Contributions</title>
    if (!statement) for (const s of all(xml, "sec").concat(all(xml, "notes"))) {
      if (/contribution/i.test(attr(s.attrs, "sec-type") || attr(s.attrs, "notes-type") || "") || statementHead(txt(first(s.body, "title")).trim()))   // not "... fractional contributions"
        { statement = body(s.body); break; }
    }
    const ids = all(meta, "article-id"), id = (t) => (ids.find((x) => attr(x.attrs, "pub-id-type") === t) || {}).body;
    const title = txt(first(first(meta, "title-group") || meta, "article-title"));
    if (!title && !authors.length) return null;
    const pd = all(meta, "pub-date").map((p) => txt(first(p.body, "year"))).filter(Boolean);
    return CP.makeWork({
      title, doi: txt(id("doi")), year: pd.sort()[0], venue: txt(first(xml, "journal-title")),
      abstract: txt(first(meta, "abstract")), keywords: all(meta, "kwd").map((k) => txt(k.body)),
      authors, statement: statement && statement.slice(0, 4000), type: "article", from: "jats",
    });
  };

  /* ------------------------------------------------------------------ Elsevier full-text XML */
  /** Elsevier's full-text XML (its text-and-data-mining API): <ce:author> holds <ce:contributor-role
      role="http://credit.niso.org/contributor-roles/...">. Port of credit_profile.roles_from_elsevier. -> Work */
  CP.parseElsevierXML = function (xml) {
    const tx = (x) => CP.decodeEntities(String(x || "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
    const tag = (t, x) => (new RegExp(`<${t}\\b[^>]*>([\\s\\S]*?)</${t}>`).exec(x) || [])[1] || "";
    const authors = [];
    for (const group of xml.match(/<ce:author-group\b[\s\S]*?<\/ce:author-group>/g) || []) {
      for (const [, attrs, body] of group.matchAll(/<ce:author(?=[\s>])([^>]*)>([\s\S]*?)<\/ce:author>/g)) {   // not <ce:author-group>
        const given = tx(tag("ce:given-name", body)), family = tx(tag("ce:surname", body)), roles = [];
        for (const [, uri, label] of body.matchAll(/<ce:contributor-role\b[^>]*?role="([^"]*)"[^>]*>([\s\S]*?)<\/ce:contributor-role>/g)) {
          const r = CP.roleSlug(tx(label), uri);
          if (r && !roles.includes(r)) roles.push(r);
        }
        const orcid = (/\borcid="([^"]+)"/.exec(attrs) || [])[1];
        authors.push({ name: [given, family].filter(Boolean).join(" "), family, given, orcid, roles });
      }
    }
    let statement = null;                  // "CRediT authorship contribution statement", as text
    for (const [, title, body] of xml.matchAll(/<ce:section-title\b[^>]*>([\s\S]*?)<\/ce:section-title>([\s\S]*?)<\/ce:section>/g))
      if (statementHead(tx(title))) { statement = tx(body).slice(0, 4000); break; }
    if (!authors.length && !statement) return null;
    const year = (/\b(?:1[89]|20)\d\d\b/.exec(tag("prism:coverDate", xml)) || [])[0];
    return CP.makeWork({ title: tx(tag("dc:title", xml)) || null, doi: tx(tag("prism:doi", xml)) || null, year, venue: tx(tag("prism:publicationName", xml)) || null,
      abstract: tx(tag("dc:description", xml)) || null, authors, statement, type: "article", from: "elsevier" });
  };

  /* ------------------------------------------------------------------ Crossref REST /works message */
  /** Port of credit_profile.roles_from_crossref. author[].role = [{vocabulary: "crossref" | "credit", role}];
      only the credit vocabulary is CRediT. -> Work (hasRoles false when nothing was deposited) */
  CP.parseCrossref = function (msg) {
    const authors = (msg.author || []).map((a) => {
      const roles = [], degree = {};
      for (const r of [].concat(a.role || [])) {
        if (r && typeof r === "object" && String(r.vocabulary || r.vocab || "credit").toLowerCase() !== "credit") continue;
        const s = typeof r === "object" ? CP.roleSlug(r.role || r.type || r.name || "", r.uri || r["vocabulary-term"] || r.id || "") : CP.roleSlug(String(r));
        if (s && !roles.includes(s)) { roles.push(s); if (r.degree || r["specific-use"]) degree[s] = r.degree || r["specific-use"]; }
      }
      return { name: [a.given, a.family].filter(Boolean).join(" ") || a.name || "", family: a.family || a.name || "", given: a.given || "",
               orcid: a.ORCID || null, roles, degree };
    });
    const dp = ((msg.published || msg.issued || {})["date-parts"] || [[]])[0];
    return CP.makeWork({ title: [].concat(msg.title || [])[0], doi: msg.DOI, year: dp[0], venue: [].concat(msg["container-title"] || [])[0],
      authors, type: msg.type, from: "crossref" });
  };

  /* ------------------------------------------------------------------ article web pages (saved .html) */
  // A publisher's article page, saved from the browser or read by the extension. Two shapes of roles:
  //   per author (eLife "Contribution", PLOS "Roles", IOP "ROLES"): a list of CRediT labels shortly
  //     after the author's name;
  //   a statement under "Author contributions" / "CRediT authorship contribution statement"
  //     (MDPI, Elsevier, Springer), read by CP.parseStatement.
  // Metadata from <meta name="citation_*">, else Dublin Core and JSON-LD. Port: credit_profile.parse_article_html;
  // both are held to tests/fixtures/article_html.json.
  // the heading, then a colon or period, its own line, or the statement run on after it ("Author contributions
  // Conceptualization: MS, ..."; the next word is capitalised, unlike "author contributions to ...")
  const STATEMENT_HEAD = /^(?:(?:authors?['’]?s?['’]? contributions?(?:\s+statement)?|credit authorship contribution statement)(?:\s*[:.]\s*|\s+|\s*$)|contributions(?:\s*:\s*|\.?\s*$))(.*)$/i;
  /** A statement heading at the start of line -> its match ([1]: the text after it), else null. Run on without
      a colon or period, the text must start with a capital: "author contributions are listed below" is body text. */
  const statementHead = (line) => {
    const m = STATEMENT_HEAD.exec(line);
    if (!m || !/^[A-Z]/.test(line)) return null;
    const sep = line.slice(0, line.length - m[1].length).trimEnd();
    return m[1] && !/[:.]$/.test(sep) && !/^[A-Z]/.test(m[1]) ? null : m;
  };
  const ROLE_LABEL = /^(?:roles?|contributions?)\s*:?\s*(.*)$/i;

  /** HTML -> visible text, one line per block element */
  CP.htmlLines = function (html) {
    return CP.decodeEntities(String(html)
      .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(?:br|hr)\b[^>]*>|<\/?(?:p|div|li|ul|ol|h[1-6]|dt|dd|dl|section|article|header|footer|tr|td|th|table|blockquote|figure|figcaption|aside|nav)\b[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, " ")).split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  };

  /** "Conceptualization, Data curation" -> slugs, only when every part is a CRediT role */
  CP.roleLine = function (line) {
    const parts = line.split(/\s*[,;]\s*/).filter(Boolean), slugs = parts.map((p) => CP.roleSlug(p.replace(/[—–-]/g, " ")));
    return parts.length && slugs.every(Boolean) ? [...new Set(slugs)] : null;
  };

  /** Roles listed per author: a role line (after a "Roles"/"Contribution" label, or 2+ roles) belongs
      to the nearest author name above it, with no other role line in between. -> roles per author, or null */
  CP.rolesFromLines = function (lines, authors) {
    // the name may also be written family first, as the metadata had it: "Deepika K S" was split as
    // "S. Deepika K" (the trailing capital read as an initial), "Doe Jane" is Jane Doe
    const names = new Map(), out = authors.map(() => []);
    authors.forEach((a, i) => new Set([CP.fold(a.name), CP.fold(`${a.family || ""} ${a.given || ""}`)]).forEach((v) => {
      if (v) names.set(v, (names.get(v) || new Set()).add(i));
    }));
    let any = false, prevEnd = -1;
    lines.forEach((line, k) => {
      const lab = ROLE_LABEL.exec(line), labelled = !!(lab && lab[1]) || (k > 0 && /^(?:roles?|contributions?)\s*:?$/i.test(lines[k - 1]));
      const slugs = CP.roleLine(lab && lab[1] ? lab[1] : line);
      if (!slugs || (!labelled && slugs.length < 2)) return;
      for (let j = k - 1; j > prevEnd && j >= k - 15; j--) {
        const hit = names.get(CP.fold(lines[j].replace(/[\d*†‡§,]+$/, "")));
        if (hit && hit.size === 1) { const [i] = hit; slugs.forEach((x) => out[i].includes(x) || out[i].push(x)); any = true; break; }
      }
      prevEnd = k;
    });
    return any ? out : null;
  };

  /** Statement text after an "Author contributions" heading (same line or the next block). */
  CP.statementFromLines = function (lines) {
    for (let k = 0; k < lines.length; k++) {
      const m = statementHead(lines[k].trim());   // a heading, not "contributions" wrapped in body text
      if (m) return (m[1] || lines[k + 1] || "").slice(0, 4000) || null;
    }
    return null;
  };

  CP.parseArticleHTML = function (html) {
    const metas = [...String(html).matchAll(/<meta\b([^>]*)>/gi)].map((m) => ({
      k: (attr(m[1], "name") || attr(m[1], "property") || "").toLowerCase(), v: CP.decodeEntities(attr(m[1], "content") || "") }));
    const meta = (...ks) => { for (const k of ks) { const x = metas.find((m) => m.k === k && m.v); if (x) return x.v; } return null; };
    let ld = {};
    for (const m of String(html).matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
      try { const d = [].concat(JSON.parse(m[1])).find((x) => x && (x.author || x.headline)); if (d) { ld = d; break; } } catch (e) { /* not JSON */ }
    }
    // authors: citation_author (each followed by its own citation_author_orcid), else JSON-LD, else Dublin Core
    let authors = [];
    for (const m of metas) {
      if (m.k === "citation_author") authors.push({ name: m.v, orcid: null });
      else if (m.k === "citation_author_orcid" && authors.length) authors[authors.length - 1].orcid = CP.bareOrcid(m.v);
    }
    if (!authors.length) authors = [].concat(ld.author || []).map((a) => ({ name: typeof a === "string" ? a : a.name || "", orcid: CP.bareOrcid(a.identifier || a["@id"] || "") })).filter((a) => a.name);
    if (!authors.length) authors = metas.filter((m) => m.k === "dc.creator" || m.k === "dc.contributor").map((m) => ({ name: m.v, orcid: null }));
    authors = authors.map((a) => Object.assign(CP.splitName(a.name, { initialsLast: false }), { orcid: a.orcid }));
    const doi = CP.normDoi(meta("citation_doi", "prism.doi", "dc.identifier", "bepress_citation_doi") || "");
    const title = meta("citation_title", "dc.title") || ld.headline || meta("og:title");
    if (!doi && !title) return null;
    const lines = CP.htmlLines(html), roles = authors.length ? CP.rolesFromLines(lines, authors) : null;
    const date = meta("citation_publication_date", "citation_date", "citation_online_date", "dc.date", "prism.publicationdate") || ld.datePublished || "";
    return CP.makeWork({
      title, doi, year: (/\b(1[89]|20)\d\d\b/.exec(date) || [])[0], venue: meta("citation_journal_title", "prism.publicationname"),
      authors: authors.map((a, i) => Object.assign(a, { roles: roles ? roles[i] : [] })),
      statement: CP.statementFromLines(lines), url: meta("citation_abstract_html_url", "og:url"), type: "article", from: "html",
    });
  };

  /** MDPI-style <corresp>: "*Correspondence: a.arabameri@modares.ac.ir (A.A.); x@y.vn (Q.B.P.)". Initials first,
      then the e-mail name when initials are ambiguous. Marks authors only when every address resolves. */
  function correspFromNote(authors, xml) {
    const note = all(xml, "corresp").map((c) => txt(c.body)).join(" ");
    const pairs = [...note.matchAll(/([\w.+-]+)@[\w.-]+\s*\(([^)]+)\)/g)];
    if (!pairs.length) return;
    const hits = pairs.map(([, user, ini]) => {
      const i = whoIs(authors, ini);
      if (i != null) return i;
      const u = CP.fold(user.replace(/[._-]/g, " ")).replace(/ /g, "");
      const by = authors.map((a, k) => (CP.fold(a.family || CP.splitName(a.name).family).replace(/ /g, "").length > 2 && u.includes(CP.fold(a.family || CP.splitName(a.name).family).replace(/ /g, "")) ? k : -1)).filter((k) => k >= 0);
      return by.length === 1 ? by[0] : null;
    });
    if (hits.every((i) => i != null)) authors.forEach((a, k) => (a.corresponding = hits.includes(k)));
  }

  /* ------------------------------------------------------------------ plain text */
  // A pasted reference list (APA, Vancouver, numbered, ...) or one DOI per line.
  CP.parseRefText = function (text) {
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    let entries;
    if (lines.length && lines.every((l) => /^(doi:\s*|https?:\/\/(dx\.)?doi\.org\/)?10\.\d{4,9}\/\S+$/i.test(l))) entries = lines;
    else if (/\n\s*\n/.test(text)) entries = text.split(/\n\s*\n/).map((e) => e.replace(/\s*\n\s*/g, " ").trim());
    else if (lines.filter((l) => /^(\[\d+\]|\d+[.)])\s/.test(l)).length >= lines.length / 2) {
      entries = [];
      for (const l of lines) /^(\[\d+\]|\d+[.)])\s/.test(l) || !entries.length ? entries.push(l) : (entries[entries.length - 1] += " " + l);
    } else entries = lines;
    return entries.map(parseReference).filter(Boolean);
  };

  function parseReference(e) {
    e = e.replace(/^(\[\d+\]|\d+[.)])\s+/, "").trim();
    const doi = CP.normDoi(e);
    let rest = e.replace(/\s*(doi:\s*|https?:\/\/(dx\.)?doi\.org\/)?10\.\d{4,9}\/\S+/i, "").replace(/https?:\/\/\S+/g, "").trim();
    if (!rest || rest.length < 8) return doi ? CP.makeWork({ doi, from: "text" }) : null;
    let authorsPart = "", title = "", venue = "", year = null;
    const apa = /^(.+?)\s*\((\d{4})[a-z]?(?:,[^)]*)?\)\.?\s*(.*)$/.exec(rest);
    if (apa) {                                  // Doe, J., & Roe, R. (2020). Title. Journal, 1(2).
      authorsPart = apa[1]; year = apa[2];
      [title, venue] = sentences(apa[3]);
    } else {                                    // Doe J, Roe R. Title. Journal. 2020;1:2.
      // Vancouver initials carry no dots, so "Roe R." ends the author list, not an initial
      const v = /^((?:[\p{L}'’ -]+ [A-Z]{1,3}, )*[\p{L}'’ -]+ [A-Z]{1,3}(?:,? et al)?)\.\s+(.*)$/u.exec(rest);
      const parts = v ? [v[1]].concat(sentences(v[2])) : sentences(rest);
      authorsPart = parts[0] || ""; title = parts[1] || ""; venue = parts[2] || "";
      year = (/\b(19|20)\d{2}\b/.exec(rest) || [])[0];
    }
    const authors = splitRefAuthors(authorsPart);
    if (!authors.length && !doi) return null;
    return CP.makeWork({ doi, title, year, venue: venue.replace(/[,;]?\s*\d.*$/, ""), authors, from: "text" });
  }

  /** Split on ". " that ends a sentence, not an initial ("J. Doe") or abbreviation. */
  function sentences(s) {
    const out = []; let cur = "";
    for (const tok of s.split(/(?<=[.?!])\s+/)) {
      cur += (cur ? " " : "") + tok;
      if (!/(\b[A-Z]|\bet al|\b(?:vol|no|pp|eds?|Jr|Dr))\.$/.test(cur)) { out.push(cur.replace(/[.]$/, "")); cur = ""; }
    }
    if (cur) out.push(cur);
    return out;
  }

  function splitRefAuthors(s) {
    s = s.replace(/\bet al\.?/g, "").replace(/\s*(?:,\s*)?(?:&|\band\b)\s*/g, ", ").replace(/[,.\s]+$/, "");
    if (!s) return [];
    // "Doe, J. A., Roe, R." -> pairs of (family, initials)
    const pairs = [...s.matchAll(/([^,]+?),\s*((?:[A-Z][a-z]?\.?[\s-]*){1,4})(?=,|$)/g)];
    if (pairs.length && pairs.map((m) => m[0]).join(",").replace(/\s|,/g, "") === s.replace(/\s|,/g, ""))
      return pairs.map((m) => ({ family: m[1].trim(), given: m[2].trim(), name: m[2].trim() + " " + m[1].trim() }));
    return s.split(/\s*[,;]\s*/).filter((x) => /[A-Za-z]/.test(x) && x.split(" ").length <= 5).map((x) => CP.splitName(x));
  }
})(globalThis.CP = globalThis.CP || {});
