// Offline tests for the extension's lookup. Run: node --test extension/test
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("fs"), path = require("path");
const ROOT = path.join(__dirname, "..", "..");
for (const f of ["web/core/util.js", "web/core/importers.js", "web/core/match.js", "extension/lookup.js"])
  (0, eval)(fs.readFileSync(path.join(ROOT, f), "utf8"));
const CP = globalThis.CP;
const pages = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(ROOT, "tests/fixtures/article_html.json"), "utf8")).cases.map((c) => [c.expect.doi, c.html]));
const crossref = JSON.parse(fs.readFileSync(path.join(ROOT, "tests/fixtures/crossref_roles.json"), "utf8")).cases;

/** fetch stand-in: url substring -> {status, body}; anything else is a 404. Records the calls. */
function fakeFetch(routes) {
  const calls = [];
  const f = async (url) => {
    calls.push(url);
    const k = Object.keys(routes).find((k) => url.includes(k)), r = k ? routes[k] : { status: 404 };
    return { status: r.status || 200, ok: (r.status || 200) < 400, json: async () => r.body, text: async () => r.body };
  };
  f.calls = calls;
  return f;
}
const JATS = `<?xml version="1.0"?><article><front><article-meta><article-id pub-id-type="doi">10.1000/epmc</article-id>
<title-group><article-title>Open paper</article-title></title-group><contrib-group>
<contrib contrib-type="author"><name><surname>Doe</surname><given-names>Jane</given-names></name><role vocab="credit">Software</role></contrib>
</contrib-group></article-meta></front></article>`;

test("roles listed on the page: no network at all", async () => {
  const f = fakeFetch({});
  const r = await CP.lookupArticle(pages["10.1088/1361-6501/aea4e3"], { fetch: f });
  assert.equal(r.source, "page");
  assert.equal(r.work.authors.filter((a) => a.roles.length).length, 6);
  assert.equal(f.calls.length, 0);
});

test("PDF viewer (page unreadable): DOI from the address, roles from Crossref", async () => {
  const c = crossref[0];
  const f = fakeFetch({ "api.crossref.org/works/10.3390": { body: { message: Object.assign({ DOI: c.doi, title: ["T"] }, c.message) } } });
  const r = await CP.lookupArticle(null, { url: "https://www.mdpi.com/x/pdf?doi=" + c.doi, fetch: f });
  assert.equal(r.source, "crossref");
  assert.deepEqual(r.work.authors.map((a) => a.roles), c.expect_roles);
  assert.equal(f.calls.length, 1);
});

test("no roles on the page or at Crossref: Europe PMC open-access full text", async () => {
  const f = fakeFetch({
    "api.crossref.org": { body: { message: { DOI: "10.1000/epmc", author: [{ given: "Jane", family: "Doe" }] } } },
    "rest/search": { body: { resultList: { result: [{ pmcid: "PMC1", isOpenAccess: "Y" }] } } },
    "PMC1/fullTextXML": { body: JATS },
  });
  const r = await CP.lookupArticle(null, { url: "https://doi.org/10.1000/epmc", fetch: f });
  assert.equal(r.source, "europepmc");
  assert.deepEqual(r.work.authors[0].roles, ["software"]);
});

test("Europe PMC search down: NCBI's ID converter finds the PMCID, the full text still comes from Europe PMC", async () => {
  const f = fakeFetch({
    "api.crossref.org": { body: { message: { DOI: "10.1000/epmc", author: [{ given: "Jane", family: "Doe" }] } } },
    "rest/search": { status: 503 },
    "idconv": { body: { records: [{ doi: "10.1000/epmc", pmcid: "PMC1" }] } },
    "PMC1/fullTextXML": { body: JATS },
  });
  const r = await CP.lookupArticle(null, { url: "https://doi.org/10.1000/epmc", fetch: f });
  assert.equal(r.source, "europepmc");
  assert.deepEqual(r.work.authors[0].roles, ["software"]);
});

test("a service down is reported, not fatal; nothing found -> source null with what was tried", async () => {
  const f = fakeFetch({ "api.crossref.org": { status: 503 }, "rest/search": { body: { resultList: { result: [] } } } });
  const r = await CP.lookupArticle(pages["10.1186/s12870-025-06100-0"], { fetch: f });
  assert.equal(r.source, null);
  assert.equal(r.work.doi, "10.1186/s12870-025-06100-0");   // the page's metadata is kept
  assert.deepEqual(r.tried.map((t) => t.outcome), ["statement, but not CRediT roles", "unavailable (HTTP 503)", "no open-access full text"]);
});

test("DOI from a page address: query strings and page suffixes are not part of it", () => {
  for (const [url, doi] of [
    ["https://journals.plos.org/plosone/article/file?id=10.1371/journal.pone.0267212&type=printable", "10.1371/journal.pone.0267212"],
    ["https://www.frontiersin.org/articles/10.3389/fpls.2023.1151030/full", "10.3389/fpls.2023.1151030"],
    ["https://onlinelibrary.wiley.com/doi/epdf/10.1111/plb.70123", "10.1111/plb.70123"],
    ["https://www.tandfonline.com/doi/pdf/10.1080/19475705.2021.1920480?needAccess=true", "10.1080/19475705.2021.1920480"],
    ["https://link.springer.com/article/10.1186/s12870-025-06100-0#Sec2", "10.1186/s12870-025-06100-0"],
    ["https://doi.org/10.1002%2Fsmll.202470262", "10.1002/smll.202470262"],
    ["https://example.org/blog", null]]) assert.equal(CP.doiFromUrl(url), doi, url);
});

test("no DOI anywhere: says so without asking any service", async () => {
  const f = fakeFetch({});
  const r = await CP.lookupArticle("<html><head><title>Blog</title></head><body>Hi</body></html>", { url: "https://example.org/blog", fetch: f });
  assert.equal(r.note, "No DOI found on this page.");
  assert.equal(f.calls.length, 0);
});

test("collected rows load in the report page with their roles", async () => {
  const r = await CP.lookupArticle(pages["10.3390/w12061549"], { fetch: fakeFetch({}) });   // MDPI statement
  const row = CP.workToRow(r.work, r.source);
  const [w] = CP.parseJSONL(JSON.stringify(row));
  assert.equal(w.doi, "10.3390/w12061549");
  assert.deepEqual(w.authors.map((a) => a.roles), r.work.authors.map((a) => a.roles));
  assert.equal(w.rolesFrom, "statement");
});
