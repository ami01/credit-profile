/* credit-profile core: who is the target author on each paper. */
(function (CP) {
  "use strict";

  /** Index of the target among authors -> [index, how] ; how in orcid | name | null.
      A name match must be unique on the paper: two "J. Doe"s give no match. */
  CP.matchAuthor = function (target, authors) {
    const orcid = CP.bareOrcid(target.orcid);
    if (orcid) {
      const i = authors.findIndex((a) => a.orcid === orcid);
      if (i >= 0) return [i, "orcid"];
    }
    const names = (target.names || [target.name]).filter(Boolean).map((n) => {
      const s = CP.splitName(n); return { full: CP.fold(s.name), fam: CP.fold(s.family), ini: CP.fold(s.given).slice(0, 1) };
    });
    const hits = [], exact = [];
    authors.forEach((a, i) => {
      const fam = CP.fold(a.family || CP.splitName(a.name).family), full = CP.fold(a.name);
      const ini = CP.fold(a.given || CP.splitName(a.name).given).slice(0, 1);
      if (!fam) return;
      // an author with a different ORCID is someone else, whatever the name says
      if (orcid && a.orcid && a.orcid !== orcid) return;
      if (names.some((t) => t.full === full)) exact.push(i);
      if (names.some((t) => t.full === full || (t.fam === fam && (!t.ini || !ini || t.ini === ini)))) hits.push(i);
    });
    if (hits.length === 1) return [hits[0], "name"];
    return exact.length === 1 ? [exact[0], "name"] : [null, null];
  };

  /** Set w.target, w.targetHow and w.position on every work for this person. */
  CP.attachTarget = function (works, target) {
    for (const w of works) {
      if (w.authors.length) {
        // the .jsonl's stored index came from OpenAlex author ids: trust it for that file's own author only
        const keep = w.storedTarget != null && target.fromFile;
        const [i, how] = keep ? [w.storedTarget, "openalex"] : CP.matchAuthor(target, w.authors);
        w.target = i; w.targetHow = how;
        w.position = i != null ? CP.slot(i, w.authors.length) : target.fromFile ? w.storedPosition : null;
      } else {
        w.target = null;
        w.position = target.fromFile ? w.storedPosition : null;
        w.targetHow = w.position ? "openalex" : null;
      }
      // corresponding: true / false when the source flags someone as corresponding, null when it flags nobody
      const known = w.authors.some((a) => a.corresponding === true);
      w.corresponding = target.fromFile && w.storedCorresponding != null ? w.storedCorresponding
        : w.target != null && known ? w.authors[w.target].corresponding === true : null;
      w.roles = w.target != null && w.authors[w.target] ? w.authors[w.target].roles : [];
      w.degree = w.target != null && w.authors[w.target] ? w.authors[w.target].degree : {};
    }
    return works;
  };

  /** Is this one person's publication list? The owner (after attachTarget) should be on most of
      the papers that list authors. -> {on, of, share, mixed}; mixed when 5+ papers list authors and
      the owner is on fewer than half: a lab's, a journal's or a search's list, not a person's. */
  CP.ownerShare = function (works) {
    const listed = works.filter((w) => w.authors.length), of = listed.length;
    const on = listed.filter((w) => w.target != null).length;
    return { on, of, share: of ? on / of : 1, mixed: of >= 5 && on < of / 2 };
  };

  /** Likely owners of a publication list: author names ranked by how many papers they appear on. */
  CP.authorCandidates = function (works, limit = 8) {
    const c = new Map();
    for (const w of works) {
      const seen = new Set();
      for (const a of w.authors) {
        const k = CP.nameKey(a);
        if (!k || seen.has(k)) continue;
        seen.add(k);
        const e = c.get(k) || { key: k, n: 0, names: new Map(), orcid: null };
        e.n++; e.orcid = e.orcid || a.orcid;
        e.names.set(a.name, (e.names.get(a.name) || 0) + 1);
        c.set(k, e);
      }
    }
    return [...c.values()].sort((a, b) => b.n - a.n).slice(0, limit).map((e) => {
      const names = [...e.names.entries()].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length).map((x) => x[0]);
      return { name: names[0], names, orcid: e.orcid, papers: e.n };
    });
  };
})(globalThis.CP = globalThis.CP || {});
