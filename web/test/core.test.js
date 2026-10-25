// Offline tests for the JS core. Run: node --test web/test
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("fs"), path = require("path");
const ROOT = path.join(__dirname, "..");
for (const f of ["data/lexicon.js", "core/util.js", "core/importers.js", "core/match.js", "core/subjects.js", "core/analyze.js"])
  (0, eval)(fs.readFileSync(path.join(ROOT, f), "utf8"));
const CP = globalThis.CP;

test("fold, ORCID, DOI, role slugs", () => {
  assert.equal(CP.fold("Müller-Lüdenscheidt"), "muller ludenscheidt");
  assert.equal(CP.bareOrcid("https://orcid.org/0000-0002-1825-009x"), "0000-0002-1825-009X");
  assert.equal(CP.normDoi("https://doi.org/10.1371/Journal.PONE.0267212."), "10.1371/journal.pone.0267212");
  assert.equal(CP.roleSlug("Writing – review & editing"), "writing-review-editing");
  assert.equal(CP.roleSlug("", "https://credit.niso.org/contributor-roles/data-curation/"), "data-curation");
  assert.equal(CP.roleSlug("Visualisation"), "visualization");
  assert.deepEqual(CP.roleSlugs("Conceptualization, Data curation; Software"), ["conceptualization", "data-curation", "software"]);
  assert.equal(CP.roleSlug("author"), null);
});

test("splitName handles comma, Vancouver, particles", () => {
  assert.deepEqual(CP.splitName("Doe, Jane A."), { name: "Jane A. Doe", family: "Doe", given: "Jane A." });
  assert.equal(CP.splitName("Doe JA").family, "Doe");
  assert.equal(CP.splitName("Ludwig van Beethoven").family, "van Beethoven");
  // a run of single capitals after a given name is the family name; one trailing capital is ambiguous
  assert.deepEqual(CP.splitName("Deepika K S"), { name: "Deepika K S", family: "K S", given: "Deepika" });
  assert.equal(CP.splitName("Sravani V").family, "Sravani");                               // reference list: "Doe J"
  assert.deepEqual(CP.splitName("Sravani V", { initialsLast: false }), { name: "Sravani V", family: "V", given: "Sravani" });
});

test("BibTeX: braces, quotes, @string, accents, WoS ORCIDs, and-splitting", () => {
  const bib = `@string{jgr = "J. Geophys. Res."}
@comment{ignored}
@article{a1,
  author = {M{\\"u}ller, Anna and Roe, Richard and {World Meteorological Organization}},
  title = {{Monsoon} rainfall and the {Madden--Julian} oscillation},
  journal = jgr, year = 2021, doi = {10.1029/2021JD000001},
  abstract = "Reanalysis {data} show convective precipitation",
  keywords = {monsoon; MJO},
  ORCID-Numbers = {Muller, Anna/0000-0002-1825-0097}
}
@inproceedings{a2, author="Doe, J.", title="Trapped ions", booktitle={Proc. Optics}, year={2019}}`;
  const ws = CP.parseBibTeX(bib);
  assert.equal(ws.length, 2);
  const [a, b] = ws;
  assert.equal(a.title, "Monsoon rainfall and the Madden–Julian oscillation");
  assert.equal(a.venue, "J. Geophys. Res.");
  assert.equal(a.year, 2021);
  assert.equal(a.doi, "10.1029/2021jd000001");
  assert.equal(a.authors.length, 3);
  assert.equal(a.authors[0].family, "Müller");
  assert.equal(a.authors[0].orcid, "0000-0002-1825-0097");
  assert.deepEqual(a.keywords, ["monsoon", "MJO"]);
  assert.equal(b.venue, "Proc. Optics");
});

test("RIS with continuation lines", () => {
  const ris = "TY  - JOUR\nAU  - Doe, Jane\nAU  - Roe, R.\nTI  - Tropical cyclone\n  intensification\nPY  - 2020///\nJO  - Mon. Wea. Rev.\nDO  - 10.1175/MWR-D-19-0001.1\nKW  - cyclone\nER  - \n";
  const [w] = CP.parseRIS(ris);
  assert.equal(w.title, "Tropical cyclone intensification");
  assert.equal(w.year, 2020);
  assert.equal(w.authors.map((a) => a.family).join(","), "Doe,Roe");
  assert.equal(w.doi, "10.1175/mwr-d-19-0001.1");
});

test("plain text: DOI list, APA, Vancouver, numbered", () => {
  assert.deepEqual(CP.parseRefText("10.1000/abc\nhttps://doi.org/10.2000/DEF\ndoi:10.3000/x").map((w) => w.doi), ["10.1000/abc", "10.2000/def", "10.3000/x"]);
  const [apa] = CP.parseRefText("Doe, J. A., Roe, R., & Poe, E. (2020). Monsoon onset over Kerala. Journal of Climate, 33(4), 1-10. https://doi.org/10.1175/JCLI-D-19-1.1");
  assert.equal(apa.year, 2020);
  assert.equal(apa.title, "Monsoon onset over Kerala");
  assert.deepEqual(apa.authors.map((a) => a.family), ["Doe", "Roe", "Poe"]);
  assert.equal(apa.doi, "10.1175/jcli-d-19-1.1");
  const [van] = CP.parseRefText("Doe JA, Roe R. Laser cooling of trapped ions. Phys Rev A. 2018;97:1-5.");
  assert.equal(van.year, 2018);
  assert.equal(van.title, "Laser cooling of trapped ions");
  assert.deepEqual(van.authors.map((a) => a.family), ["Doe", "Roe"]);
  const nums = CP.parseRefText("1. Doe JA, Roe R. First paper. J A. 2018.\n2. Doe JA. Second paper\ncontinued here. J B. 2019.");
  assert.equal(nums.length, 2);
  assert.equal(nums[1].title, "Second paper continued here");
});

const JATS = `<?xml version="1.0"?><!DOCTYPE article PUBLIC "x" "y">
<article xmlns:xlink="http://www.w3.org/1999/xlink"><front><journal-meta><journal-title>PLOS ONE</journal-title></journal-meta>
<article-meta><article-id pub-id-type="doi">10.1371/journal.pone.1</article-id>
<title-group><article-title>Rainfall &amp; <italic>monsoon</italic></article-title></title-group>
<contrib-group>
 <contrib contrib-type="author"><contrib-id contrib-id-type="orcid">https://orcid.org/0000-0002-1825-0097</contrib-id>
  <name><surname>Müller</surname><given-names>Anna</given-names></name>
  <role content-type="http://credit.casrai.org/">Conceptualization, Writing – original draft</role>
  <role vocab-term-identifier="https://credit.niso.org/contributor-roles/methodology/" specific-use="lead">Methodology</role></contrib>
 <contrib contrib-type="author"><name><surname>Rossi</surname><given-names>Bruno</given-names></name><role>Methodology</role></contrib>
 <contrib contrib-type="editor"><name><surname>Ed</surname><given-names>X</given-names></name></contrib>
</contrib-group><pub-date pub-type="epub"><year>2022</year></pub-date>
<abstract><p>Convective precipitation.</p></abstract><kwd-group><kwd>monsoon</kwd></kwd-group></article-meta></front>
<back><fn-group><fn fn-type="con"><p>AM designed the study.</p></fn></fn-group></back></article>`;

test("JATS: roles (packed + URI + degree), editor skipped, metadata", () => {
  const w = CP.parseJATS(JATS);
  assert.equal(w.doi, "10.1371/journal.pone.1");
  assert.equal(w.title, "Rainfall & monsoon");
  assert.equal(w.venue, "PLOS ONE");
  assert.equal(w.year, 2022);
  assert.equal(w.authors.length, 2);
  assert.deepEqual(w.authors[0].roles, ["conceptualization", "writing-original-draft", "methodology"]);
  assert.deepEqual(w.authors[0].degree, { methodology: "lead" });
  assert.equal(w.authors[0].orcid, "0000-0002-1825-0097");
  assert.match(w.statement, /AM designed/);
  assert.ok(w.hasRoles);
});

test("importText dispatch and merge: bib + JATS -> one record with roles", () => {
  const bib = CP.importText("@article{x, author={Müller, Anna and Rossi, B.}, title={Rainfall and monsoon}, year=2022, doi={10.1371/journal.pone.1}}", "a.bib");
  const jats = CP.importText(JATS, "paper.xml");
  const m = CP.mergeWorks(bib.concat(jats));
  assert.equal(m.length, 1);
  assert.ok(m[0].hasRoles);
  assert.deepEqual(m[0].from.sort(), ["bibtex", "jats"]);
  // title + year dedupe when one side has no DOI
  const t = CP.mergeWorks(CP.parseRefText("Doe J. Rainfall and monsoon. J X. 2022.").concat(jats));
  assert.equal(t.length, 1);
});

test("matching: ORCID first, unique names, different ORCID excluded", () => {
  const A = (name, orcid) => Object.assign(CP.splitName(name), { orcid, roles: [] });
  const target = { names: ["Anna Müller"], orcid: "0000-0002-1825-0097" };
  assert.deepEqual(CP.matchAuthor(target, [A("A. Muller"), A("X Y", "0000-0002-1825-0097")]), [1, "orcid"]);
  assert.deepEqual(CP.matchAuthor(target, [A("Rossi, B."), A("Muller, A.")]), [1, "name"]);
  assert.deepEqual(CP.matchAuthor(target, [A("Muller, B.")]), [null, null]);              // initial disagrees
  assert.deepEqual(CP.matchAuthor(target, [A("A. Muller", "0000-0001-0000-0001")]), [null, null]);
  assert.deepEqual(CP.matchAuthor({ names: ["Anna Muller"] }, [A("Anna Muller"), A("A. Muller")]), [0, "name"]); // exact wins
  assert.deepEqual(CP.matchAuthor({ names: ["J Doe"] }, [A("Jane Doe"), A("John Doe")]), [null, null]);
});

test("author candidates rank the list owner first", () => {
  const ws = CP.parseRefText("Doe JA, Roe R. P1. J. 2018.\nDoe J, Poe E. P2. J. 2019.\nRoe R, Doe JA. P3. J. 2020.");
  const c = CP.authorCandidates(ws);
  assert.equal(c[0].papers, 3);
  assert.match(c[0].name, /Doe/);
});

test("classifier: meteorology vs physics, evidence kept, generic text unclassified", () => {
  const met = CP.makeWork({ title: "Rapid intensification of tropical cyclones in the Bay of Bengal" });
  const phy = CP.makeWork({ title: "Laser cooling of trapped ions for quantum information", abstract: "optical lattice" });
  const none = CP.makeWork({ title: "A note on things" });
  CP.classifyAll([met, phy, none]);
  assert.equal(CP.subfield(met.subjects[0].sub).name, "Atmospheric Science");
  assert.ok(met.subjects[0].evidence.length);
  assert.notEqual(phy.subjects[0].sub, met.subjects[0].sub);
  assert.deepEqual(none.subjects, []);
  const topics = CP.topicsMatching(["cyclone", "monsoon", "precipitation"]).filter((t) => t.strong);
  const sel = { level: "custom", topics: new Set(topics.map((t) => t.id)) };
  assert.ok(CP.relevance(met, sel) > 0.9);
  assert.equal(CP.relevance(phy, sel), 0);
  assert.ok(CP.relevance(met, { level: "field", id: "19" }) > 0.7);   // Earth and Planetary Sciences
});

test("classifier: author context resolves ambiguous titles, never invents a subject", () => {
  const mk = (title, keywords = []) => CP.makeWork({ title, keywords });
  const ws = [mk("Indian summer monsoon rainfall variability and the Madden-Julian oscillation"),
    mk("Convective precipitation extremes in a regional climate model"),
    mk("Seasonal rainfall variability and monsoon onset over South Asia"),
    mk("Western disturbances and winter precipitation over the Himalaya"),   // "disturbance" alone -> control theory
    mk("A note on things")];
  CP.classify(ws[3]);
  CP.classifyAll(ws);
  const field = (w) => w.subjects[0] && CP.subfield(w.subjects[0].sub).field;
  assert.equal(ws[3].subjects[0].how, "context");
  assert.ok(["19", "23"].includes(field(ws[3])), "earth or environmental science, got " + field(ws[3]));
  assert.deepEqual(ws[4].subjects, []);
});

test("classifier: generic MeSH terms carry almost no weight", () => {
  for (const k of ["Humans", "*Humans/epidemiology", "Aged, 80 and over", "Rats, Wistar", "Mice, Inbred C57BL", "Hydrogen-Ion Concentration"])
    assert.ok(CP.isGenericKeyword(k), k);
  for (const k of ["Liver/drug effects", "Dopamine", "machine learning", "Ratsimbazafy"]) assert.ok(!CP.isGenericKeyword(k), k);
  const generic = ["Humans", "Male", "Female", "Adult", "Animals", "Rats", "Rats, Wistar", "Retrospective Studies", "Time Factors", "Kinetics"];
  const mk = (title, keywords) => CP.makeWork({ title, keywords });
  assert.deepEqual(CP.classify(mk("A note on things", generic)), []);   // check tags alone are not a subject
  const title = "Antidepressant drugs affect dopamine uptake in rat striatum";
  const [a, b] = [CP.classify(mk(title, ["Dopamine"])), CP.classify(mk(title, ["Dopamine"].concat(generic)))];
  assert.equal(b[0].sub, a[0].sub);
  assert.ok(!b[0].evidence.some((e) => /human|male|retrospective|kinetic/.test(e)), b[0].evidence.join(","));
});

test("classifier: on a mixed list only the owner's papers set the subject prior", () => {
  const mk = (title) => CP.makeWork({ title });
  const ws = [mk("Indian summer monsoon rainfall variability and the Madden-Julian oscillation"),
    mk("Convective precipitation extremes in a regional climate model"),
    mk("Seasonal rainfall variability and monsoon onset over South Asia"),
    mk("Western disturbances and winter precipitation over the Himalaya")];
  CP.classifyAll(ws, { mine: [ws[3]] });   // the three monsoon papers are someone else's
  assert.notEqual((ws[3].subjects[0] || {}).how, "context");
});

test("owner share: a list where the owner is on few papers is flagged as mixed", () => {
  const paper = (...names) => CP.makeWork({ title: names.join(), authors: names.map((n) => ({ name: n })) });
  const others = ["B Rossi", "C Bianchi", "D Verdi", "E Neri", "F Russo"].map((n) => paper(n, "X Other"));
  const t = { name: "Jane Doe", names: ["Jane Doe"] };
  const mixed = CP.attachTarget([paper("Jane Doe", "B Rossi")].concat(others), t);
  assert.deepEqual(CP.ownerShare(mixed), { on: 1, of: 6, share: 1 / 6, mixed: true });
  const own = CP.attachTarget(others.slice(0, 2).concat([1, 2, 3, 4].map(() => paper("Jane Doe", "X Y"))), t);
  assert.equal(CP.ownerShare(own).mixed, false);   // on 4 of 6
  assert.equal(CP.ownerShare(CP.attachTarget(others.slice(0, 4), t)).mixed, false);   // too few papers to judge
});

test("custom subject from keywords and example papers", () => {
  const ws = ["monsoon rainfall over India", "monsoon onset and rainfall", "trapped ion qubits", "ion trap gates"].map((t, i) =>
    CP.makeWork({ title: t, year: 2000 + i }));
  const kw = CP.customScores(ws, { keywords: ["monsoon"] });
  assert.ok(kw.get(ws[0].key) > 0 && kw.get(ws[2].key) === 0);
  const ex = CP.customScores(ws, { examples: [ws[0].key] });
  assert.ok(ex.get(ws[1].key) > ex.get(ws[2].key));
  assert.equal(ex.get(ws[0].key), 1);
});

test("analysis: hand-computed co-author index and report aggregates", () => {
  // 5 papers, target first of 2 with roles [conceptualization]; co-author (last) holds it on 1 of 5.
  const ws = [];
  for (let i = 0; i < 5; i++) ws.push(CP.makeWork({ title: "Monsoon rainfall paper " + i, year: 2018 + i, from: "jats",
    authors: [{ name: "Anna Muller", roles: ["conceptualization"] }, { name: "Bruno Rossi", roles: i === 0 ? ["conceptualization", "software"] : ["software"] }] }));
  CP.attachTarget(ws, { names: ["Anna Muller"] });
  const R = CP.analyze(ws);
  assert.equal(R.covered, 5);
  assert.equal(R.authorship["first-nr"], 5);   // first author; nothing says who is corresponding
  assert.equal(R.roles.conceptualization.by["first-nr"], 5);
  // co-author slots are all "last", so the target (first) backs off to pooled: expected = 5 * 1/5 = 1
  assert.equal(R.baseline.levels.all, 5);
  assert.equal(R.roles.conceptualization.expected, 1);
  assert.equal(R.roles.conceptualization.index, 5);
  assert.equal(R.roles.conceptualization.fractional, 4 + 0.5);
  assert.equal(R.roles.software.index, 0);
  assert.equal(R.coauthors.top[0].n, 5);
  assert.equal(R.perYear.length, 5);
  assert.equal(R.citations, null);           // never imputed offline
  assert.ok(R.indexed);
});

test("analysis: field cohort excludes the author's own papers", () => {
  const ws = [];
  for (let i = 0; i < 5; i++) ws.push(CP.makeWork({ title: "P" + i, doi: "10.1000/p" + i, year: 2020, from: "jats",
    subjects: [{ sub: "1902", score: 1, how: "openalex" }],
    authors: [{ name: "Anna Muller", roles: ["software"] }, { name: "B Rossi", roles: ["software"] }] }));
  CP.attachTarget(ws, { names: ["Anna Muller"] });
  const cohort = { _cohort: { subfield: { id: "1902", name: "Atmospheric Science" } },
    papers: [{ doi: "10.1000/p0", roles: [["software"], ["software"]] }].concat(
      Array.from({ length: 10 }, (_, i) => ({ doi: "10.9000/c" + i, roles: [i < 5 ? ["software"] : ["investigation"], ["investigation"]] }))) };
  const R = CP.analyze(ws, { cohorts: [cohort] });
  assert.equal(R.field.cohorts[0].ownDropped, 1);
  assert.equal(R.field.compared, 5);
  assert.ok(R.field.indexed);
  assert.equal(R.field.roles.software.index, 2);   // held 5, expected 5 * 5/10
});

test("credit-profile .jsonl round trip keeps the stored target", () => {
  const jl = [JSON.stringify({ _author: { id: "A1", name: "Anna Muller", names: ["Anna Muller"], orcid: null } }),
    JSON.stringify({ openalex: "W1", doi: "10.1000/x", title: "T", year: 2020, n_authors: 2, position: "last", target_index: 1,
      contributors: [{ name: "Anna Muller", family: "Muller", roles: ["software"] }, { name: "A Muller", family: "Muller", roles: ["supervision"] }],
      subfield: { id: 1902, name: "Atmospheric Science" } })].join("\n");
  const ws = CP.parseJSONL(jl);
  CP.attachTarget(ws, ws.author);
  assert.deepEqual(ws[0].roles, ["supervision"]);    // trusted OpenAlex position, not the ambiguous name
  assert.equal(ws[0].subjects[0].how, "openalex");
});

test("matching: shared fixture cases (tests/fixtures/matching.json), same results as the CLI", () => {
  const { cases } = JSON.parse(fs.readFileSync(path.join(ROOT, "..", "tests", "fixtures", "matching.json"), "utf8"));
  for (const c of cases) assert.deepEqual(CP.matchAuthor(c.target, c.authors), c.expect, c.name);
});

test("formats: unversioned .jsonl read as before, current read, newer refused", () => {
  const row = JSON.stringify({ openalex: "W1", doi: "10.1000/x", title: "T", year: 2020, n_authors: 1, position: "first", target_index: 0, contributors: [] });
  const jl = (head) => JSON.stringify(Object.assign({ _author: { id: "A1", name: "Jane Doe" } }, head)) + "\n" + row;
  assert.equal(CP.parseJSONL(jl({})).length, 1);
  assert.equal(CP.parseJSONL(jl({ format: CP.FORMATS.jsonl })).length, 1);
  assert.throws(() => CP.parseJSONL(jl({ format: 99 })), /newer than this page reads/);
  assert.throws(() => CP.checkFormat("cohort", "x"), /not a credit-profile cohort file/);
  assert.doesNotThrow(() => CP.checkFormat("session", 1));
  assert.throws(() => CP.checkFormat("session", 2), /newer/);
});

test("article pages: shared fixture cases (tests/fixtures/article_html.json), same results as the CLI", () => {
  const { cases } = JSON.parse(fs.readFileSync(path.join(ROOT, "..", "tests", "fixtures", "article_html.json"), "utf8"));
  for (const c of cases) {
    const w = CP.parseArticleHTML(c.html), e = c.expect;
    assert.deepEqual([w.doi, w.year, w.authors.length], [e.doi, e.year, e.n_authors], c.name);
    assert.deepEqual(w.authors.map((a) => a.roles.slice().sort()), e.roles, c.name);
    assert.equal(w.statement, e.statement, c.name);
    if (e.names) assert.deepEqual(w.authors.map((a) => [a.name, a.family]), e.names, c.name);
  }
});

test("BibTeX: an entry left open does not swallow the rest; escaped braces are not braces", () => {
  // both seen in a real 34,000-entry Zotero export, where they hid 95% of the entries
  const bib = String.raw`@article{broken, title = {The \{Radiological\} Accident in \{Lilo\}}, author = {Faulkner, K}, year = {2001
@article{next, title = {Flood mapping}, author = {Doe, Jane}, year = {2020}, doi = {10.1000/next}}
@article{last, title = {Things}, author = {Roe, R}, year = {2021}}`;
  const w = CP.parseBibTeX(bib);
  assert.deepEqual(w.map((x) => x.title), ["The Radiological Accident in Lilo", "Flood mapping", "Things"]);
  assert.equal(w[1].doi, "10.1000/next");
});

test("Elsevier full-text XML: structured roles per author, routed by content", () => {
  const [w] = CP.importText(fs.readFileSync(path.join(ROOT, "..", "tests", "fixtures", "elsevier_min.xml"), "utf8"), "x.xml");
  assert.deepEqual([w.doi, w.year, w.venue, w.hasRoles], ["10.1016/j.example.2024.100183", 2024, "Example Journal", true]);
  assert.deepEqual(w.authors.map((a) => [a.name, a.orcid, a.roles]),
    [["Jane Doe", "0000-0002-1825-0097", ["conceptualization", "writing-review-editing"]], ["Bo Li", null, ["software"]]]);
  assert.equal(w.statement, "Jane Doe: Conceptualization, Writing – review & editing. Bo Li: Software.");
});

test("JATS: a methods section about 'fractional contributions' is not the authors' statement", () => {
  const w = CP.parseJATS('<article><front><article-meta><title-group><article-title>T</article-title></title-group><contrib-group><contrib contrib-type="author"><name><surname>Doe</surname><given-names>Jane</given-names></name></contrib></contrib-group></article-meta></front><body>' +
    '<sec><title>Isotope fractional contributions</title><p>Total carbon atom fractional contributions were determined.</p></sec>' +
    '<sec><title>Author contributions</title><p>Conceptualization, J.D.</p></sec></body></article>');
  assert.equal(w.statement, "Conceptualization, J.D.");
  assert.deepEqual(w.authors[0].roles, ["conceptualization"]);
});

test("JATS: the academic editor in <contrib-group content-type=\"editor\"> is not an author", () => {
  const w = CP.parseJATS('<article><front><article-meta><title-group><article-title>T</article-title></title-group>' +
    '<contrib-group content-type="author"><contrib><name><surname>Doe</surname><given-names>Jane</given-names></name><role>Software</role></contrib></contrib-group>' +
    '<contrib-group content-type="editor"><contrib><name><surname>Gregori</surname><given-names>Luisa</given-names></name><role>Editor</role></contrib></contrib-group>' +
    '</article-meta></front></article>');
  assert.deepEqual(w.authors.map((a) => a.name), ["Jane Doe"]);
});

test("Crossref roles: shared real records (tests/fixtures/crossref_roles.json), same results as the CLI", () => {
  const { cases } = JSON.parse(fs.readFileSync(path.join(ROOT, "..", "tests", "fixtures", "crossref_roles.json"), "utf8"));
  for (const c of cases) assert.deepEqual(CP.parseCrossref(c.message).authors.map((a) => a.roles), c.expect_roles, c.doi);
  const w = CP.parseCrossref({ author: [{ family: "Eisen", role: [{ vocabulary: "crossref", role: "author" }, { vocabulary: "other", role: "resources" }] }] });
  assert.equal(w.hasRoles, false);
});

test(".jsonl rows whose roles the CLI read from a statement are marked as such", () => {
  const jl = JSON.stringify({ _author: { id: "A1", name: "Jane Doe" } }) + "\n" + JSON.stringify({ doi: "10.1000/s", title: "S", year: 2021,
    n_authors: 1, position: "first", target_index: 0, source: "file", roles_from: "statement", roles: ["software"],
    contributors: [{ name: "Jane Doe", roles: ["software"], degree: {} }] });
  assert.equal(CP.parseJSONL(jl)[0].rolesFrom, "statement");
});

test("article pages: an 'Author contributions' heading needs a colon or its own line", () => {
  assert.equal(CP.statementFromLines(["Author contributions are listed in the table below.", "Conceptualization, A.B."]), null);
  assert.equal(CP.statementFromLines(["Author contributions", "Methodology, A.B."]), "Methodology, A.B.");
  assert.equal(CP.statementFromLines(["Author Contributions: Software, A.B."]), "Software, A.B.");
  assert.equal(CP.statementFromLines(["Author contributions Conceptualization: MS, WFMT."]), "Conceptualization: MS, WFMT.");   // run on
  assert.equal(CP.statementFromLines(["AUTHOR CONTRIBUTIONS STATEMENT", "Software, A.B."]), "Software, A.B.");
  assert.equal(CP.statementFromLines(["citizen", "contributions", "into", "stakeholders"]), null);   // body text, not a heading
});

test("article pages: picked by importText and merged into the reference-manager record by DOI", () => {
  const { cases } = JSON.parse(fs.readFileSync(path.join(ROOT, "..", "tests", "fixtures", "article_html.json"), "utf8"));
  const page = CP.importText(cases[1].html, "article.html");
  assert.equal(page.length, 1);
  const ris = CP.importText("TY  - JOUR\nTI  - x\nAU  - Ma, Tianzhao\nDO  - 10.1088/1361-6501/aea4e3\nPY  - 2026\nER  - \n", "refs.ris");
  const [w] = CP.mergeWorks(ris.concat(page));
  assert.equal(w.authors.length, 6);
  assert.ok(w.hasRoles && w.authors[0].roles.includes("conceptualization"));
});

const people = (...names) => names.map((n) => ({ name: n, family: "", given: "", orcid: null, roles: [], degree: {} }));

test("statements: shared fixture cases (tests/fixtures/statements.json), same results as the CLI", () => {
  const { cases } = JSON.parse(fs.readFileSync(path.join(ROOT, "..", "tests", "fixtures", "statements.json"), "utf8"));
  for (const c of cases) {
    const authors = people(...c.authors), r = CP.parseStatement(authors, c.statement);
    assert.deepEqual(authors.map((a) => a.roles), c.roles, c.name);
    assert.deepEqual(r, { assigned: c.assigned, unresolved: c.unresolved }, c.name);
  }
});

test("JATS <notes> statement is found and read; .jsonl keeps venue, citations, OA and parses statements", () => {
  const x = '<article><front><article-meta><title-group><article-title>T</article-title></title-group><contrib-group>' +
    '<contrib contrib-type="author"><name><surname>Doe</surname><given-names>Jane</given-names></name></contrib></contrib-group>' +
    '</article-meta></front><back><notes><title>Author Contributions</title><p>Conceptualization, J.D.</p></notes></back></article>';
  const w = CP.parseJATS(x);
  assert.equal(w.statement, "Conceptualization, J.D.");
  assert.deepEqual([w.hasRoles, w.rolesFrom, w.authors[0].roles], [true, "statement", ["conceptualization"]]);
  const jl = [JSON.stringify({ _author: { id: "A1", name: "Jane Doe", names: ["Jane Doe"] } }),
    JSON.stringify({ doi: "10.1000/a", title: "T", year: 2020, venue: "J. X", cited: 7, oa: "gold", position: "first", target_index: 0,
      statement: "Conceptualization, J.D.", contributors: [{ name: "Jane Doe", family: null, roles: [] }] })].join("\n");
  const [r] = CP.parseJSONL(jl);
  assert.deepEqual([r.venue, r.cited, r.oa.status, r.rolesFrom], ["J. X", 7, "gold", "statement"]);
});

test("data checks: editorial items, DOI year, late tail after a long gap", () => {
  const mk = (year, extra = {}) => CP.makeWork(Object.assign({ title: "Paper " + year, year, position: "first" }, extra));
  const ws = [];
  for (let y = 1960; y < 1972; y++) ws.push(mk(y));
  ws.push(mk(1975, { title: "Book Reviews" }), mk(1976, { doi: "10.1111/j.1365-2133.1970.tb1.x" }), mk(1977, { doi: "10.1000/x.1977.5" }), mk(1990), mk(1991));
  CP.checkWorks(ws);
  const flag = (y) => ws.find((w) => w.year === y).flag || "";
  assert.match(flag(1975), /editorial/);
  assert.match(flag(1976), /DOI says 1970/);
  assert.equal(flag(1977), "");            // DOI year agrees
  assert.match(flag(1990), /13-year gap/);  // 1977 -> 1990, and only 2 of 16 works after it
  assert.equal(ws.filter((w) => w.flag).length, 4);
});

test("merge: same title and year but different DOIs stay separate; statement roles survive a merge", () => {
  const a = CP.makeWork({ title: "Lysosomal hydrolases of the epidermis", year: 1975, doi: "10.1000/a" });
  const b = CP.makeWork({ title: "Lysosomal hydrolases of the epidermis", year: 1975, doi: "10.1000/b" });
  const c = CP.makeWork({ title: "Lysosomal hydrolases of the epidermis", year: 1975 });   // no DOI: same paper as one of them
  assert.equal(CP.mergeWorks([a, b, c]).length, 2);
  // versions of one article have their own DOIs: one paper
  assert.equal(CP.conceptDoi("10.7554/elife.106976.3"), "10.7554/elife.106976");
  assert.equal(CP.conceptDoi("10.12688/f1000research.12345.2"), "10.12688/f1000research.12345");
  for (const d of ["10.7554/elife.106976", "10.1371/journal.pone.0267212", "10.3390/w12061549", "10.1088/1361-6501/aea4e3"]) assert.equal(CP.conceptDoi(d), d);
  const v = (doi) => CP.makeWork({ title: "Cardiolipin deficiency", year: 2026, doi });
  assert.equal(CP.mergeWorks([v("10.7554/elife.106976"), v("10.7554/elife.106976.3"), v("10.7554/elife.106977")]).length, 2);
  const ris = CP.makeWork({ title: "T", year: 2021, doi: "10.1000/x", authors: [{ name: "Jane Doe" }] });
  const jats = CP.makeWork({ title: "T", year: 2021, doi: "10.1000/x", authors: [{ name: "Jane Doe" }], statement: "Methodology, J.D." });
  const [m] = CP.mergeWorks([ris, jats]);
  assert.deepEqual([m.rolesFrom, m.authors[0].roles], ["statement", ["methodology"]]);
});

test("authorship: first and corresponding kept apart, 'not recorded' never counted as 'not corresponding'", () => {
  const contrib = (sur, giv, extra = "") => `<contrib contrib-type="author"${extra}><name><surname>${sur}</surname><given-names>${giv}</given-names></name></contrib>`;
  const jats = (contribs, back = "") => `<article><front><article-meta><title-group><article-title>T</article-title></title-group>` +
    `<contrib-group>${contribs}</contrib-group></article-meta></front><back>${back}</back></article>`;
  // corresp="yes" on the second author: the target (first) is first only
  const a = CP.parseJATS(jats(contrib("Doe", "Jane") + contrib("Roe", "Rita", ' corresp="yes"')));
  // MDPI note: "A.A." is ambiguous (Arabameri, Arora), the e-mail name settles it
  const b = CP.parseJATS(jats(contrib("Doe", "Jane") + contrib("Arabameri", "Alireza") + contrib("Arora", "Aman"),
    "<corresp>*Correspondence: a.arabameri@x.ir (A.A.); jd@y.org (J.D.)</corresp>"));
  const c = CP.parseJATS(jats(contrib("Roe", "Rita") + contrib("Doe", "Jane", ' corresp="yes"')));
  const d = CP.parseJATS(jats(contrib("Doe", "Jane") + contrib("Roe", "Rita")));      // nobody flagged
  const ws = [a, b, c, d];
  CP.attachTarget(ws, { names: ["Jane Doe"] });
  assert.deepEqual(b.authors.map((x) => x.corresponding), [true, true, false]);
  assert.deepEqual(ws.map(CP.authorship), ["first", "first-corr", "corr", "first-nr"]);
  assert.deepEqual(["first", "corresponding", "both", "coauthor"].map((f) => ws.filter((w) => CP.authorshipIs(w, f)).length), [3, 2, 1, 0]);
  const R = CP.analyze(ws);
  assert.deepEqual([R.authorship["first-corr"], R.authorship.first, R.authorship.corr, R.authorship["first-nr"], R.corrRecorded], [1, 1, 1, 1, 3]);
  // .jsonl: the CLI's own verdict for its author is kept
  const jl = [JSON.stringify({ _author: { id: "A1", name: "Jane Doe" } }),
    JSON.stringify({ doi: "10.1000/j", title: "J", year: 2020, position: "first", target_index: 0, corresponding: false,
      contributors: [{ name: "Jane Doe", roles: [] }, { name: "Rita Roe", roles: [] }] })].join("\n");
  const js = CP.parseJSONL(jl);
  CP.attachTarget(js, js.author);
  assert.equal(CP.authorship(js[0]), "first");
});
