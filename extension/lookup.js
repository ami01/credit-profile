/* credit-profile extension: CRediT roles for one article. Same order as the CLI's fetch:
   the page itself, then Crossref, then Europe PMC full text. Runs in the popup, and under
   Node for tests (fetch is passed in). Needs web/core util.js, importers.js, match.js. */
(function (CP) {
  "use strict";
  const EPMC = "https://www.ebi.ac.uk/europepmc/webservices/rest/";

  async function get(fetch, url, as = "json") {
    const r = await fetch(url, { headers: { Accept: as === "json" ? "application/json" : "application/xml" } });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error("HTTP " + r.status);
    return as === "json" ? r.json() : r.text();
  }

  /** html: the open page (null when it cannot be read, e.g. the PDF viewer); url: the tab's address.
      -> {work, source: "page" | "crossref" | "europepmc" | null, tried: [{source, outcome}]} */
  CP.lookupArticle = async function (html, { url = "", fetch = globalThis.fetch } = {}) {
    const tried = [], page = html ? CP.parseArticleHTML(html) : null;
    if (page && page.hasRoles) {
      tried.push({ source: "page", outcome: page.rolesFrom === "statement" ? "roles from its Author contributions statement" : "roles listed per author" });
      return { work: page, source: "page", tried };
    }
    tried.push({ source: "page", outcome: !html ? "could not be read" : page ? (page.statement ? "statement, but not CRediT roles" : "no roles listed") : "not an article page" });
    const doi = (page && page.doi) || CP.normDoi(url);
    if (!doi) return { work: page, source: null, tried, note: "No DOI found on this page." };
    let meta = page;
    try {
      const m = await get(fetch, "https://api.crossref.org/works/" + encodeURIComponent(doi));
      const w = m && CP.parseCrossref(m.message);
      if (w && w.hasRoles) { tried.push({ source: "crossref", outcome: "roles deposited by the publisher" }); return { work: fill(w, page), source: "crossref", tried }; }
      tried.push({ source: "crossref", outcome: m ? "no roles deposited" : "DOI not registered with Crossref" });
      meta = meta || w;
    } catch (e) { tried.push({ source: "crossref", outcome: "unavailable (" + e.message + ")" }); }
    try {
      const q = await get(fetch, EPMC + "search?" + new URLSearchParams({ query: `DOI:"${doi}"`, format: "json", resultType: "lite" }));
      const hit = ((q && q.resultList && q.resultList.result) || []).find((r) => r.pmcid && r.isOpenAccess === "Y");
      const xml = hit && await get(fetch, EPMC + hit.pmcid + "/fullTextXML", "xml");
      const w = xml && CP.parseJATS(xml);
      if (w && w.hasRoles) { tried.push({ source: "europepmc", outcome: w.rolesFrom === "statement" ? "roles from the statement in the full text" : "roles in the full text" }); return { work: fill(w, meta), source: "europepmc", tried }; }
      tried.push({ source: "europepmc", outcome: !hit ? "no open-access full text" : "full text without roles" });
      if (w && !meta) meta = w;
    } catch (e) { tried.push({ source: "europepmc", outcome: "unavailable (" + e.message + ")" }); }
    return { work: meta, source: null, tried };
  };

  /** keep the source's authors and roles, fill title/year/venue/DOI from the other record */
  function fill(w, other) {
    if (other) for (const f of ["doi", "title", "year", "venue", "url"]) if (w[f] == null && other[f] != null) w[f] = other[f];
    if (other && other.statement && !w.statement) w.statement = other.statement;
    return w;
  }

  /** a Work -> one credit-profile .jsonl row, for the report page (no target: the page finds the owner) */
  CP.workToRow = function (w, source) {
    return { doi: w.doi, title: w.title, year: w.year, venue: w.venue, type: w.type || "article", url: w.url || null,
      n_authors: w.authors.length, position: null, target_index: null, source, roles_from: w.rolesFrom === "statement" ? "statement" : "structured",
      statement: w.statement, contributors: w.authors.map((a) => ({ name: a.name, family: a.family, given: a.given, orcid: a.orcid, roles: a.roles, degree: a.degree })) };
  };
})(globalThis.CP = globalThis.CP || {});
