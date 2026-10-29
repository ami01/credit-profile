"""Offline tests for credit-profile. Run: python3 -m unittest discover tests"""
import io, json, os, sys, tempfile, unittest
from contextlib import redirect_stdout, redirect_stderr
from unittest import mock
from types import SimpleNamespace

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, ".."))
import credit_profile as cp

AID = "https://openalex.org/A111"
JATS = """<?xml version="1.0"?>
<!DOCTYPE article PUBLIC "-//NLM//DTD JATS (Z39.96) Journal Archiving and Interchange DTD v1.1 20151215//EN" "JATS-archivearticle1.dtd">
<article xmlns:xlink="http://www.w3.org/1999/xlink"><front><article-meta>
<contrib-group>
 <contrib contrib-type="author">
  <contrib-id contrib-id-type="orcid" authenticated="true">https://orcid.org/0000-0002-1825-0097</contrib-id>
  <name><surname>Müller</surname><given-names>Anna</given-names></name>
  <role content-type="http://credit.casrai.org/">Conceptualization</role>
  <role content-type="http://credit.casrai.org/">Writing – original draft</role>
  <role vocab="credit" vocab-term-identifier="https://credit.niso.org/contributor-roles/methodology/"
        specific-use="lead">Methodology</role>
 </contrib>
 <contrib contrib-type="author">
  <name><surname>Rossi</surname><given-names>Bruno</given-names></name>
  <role content-type="http://credit.casrai.org/">Methodology</role>
  <role content-type="http://credit.casrai.org/">Writing – review &amp; editing</role>
 </contrib>
 <contrib contrib-type="editor"><name><surname>Ed</surname><given-names>X</given-names></name></contrib>
</contrib-group></article-meta></front>
<back><fn-group><fn fn-type="con"><p>AM and BR designed the study.</p></fn></fn-group></back></article>"""

CROSSREF_ROLES = {"message": {"author": [
    {"given": "Chen", "family": "Li", "sequence": "first",
     "role": [{"role": "data-curation", "vocabulary": "credit"}, {"role": "software", "vocabulary": "credit"}]},
    {"given": "Anna", "family": "Muller", "ORCID": "http://orcid.org/0000-0002-1825-0097",
     "role": [{"role": "supervision", "vocabulary": "credit", "degree": "lead"},
              {"role": "funding-acquisition", "vocabulary": "credit"}]}]}}
CROSSREF_PLAIN = {"message": {"author": [{"given": "Anna", "family": "Müller", "sequence": "first"}]}}

def oa_work(i, doi, pos, n, pmcid=None, year=2024):
    auths = [{"author": {"id": f"https://openalex.org/A9{k}"}, "author_position": "middle"} for k in range(n)]
    auths[pos] = {"author": {"id": AID}, "author_position": ["first", "middle", "last"][min(pos, 2) if pos < n - 1 else 2],
                  "raw_author_name": "A. Müller"}
    if pos == 0: auths[0]["author_position"] = "first"
    return {"id": f"https://openalex.org/W{i}", "doi": f"https://doi.org/{doi}", "title": f"Paper {i}",
            "publication_year": year, "type": "article", "authorships": auths,
            "primary_location": {"source": {"display_name": "J. Tests"}}, "cited_by_count": 10 * i,
            "open_access": {"oa_status": "gold"},
            "ids": {"pmcid": f"https://www.ncbi.nlm.nih.gov/pmc/articles/{pmcid}"} if pmcid else {}}

AUTHOR = {"id": AID, "display_name": "Anna Müller", "orcid": "https://orcid.org/0000-0002-1825-0097",
          "works_count": 3, "display_name_alternatives": ["A. Muller"]}
WORKS = {"meta": {"next_cursor": "abc"}, "results": [
    oa_work(1, "10.1/jats", 0, 2, pmcid="PMC123"),     # roles via Europe PMC
    oa_work(2, "10.1/cr", 1, 2),                        # roles via Crossref (last author)
    oa_work(3, "10.1/none", 0, 1)]}                     # nothing
WORKS["results"][1]["authorships"][1]["is_corresponding"] = True     # target corresponds on 10.1/cr
WORKS["results"][0]["authorships"][1]["is_corresponding"] = True     # a co-author corresponds on 10.1/jats
FAKE = {
    "authors/orcid:0000-0002-1825-0097": json.dumps(AUTHOR),
    "cursor=%2A": json.dumps(WORKS),
    "cursor=abc": json.dumps({"meta": {"next_cursor": None}, "results": []}),
    "page=1&": json.dumps(WORKS),              # no API key: page= paging (cursor now needs a key)
    "works/10.1/jats": json.dumps(CROSSREF_PLAIN),
    "works/10.1/cr": json.dumps(CROSSREF_ROLES),
    "works/10.1/none": json.dumps(CROSSREF_PLAIN),
    "PMC123/fullTextXML": JATS,
}

def pargs(**kw):
    return SimpleNamespace(**dict(dict(csv=None, svg=None, min_year=None, index_svg=None, cohort=None), **kw))

def fake_get(url, accept=None):
    for k, v in FAKE.items():
        if k in url: return v
    return None

class RoleSlug(unittest.TestCase):
    def test_labels_and_uris(self):
        self.assertEqual(cp.role_slug("Writing – review & editing"), "writing-review-editing")
        self.assertEqual(cp.role_slug("Writing - Original Draft Preparation"), "writing-original-draft")
        self.assertEqual(cp.role_slug("Visualisation"), "visualization")
        self.assertEqual(cp.role_slug("formal analysis"), "formal-analysis")
        self.assertEqual(cp.role_slug("", "https://credit.niso.org/contributor-roles/data-curation/"), "data-curation")
        self.assertIsNone(cp.role_slug("Author"))
        self.assertIsNone(cp.role_slug("corresponding-author"))

class Parsers(unittest.TestCase):
    def test_jats(self):
        r = cp.roles_from_jats(JATS)
        self.assertEqual(len(r["contributors"]), 2)          # editor skipped
        a = r["contributors"][0]
        self.assertEqual(a["orcid"], "0000-0002-1825-0097")
        self.assertEqual(a["roles"], ["conceptualization", "writing-original-draft", "methodology"])
        self.assertEqual(a["degree"], {"methodology": "lead"})
        self.assertIn("designed the study", r["statement"])

    def test_jats_statement_only(self):
        r = cp.roles_from_jats("<article><body><sec sec-type='author-contributions'><title>Author contributions</title>"
                               "<p>AM wrote it.</p></sec></body></article>")
        self.assertEqual(r["contributors"], [])
        self.assertIn("AM wrote it", r["statement"])
        self.assertIsNone(cp.roles_from_jats("<article/>"))
        self.assertIsNone(cp.roles_from_jats("not xml <"))

    def test_jats_statement_in_notes(self):
        # MDPI in PMC: <notes><title>Author Contributions</title>, no <role> tags
        x = ('<article><front><article-meta><contrib-group><contrib contrib-type="author"><name><surname>Doe</surname>'
             '<given-names>Jane</given-names></name></contrib></contrib-group></article-meta></front><back>'
             '<notes><title>Author Contributions</title><p>Conceptualization, J.D.</p></notes></back></article>')
        r = cp.roles_from_jats(x)
        self.assertEqual(r["statement"], "Conceptualization, J.D.")
        self.assertEqual((r["roles_from"], r["contributors"][0]["roles"]), ("statement", ["conceptualization"]))

    def test_jats_comma_packed_roles(self):
        # Europe PMC style: every role in one <role> tag
        r = cp.roles_from_jats("<article><front><article-meta><contrib-group><contrib contrib-type='author'>"
                               "<name><surname>Zu</surname><given-names>A</given-names></name>"
                               "<role>Conceptualization, Data curation, Writing – review &amp; editing</role>"
                               "</contrib></contrib-group></article-meta></front></article>")
        self.assertEqual(r["contributors"][0]["roles"],
                         ["conceptualization", "data-curation", "writing-review-editing"])

    def test_crossref_generic_author_role_ignored(self):
        msg = {"author": [{"family": "Eisen", "role": [{"vocabulary": "crossref", "role": "author"}]}]}
        self.assertIsNone(cp.roles_from_crossref(msg))
        # only the credit vocabulary is CRediT, even when a term happens to look like one
        msg["author"][0]["role"].append({"vocabulary": "other", "role": "resources"})
        self.assertIsNone(cp.roles_from_crossref(msg))
        msg["author"][0]["role"].append({"vocabulary": "CRediT", "role": "resources"})
        self.assertEqual(cp.roles_from_crossref(msg)["contributors"][0]["roles"], ["resources"])

    def test_jats_methods_section_about_contributions_is_not_the_statement(self):
        xml = ('<article><front><article-meta><contrib-group><contrib contrib-type="author"><name><surname>Doe</surname>'
               '<given-names>Jane</given-names></name></contrib></contrib-group></article-meta></front><body>'
               '<sec><title>Isotope fractional contributions</title><p>Total carbon atom fractional contributions were determined.</p></sec>'
               '<sec><title>Author contributions</title><p>Conceptualization, J.D.</p></sec></body></article>')
        self.assertEqual(cp.roles_from_jats(xml)["statement"], "Conceptualization, J.D.")

    def test_jats_editor_group_is_not_an_author(self):
        xml = ('<article><front><article-meta><contrib-group content-type="author"><contrib><name><surname>Doe</surname>'
               '<given-names>Jane</given-names></name><role>Software</role></contrib></contrib-group>'
               '<contrib-group content-type="editor"><contrib><name><surname>Gregori</surname><given-names>Luisa</given-names>'
               '</name><role>Editor</role></contrib></contrib-group></article-meta></front></article>')
        self.assertEqual([c["name"] for c in cp.roles_from_jats(xml)["contributors"]], ["Jane Doe"])

    def test_crossref_real_records(self):
        """Live shape since May 2026 (MDPI, eLife): every author's CRediT slugs, nothing from vocabulary=crossref."""
        with open(os.path.join(HERE, "fixtures", "crossref_roles.json"), encoding="utf-8") as f:
            cases = json.load(f)["cases"]
        for case in cases:
            with self.subTest(case["doi"]):
                r = cp.roles_from_crossref(case["message"])
                self.assertEqual([c["roles"] for c in r["contributors"]], case["expect_roles"])
                self.assertTrue(all(c["family"] for c in r["contributors"]))

    def test_env_strips_smart_quotes(self):
        os.environ["_CP_T"] = "“me@example.org”"
        try: self.assertEqual(cp.env("_CP_T"), "me@example.org")
        finally: del os.environ["_CP_T"]

    def test_crossref(self):
        r = cp.roles_from_crossref(CROSSREF_ROLES["message"])
        self.assertEqual(r["contributors"][1]["roles"], ["supervision", "funding-acquisition"])
        self.assertEqual(r["contributors"][1]["degree"], {"supervision": "lead"})
        self.assertIsNone(cp.roles_from_crossref(CROSSREF_PLAIN["message"]))

class SplitName(unittest.TestCase):
    def test_trailing_initials(self):
        self.assertEqual(cp.split_name("Doe JA")["family"], "Doe")
        self.assertEqual(cp.split_name("Deepika K S"), {"name": "Deepika K S", "family": "K S", "given": "Deepika"})
        self.assertEqual(cp.split_name("Sravani V")["family"], "Sravani")                 # reference list: "Doe J"
        self.assertEqual(cp.split_name("Sravani V", initials_last=False), {"name": "Sravani V", "family": "V", "given": "Sravani"})

class Match(unittest.TestCase):
    C = [{"name": "Anna Müller", "family": "Müller", "orcid": None},
         {"name": "Bruno Rossi", "family": "Rossi", "orcid": "0000-0001-0000-0001"}]
    def test_orcid_first(self):
        self.assertEqual(cp.match({"orcid": "0000-0001-0000-0001", "names": ["X"]}, self.C, 0, 2), (1, "orcid"))
    def test_name_folds_accents(self):
        self.assertEqual(cp.match({"orcid": None, "names": ["Anna Muller"]}, self.C, 1, 2), (0, "name"))
        self.assertEqual(cp.match({"orcid": None, "names": ["A. Muller"]}, self.C, None, 2), (0, "name"))
    def test_initial_must_agree(self):
        self.assertEqual(cp.match({"orcid": None, "names": ["Zoe Rossi"]}, self.C, None, 3), (None, None))
    def test_position_fallback_only_when_counts_agree(self):
        self.assertEqual(cp.match({"orcid": None, "names": ["Q Nobody"]}, self.C, 1, 2), (1, "position"))
        self.assertEqual(cp.match({"orcid": None, "names": ["Q Nobody"]}, self.C, 1, 5), (None, None))

    def test_shared_fixture_cases(self):
        """Shared with the report page's tests: both matchers must agree on every case."""
        with open(os.path.join(HERE, "fixtures", "matching.json"), encoding="utf-8") as f:
            cases = json.load(f)["cases"]
        for case in cases:
            with self.subTest(case["name"]):
                self.assertEqual(list(cp.match_author(case["target"], case["authors"])[:2]), case["expect"])
    def test_position_fallback_not_when_the_name_is_ambiguous(self):
        cs = [{"name": "Jane Doe"}, {"name": "John Doe"}]
        self.assertEqual(cp.match({"names": ["J Doe"]}, cs, 1, 2), (None, None))

class EndToEnd(unittest.TestCase):
    def setUp(self):
        self._get, cp.get = cp.get, fake_get
        self.tmp = tempfile.mkdtemp()
    def tearDown(self):
        cp.get = self._get

    def test_fetch_and_profile(self):
        out = os.path.join(self.tmp, "w.jsonl")
        with redirect_stderr(io.StringIO()):
            cp.cmd_fetch(SimpleNamespace(orcid="0000-0002-1825-0097", openalex=None, output=out, limit=0))
        who, rows = cp.load(out)
        self.assertEqual(who["name"], "Anna Müller")
        with open(out, encoding="utf-8") as f: self.assertEqual(json.loads(f.readline())["format"], cp.FORMATS["jsonl"])
        by = {r["doi"]: r for r in rows}
        self.assertEqual((by["10.1/jats"]["source"], by["10.1/jats"]["match"]), ("europepmc", "orcid"))
        self.assertEqual(by["10.1/cr"]["roles"], ["supervision", "funding-acquisition"])
        self.assertEqual(by["10.1/cr"]["position"], "last")
        self.assertEqual(by["10.1/none"]["roles"], [])
        # no role source: the OpenAlex author list, venue, citations and OA status are still kept
        none = by["10.1/none"]
        self.assertEqual((len(none["contributors"]), none["target_index"]), (1, 0))
        self.assertEqual((none["venue"], none["cited"], none["oa"]), ("J. Tests", 30, "gold"))
        self.assertEqual(len(by["10.1/cr"]["contributors"]), 2)   # the role source's list replaces it

        ag = cp.aggregate(rows)
        self.assertEqual((ag["works"], ag["covered"]), (3, 2))
        self.assertEqual(ag["sources"], {"europepmc": 1, "crossref": 1})
        m = ag["roles"]["methodology"]   # shared with Rossi -> half credit
        self.assertEqual((m["papers"], m["fractional"], m["by"]["first"], m["lead"]), (1, 0.5, 1, 1))   # first, not corresponding
        self.assertEqual(ag["roles"]["supervision"]["by"]["corr"], 1)       # last author who corresponds
        self.assertEqual([by[d]["corresponding"] for d in ("10.1/jats", "10.1/cr", "10.1/none")], [False, True, None])
        self.assertEqual([cp.authorship(by[d]) for d in ("10.1/jats", "10.1/cr", "10.1/none")], ["first", "corr", "first-nr"])
        self.assertEqual(ag["roles"]["software"]["papers"], 0)  # Li's role, not the target's

        csv_p, svg_p = os.path.join(self.tmp, "r.csv"), os.path.join(self.tmp, "r.svg")
        buf = io.StringIO()
        with redirect_stdout(buf):
            cp.cmd_profile(pargs(jsonl=out, csv=csv_p, svg=svg_p, min_year=None, index_svg=None))
        self.assertIn("with CRediT roles for this author: 2 (67%)", buf.getvalue())
        self.assertEqual(len(open(csv_p).read().strip().splitlines()), 15)
        s = open(svg_p, encoding="utf-8").read()
        self.assertTrue(s.startswith("<svg") and s.endswith("</svg>"))
        import xml.etree.ElementTree as ET; ET.fromstring(s)   # well-formed

    def test_profile_no_coverage(self):
        out = os.path.join(self.tmp, "e.jsonl")
        with open(out, "w") as f:
            f.write(json.dumps({"_author": {"name": "X"}}) + "\n")
            f.write(json.dumps({"roles": [], "source": None, "statement": None, "year": 2020}) + "\n")
        buf = io.StringIO()
        with redirect_stdout(buf):
            cp.cmd_profile(pargs(jsonl=out, csv=None, svg=None, min_year=None, index_svg=None))
        self.assertIn("nothing to profile", buf.getvalue())

def paper(contribs, ti, roles=None):
    cs = [{"name": f"P{i}", "family": f"P{i}", "orcid": None, "roles": r, "degree": {}} for i, r in enumerate(contribs)]
    return {"contributors": cs, "target_index": ti, "roles": cs[ti]["roles"], "n_authors": len(cs),
            "role_counts": {}, "position": cp.slot(ti, len(cs)), "source": "europepmc", "degree": {}}

class Baseline(unittest.TestCase):
    def test_helpers(self):
        self.assertEqual([cp.slot(i, 3) for i in range(3)], ["first", "middle", "last"])
        self.assertEqual(cp.slot(0, 1), "first")
        self.assertEqual([cp.band(n) for n in (1, 2, 3, 6, 11, 21)], ["1-2", "1-2", "3-5", "6-10", "11-20", "21+"])
        lo, hi = cp.byar(10, 10)                       # O = E -> CI straddles 1
        self.assertTrue(lo < 1 < hi)
        self.assertAlmostEqual(lo, 0.48, places=2); self.assertAlmostEqual(hi, 1.84, places=2)
        self.assertEqual(cp.byar(0, 2)[0], 0.0)
        self.assertEqual(cp.byar(3, 0), (None, None))

    def test_pooled_backoff_hand_computed(self):
        # target always middle: no co-author in a middle slot -> falls back to the pooled cell
        cov = [paper([["conceptualization", "writing-original-draft"], ["methodology"], ["supervision"]], 1)
               for _ in range(4)]
        cov.append(paper([["conceptualization", "writing-original-draft"],
                          ["methodology", "conceptualization"], ["supervision"]], 1))
        idx, groups, info = cp.coauthor_index(cov, {})
        self.assertEqual((info["slots"], info["levels"]["all"]), (10, 5))
        c = idx["conceptualization"]                   # pooled rate 5/10 per paper -> E = 2.5, O = 1
        self.assertAlmostEqual(c["expected"], 2.5); self.assertAlmostEqual(c["index"], 0.4)
        self.assertEqual(idx["supervision"]["index"], 0.0)
        self.assertIsNone(idx["methodology"]["index"])  # no co-author held it: no baseline
        self.assertEqual(groups["breadth"], {"above": 0, "clearly_above": 0, "of": 3})

    def test_sparse_cells_fall_back_to_pooled(self):
        # 6 co-author slots per position < MIN_CELL (10) -> every paper uses the pooled cell
        cov = [paper([["supervision"], ["investigation"], ["supervision"]], 1) for _ in range(6)]
        cov += [paper([["investigation"], ["investigation"], ["supervision"]], 0) for _ in range(6)]
        _, _, info = cp.coauthor_index(cov, {})
        self.assertEqual(info["levels"], {"position+band": 0, "position": 0, "all": 12, "none": 0})

    def test_cells_respect_min_cell(self):
        old = cp.MIN_CELL; cp.MIN_CELL = 3
        try:
            cov = [paper([["supervision"], ["investigation"], ["supervision"]], 1) for _ in range(5)]
            cov += [paper([["conceptualization"], ["investigation"], ["supervision"]], 0) for _ in range(5)]
            idx, groups, info = cp.coauthor_index(cov, {})
            self.assertEqual(info["levels"]["position+band"], 10)
            # target as middle (5 papers): co-author middles (5, from target-first papers) all investigation
            # target as first (5 papers): co-author firsts (5) all supervision
            self.assertAlmostEqual(idx["investigation"]["expected"], 5.0)
            self.assertAlmostEqual(idx["supervision"]["expected"], 5.0)
            self.assertAlmostEqual(idx["investigation"]["index"], 1.0)   # held on 5, expected 5
            self.assertIsNone(idx["conceptualization"]["index"])          # no co-author first/middle held it
        finally:
            cp.MIN_CELL = old

    def test_old_jsonl_without_target_index(self):
        cov = [paper([["supervision"], ["investigation"]], 1) for _ in range(5)]
        for r in cov:
            del r["target_index"]; r["contributors"][1]["name"] = "Anna Muller"; r["contributors"][1]["family"] = "Muller"
        idx, _, info = cp.coauthor_index(cov, {"names": ["Anna Müller"]})
        self.assertEqual(info["slots"], 5)              # target recognised by name, not counted as co-author

    def test_profile_prints_index_and_warning(self):
        tmp = tempfile.mkdtemp(); out = os.path.join(tmp, "b.jsonl")
        cov = [paper([["supervision"], ["investigation"], ["methodology", "supervision"]], 2) for _ in range(6)]
        with open(out, "w") as f:
            f.write(json.dumps({"_author": {"name": "T"}}) + "\n")
            for r in cov: f.write(json.dumps(r) + "\n")
        buf, svg_p, csv_p = io.StringIO(), os.path.join(tmp, "i.svg"), os.path.join(tmp, "i.csv")
        with redirect_stdout(buf):
            cp.cmd_profile(pargs(jsonl=out, csv=csv_p, svg=None, min_year=None, index_svg=svg_p))
        o = buf.getvalue()
        self.assertIn("co-author baseline: 12 co-author slots", o)
        self.assertIn("mostly pooled", o)                # always last author
        self.assertIn("leadership index", o)
        import xml.etree.ElementTree as ET; ET.fromstring(open(svg_p, encoding="utf-8").read())
        self.assertIn("ci_low", open(csv_p).readline())

    def test_profile_below_min_papers(self):
        tmp = tempfile.mkdtemp(); out = os.path.join(tmp, "s.jsonl")
        with open(out, "w") as f:
            f.write(json.dumps({"_author": {"name": "T"}}) + "\n")
            for r in [paper([["supervision"], ["investigation"]], 1)] * 2: f.write(json.dumps(r) + "\n")
        buf = io.StringIO()
        with redirect_stdout(buf):
            cp.cmd_profile(pargs(jsonl=out, csv=None, svg=None, min_year=None, index_svg=None))
        self.assertIn("index not shown: needs >= 5", buf.getvalue())
        self.assertNotIn("95% CI", buf.getvalue())

def cohort_file(tmp, papers, sid="2312", name="Water Science and Technology"):
    meta = {"subfield": {"id": sid, "name": name}, "filter": "f", "population": 900, "sampled": len(papers),
            "scanned": len(papers), "with_roles": len(papers), "seed": 42, "years": None, "pmc_only": True,
            "built": "2026-10-20"}
    path = os.path.join(tmp, f"cohort-{sid}.json")
    with open(path, "w") as f: json.dump({"_cohort": meta, "papers": papers}, f)
    return path

FIELD_PAPER = [["conceptualization"], ["investigation"], ["supervision"]]

class Field(unittest.TestCase):
    def rows(self):
        rows = []
        for i in range(5):     # author in the middle of 3, doing investigation + methodology
            r = paper([["conceptualization"], ["investigation", "methodology"], ["supervision"]], 1)
            r.update(doi=f"10.9/own{i}", subfield={"id": "2312", "name": "Water"})
            rows.append(r)
        r = paper([["supervision"], ["investigation"]], 1); r.update(doi="10.9/x", subfield={"id": "9999", "name": "Other"})
        rows.append(r)
        return rows

    def cohort(self):
        papers = [{"doi": f"10.8/c{i}", "roles": FIELD_PAPER} for i in range(10)]
        papers.append({"doi": "10.9/OWN0", "roles": [["methodology"]] * 3})   # author's own paper (case differs)
        return [(json.load(open(cohort_file(tempfile.mkdtemp(), papers)))["_cohort"], papers)]

    def test_field_index_hand_computed(self):
        rows = self.rows()
        fi = cp.field_index(rows, {}, rows, self.cohort())
        self.assertEqual(fi["compared"], 5)
        self.assertEqual(fi["levels"]["position+band"], 5)        # 10 middle slots in (middle, 3-5)
        self.assertEqual(fi["levels"]["none"], 1)                 # subfield 9999 has no cohort
        inv = fi["roles"]["investigation"]
        self.assertEqual((inv["observed"], inv["expected"], inv["index"]), (5, 5.0, 1.0))
        self.assertIsNone(fi["roles"]["methodology"]["index"])   # own paper excluded -> no field baseline
        c = fi["cohorts"][0]
        self.assertEqual((c["slots"], c["own_dropped"], c["compared"]), (30, 1, 5))
        self.assertEqual(fi["missing"], [(("9999", "Other"), 1)])
        self.assertTrue(fi["indexed"])

    def test_old_rows_without_subfield_use_single_cohort(self):
        rows = self.rows()[:5]
        for r in rows: del r["subfield"]
        self.assertEqual(cp.field_index(rows, {}, rows, self.cohort())["compared"], 5)

    def test_profile_with_cohort_prints_and_plots(self):
        tmp = tempfile.mkdtemp(); out = os.path.join(tmp, "a.jsonl")
        rows = self.rows()
        with open(out, "w") as f:
            f.write(json.dumps({"_author": {"name": "T"}}) + "\n")
            for r in rows: f.write(json.dumps(r) + "\n")
        papers = [{"doi": f"10.8/c{i}", "roles": FIELD_PAPER} for i in range(10)]
        ck, svg_p, csv_p = cohort_file(tmp, papers), os.path.join(tmp, "f.svg"), os.path.join(tmp, "f.csv")
        buf = io.StringIO()
        with redirect_stdout(buf):
            cp.cmd_profile(pargs(jsonl=out, cohort=[ck], index_svg=svg_p, csv=csv_p))
        o = buf.getvalue()
        self.assertIn("field baseline", o)
        self.assertIn("5 of this author's papers compared", o)
        self.assertIn("not compared: 1 paper in 9999 Other", o)
        self.assertIn("small cohort", o)
        self.assertRegex(o, r"Investigation\s+5\s+5.0\s+1.00")
        s = open(svg_p, encoding="utf-8").read()
        import xml.etree.ElementTree as ET; ET.fromstring(s)
        self.assertIn("Field cohort", s); self.assertIn("Co-authors", s)
        # shared on its own, the chart says what the field series rests on
        self.assertIn("5 of this author's papers compared", s); self.assertIn("Small cohort", s)
        self.assertIn("Not compared with the field: 1 paper in subfields without a cohort", s)
        row = [l for l in open(csv_p) if l.startswith("Investigation")][0].strip().split(",")
        self.assertEqual(row[-3], "1.0")                            # field_index column

    def test_profile_without_cohort_suggests_one(self):
        tmp = tempfile.mkdtemp(); out = os.path.join(tmp, "a.jsonl")
        with open(out, "w") as f:
            f.write(json.dumps({"_author": {"name": "T"}}) + "\n")
            for r in self.rows(): f.write(json.dumps(r) + "\n")
        buf = io.StringIO()
        with redirect_stdout(buf): cp.cmd_profile(pargs(jsonl=out))
        self.assertIn("credit-profile cohort --subfield 2312", buf.getvalue())

class CohortCommand(unittest.TestCase):
    def setUp(self):
        import urllib.error
        self.calls = []
        def w(i, pm=True):
            return {"id": f"https://openalex.org/W{i}", "doi": f"https://doi.org/10.7/{i}", "publication_year": 2022,
                    "ids": {"pmcid": f"PMC{i}"} if pm else {},
                    "primary_topic": {"subfield": {"id": "https://openalex.org/subfields/2312"}}}
        def fake(url, accept=None):
            self.calls.append(url)
            if "primary_topic.subfield.id" in url:
                raise urllib.error.HTTPError(url, 400, "bad filter", {}, None)
            if "subfields/2312" in url: return json.dumps({"display_name": "Water Science and Technology"})
            if "sample=" in url and "seed=42" in url:
                return json.dumps({"results": [w(1), w(2), w(3, pm=False)]})
            if "sample=" in url: return json.dumps({"results": [w(1), w(2)]})   # duplicates -> stop
            if "works?" in url: return json.dumps({"meta": {"count": 900}, "results": []})
            if "api.crossref.org" in url: return json.dumps(CROSSREF_PLAIN)
            if "PMC1/" in url: return JATS
            return None
        self._get, cp.get = cp.get, fake
    def tearDown(self):
        cp.get = self._get

    def test_cohort_build(self):
        out = os.path.join(tempfile.mkdtemp(), "c.json")
        err = io.StringIO()
        with redirect_stderr(err):
            cp.cmd_cohort(SimpleNamespace(subfield="https://openalex.org/subfields/2312", years="2018-2025",
                                          sample=3, seed=42, any_source=False, output=out))
        meta, papers = cp.load_cohort(out)
        with open(out, encoding="utf-8") as f: self.assertEqual(json.load(f)["format"], cp.FORMATS["cohort"])
        self.assertTrue(meta["filter"].startswith("topics.subfield.id:2312"))   # fell back after 400
        self.assertIn("has_pmcid:true", meta["filter"])
        self.assertEqual((meta["population"], meta["sampled"], meta["scanned"], meta["with_roles"]), (900, 3, 2, 1))
        self.assertEqual(papers[0]["source"], "europepmc")
        self.assertEqual(papers[0]["roles"][0], ["conceptualization", "writing-original-draft", "methodology"])
        self.assertIn("small cohort", err.getvalue())

    def test_pmcid_filter_matching_nothing(self):
        """OpenAlex in October 2026: has_pmcid:true accepted but matches nothing. PubMed-indexed works
        are sampled instead, and their PMCIDs come from Europe PMC's search."""
        fake = cp.get
        def get(url, accept=None):
            if "has_pmcid" in url: return json.dumps({"meta": {"count": 0}, "results": []})
            if "europepmc/webservices/rest/search" in url:
                self.calls.append(url)
                ok = "10.7%2F3" in url or "10.7/3" in urllib.parse.unquote(url)
                return json.dumps({"resultList": {"result": [{"pmcid": "PMC1", "isOpenAccess": "Y"}] if ok else []}})
            return fake(url, accept)
        cp.get = get
        out = os.path.join(tempfile.mkdtemp(), "c.json")
        with redirect_stderr(io.StringIO()):
            cp.cmd_cohort(SimpleNamespace(subfield="2312", years=None, sample=3, seed=42, any_source=False, output=out))
        meta, papers = cp.load_cohort(out)
        self.assertTrue(meta["filter"].endswith(",indexed_in:pubmed"))
        # W1 and W2 carry PMCIDs; W3 has none in OpenAlex but Europe PMC knows it
        self.assertEqual((meta["sampled"], meta["scanned"]), (3, 3))
        self.assertEqual(sum("europepmc/webservices/rest/search" in u for u in self.calls), 1)

    def test_sampling_stops_when_exhausted(self):
        ws = cp.sample_works("topics.subfield.id:2312", 50, 7)   # every batch returns W1, W2
        self.assertEqual(len(ws), 2)
        self.assertEqual(sum("sample=" in u for u in self.calls), 2)
        self.assertTrue(all("per-page=50" in u for u in self.calls if "sample=" in u))

class Local(unittest.TestCase):
    """credit-profile local: works from a reference-manager export, roles from local files, no network."""
    def setUp(self):
        self.tmp = tempfile.mkdtemp(); os.mkdir(os.path.join(self.tmp, "files")); os.mkdir(os.path.join(self.tmp, "more"))
        stmt = "\n\nAuthor Contributions: Conceptualization, J.D.; software, B.L.; writing—review and editing, J.D. and B.L.\n\nFunding\nNone.\n"
        with open(os.path.join(self.tmp, "files", "a.txt"), "w") as f: f.write("Journal  https://doi.org/10.1000/a" + stmt)
        with open(os.path.join(self.tmp, "more", "whatever.txt"), "w") as f:       # no DOI: found by its title
            f.write("Mapping floods with things\nJane Doe, Bo Li" + stmt)
        self.patches = [mock.patch.object(cp, "get", side_effect=AssertionError("network")),
                        mock.patch.object(cp, "openalex", side_effect=AssertionError("network"))]
        for m in self.patches: m.start()
    def tearDown(self):
        for m in self.patches: m.stop()
    def run_local(self, refs, **kw):
        out = os.path.join(self.tmp, "out.jsonl"); err = io.StringIO()
        with redirect_stderr(err):
            cp.cmd_local(SimpleNamespace(refs=refs, author="Jane Doe", orcid=None, output=out, **dict(dict(folder=None), **kw)))
        return cp.load(out), err.getvalue()

    def test_ris_with_attachment_and_folder(self):
        ris = os.path.join(self.tmp, "lib.ris")
        with open(ris, "w") as f:
            f.write("TY  - JOUR\nTI  - Paper A\nAU  - Doe, Jane\nAU  - Li, Bo\nPY  - 2024\nDO  - 10.1000/a\nL1  - files/a.txt\nER  - \n\n"
                    "TY  - JOUR\nTI  - Paper A\nAU  - Doe, Jane\nAU  - Li, Bo\nPY  - 2024\nDO  - 10.1000/a\nER  - \n\n"   # duplicate
                    "TY  - JOUR\nTI  - Mapping floods with things\nAU  - Li, Bo\nAU  - Doe, Jane\nPY  - 2025\nER  - \n\n"
                    "TY  - JOUR\nTI  - Someone else\nAU  - Roe, Rita\nPY  - 2023\nER  - \n")
        (who, rows), err = self.run_local(ris, folder=os.path.join(self.tmp, "more"))
        self.assertEqual(who["source"], "local")
        self.assertEqual(len(rows), 2)                                    # other person's and duplicate left out
        a, b = rows
        self.assertEqual((a["roles"], a["position"], a["roles_from"], a["file"]),
                         (["conceptualization", "writing-review-editing"], "first", "statement", os.path.join("files", "a.txt")))
        self.assertEqual((b["roles"], b["position"], b["file"]), (["conceptualization", "writing-review-editing"], "last", "whatever.txt"))
        self.assertIn("1 without this author, 1 duplicates", err)

    def test_bibtex_zotero_file_field(self):
        bib = os.path.join(self.tmp, "lib.bib")
        with open(bib, "w") as f:
            f.write("@article{a, title = {Paper {A}}, author = {Doe, Jane and Li, Bo}, year = {2024}, doi = {10.1000/a},\n"
                    "  file = {Full Text PDF:files/a.txt:text/plain}}\n@misc{x, title={X}, author={Roe, Rita}, year=2020}\n")
        (who, rows), err = self.run_local(bib)
        self.assertEqual([(r["title"], r["roles"]) for r in rows], [("Paper A", ["conceptualization", "writing-review-editing"])])
        self.assertIn("Nothing was sent anywhere", err)

    def test_duplicates_with_and_without_doi(self):
        # seen in a Zotero export: a copy without the DOI, before or after the one with it; as the report page
        # (CP.mergeWorks) they are one paper, but two DOIs with the same title and year stay two papers
        bib = os.path.join(self.tmp, "lib.bib")
        with open(bib, "w") as f:
            f.write("@incollection{a1, title = {Paper {A}}, author = {Doe, Jane and Li, Bo}, year = {2024}}\n"
                    "@incollection{a2, title = {Paper A}, author = {Doe, Jane and Li, Bo}, year = {2024}, doi = {10.1000/a},\n"
                    "  file = {Full Text PDF:files/a.txt:text/plain}}\n"
                    "@article{b1, title = {Paper B}, author = {Doe, Jane}, year = {2020}, doi = {10.1000/b}}\n"
                    "@article{b2, title = {Paper {B}}, author = {Doe, Jane}, year = {2020}}\n"
                    "@article{c1, title = {Reply}, author = {Doe, Jane}, year = {2021}, doi = {10.1000/c1}}\n"
                    "@article{c2, title = {Reply}, author = {Doe, Jane}, year = {2021}, doi = {10.1000/c2}}\n")
        (who, rows), err = self.run_local(bib)
        self.assertEqual([(r["title"], r["doi"]) for r in rows],
                         [("Paper A", "10.1000/a"), ("Paper B", "10.1000/b"), ("Reply", "10.1000/c1"), ("Reply", "10.1000/c2")])
        self.assertEqual(rows[0]["roles"], ["conceptualization", "writing-review-editing"])   # the later copy's file is read
        self.assertIn("2 duplicates", err)

class SplitAuthors(unittest.TestCase):
    """OpenAlex sometimes splits one person into several records with the same ORCID (seen: 258 and
    12 works, the second holding the newest papers). --orcid takes them all."""
    def test_orcid_takes_every_record(self):
        calls = []
        def oa(path, **q):
            calls.append((path, q))
            if path == "authors": return {"results": [{"id": "https://openalex.org/A2", "display_name": "Q B Pham", "works_count": 12},
                                                       {"id": "https://openalex.org/A1", "display_name": "Quoc Bao Pham", "works_count": 258}]}
            return {"results": [], "meta": {}}
        with mock.patch.object(cp, "openalex", oa):
            recs = cp.resolve_author(SimpleNamespace(openalex=None, orcid="0000-0002-0468-5962"))
            self.assertEqual([r["id"].rsplit("/", 1)[1] for r in recs], ["A1", "A2"])   # largest first
            self.assertEqual(calls[0], ("authors", {"filter": "orcid:0000-0002-0468-5962", "per-page": 25}))
            list(cp.author_works([r["id"] for r in recs], 0))
            self.assertEqual(calls[-1][1]["filter"], "author.id:A1|A2")

class Paging(unittest.TestCase):
    def test_page_without_key_cursor_with_key(self):
        seen = []
        def fake(url, accept=None):
            seen.append(url); return fake_get(url)
        with mock.patch.object(cp, "get", fake), mock.patch.object(cp, "OA_KEY", ""):
            self.assertEqual(len(list(cp.author_works(AID, 0))), 3)
        self.assertTrue(any("page=1&" in u for u in seen) and not any("cursor=" in u for u in seen))
        seen.clear()
        with mock.patch.object(cp, "get", fake), mock.patch.object(cp, "OA_KEY", "k"):
            self.assertEqual(len(list(cp.author_works(AID, 0))), 3)
        self.assertTrue(any("cursor=%2A" in u for u in seen))

class Cache(unittest.TestCase):
    def test_404_cached(self):
        import urllib.error
        d = tempfile.mkdtemp(); old, cp.CACHE = cp.CACHE, d
        calls = []
        def boom(req, timeout=0):
            calls.append(req.full_url); raise urllib.error.HTTPError(req.full_url, 404, "nf", {}, None)
        orig, cp.urllib.request.urlopen = cp.urllib.request.urlopen, boom
        try:
            self.assertIsNone(cp.get("https://example.org/x"))
            self.assertIsNone(cp.get("https://example.org/x"))
            self.assertEqual(len(calls), 1)
        finally:
            cp.urllib.request.urlopen, cp.CACHE = orig, old

    def test_temporary_errors_retried_and_not_cached(self):
        import urllib.error
        d = tempfile.mkdtemp(); old, cp.CACHE = cp.CACHE, d
        calls, codes = [], [503, 429, None]   # fails twice, then answers
        def flaky(req, timeout=0):
            calls.append(req.full_url); c = codes[len(calls) - 1]
            if c: raise urllib.error.HTTPError(req.full_url, c, "busy", {"Retry-After": "1"}, None)
            return io.BytesIO(b'{"ok": 1}')
        orig, cp.urllib.request.urlopen = cp.urllib.request.urlopen, flaky
        try:
            with mock.patch.object(cp.time, "sleep") as slept:
                self.assertEqual(cp.get("https://example.org/y"), '{"ok": 1}')
            self.assertEqual((len(calls), [c.args[0] for c in slept.call_args_list][:2]), (3, [1, 1]))
            calls.clear(); codes[:] = [503, 503, 503]
            with mock.patch.object(cp.time, "sleep"), self.assertRaises(urllib.error.HTTPError):
                cp.get("https://example.org/z")
            self.assertEqual(os.listdir(d), [cp.hashlib.sha1(b"https://example.org/y").hexdigest()])   # failure not cached
        finally:
            cp.urllib.request.urlopen, cp.CACHE = orig, old

class SourceDown(unittest.TestCase):
    """One service down must not lose the paper or what the other sources found."""
    def test_europepmc_down_keeps_the_work(self):
        import urllib.error
        def get(url, accept=None):
            if "europepmc" in url or "ncbi" in url: raise urllib.error.HTTPError(url, 503, "down", {}, None)
            return json.dumps(CROSSREF_PLAIN)
        errors = []
        with mock.patch.object(cp, "get", get):
            self.assertEqual(cp.role_sources("10.1/x", None, errors), [])
            self.assertEqual(errors, ["europepmc: HTTP 503"])   # search and NCBI both down
            # Crossref has roles: Europe PMC is not asked, nothing fails
            errors = []
            with mock.patch.object(cp, "get", lambda url, accept=None: json.dumps(CROSSREF_ROLES)):
                self.assertEqual([s for s, _ in cp.role_sources("10.1/x", "PMC1", errors)], ["crossref"])
            self.assertEqual(errors, [])

    def test_search_down_ncbi_finds_the_pmcid(self):
        import urllib.error
        def get(url, accept=None):
            if "rest/search" in url: raise urllib.error.HTTPError(url, 503, "down", {}, None)
            if "idconv" in url: return json.dumps({"records": [{"doi": "10.1/x", "pmcid": "PMC9"}]})
            if "PMC9/fullTextXML" in url: return JATS
            return json.dumps(CROSSREF_PLAIN)
        errors = []
        with mock.patch.object(cp, "get", get):
            self.assertEqual([s for s, _ in cp.role_sources("10.1/x", None, errors)], ["europepmc"])
        self.assertEqual(errors, [])

    def test_endpoint_given_up_after_failures_in_a_row(self):
        import urllib.error
        d = tempfile.mkdtemp(); old, cp.CACHE = cp.CACHE, d
        calls = []
        def urlopen(req, timeout=0):
            calls.append(req.full_url)
            if "search" in req.full_url: raise urllib.error.HTTPError(req.full_url, 503, "down", {}, None)
            if "bad" in req.full_url: raise urllib.error.HTTPError(req.full_url, 400, "bad filter", {}, None)
            return io.BytesIO(b"<x/>")
        orig, cp.urllib.request.urlopen = cp.urllib.request.urlopen, urlopen
        cp.FAILED.clear()
        try:
            with mock.patch.object(cp.time, "sleep"):
                for i in range(5):
                    with self.assertRaises(urllib.error.URLError):
                        cp.get(f"https://www.ebi.ac.uk/europepmc/webservices/rest/search?query={i}")
                self.assertEqual(len(calls), 3 * cp.TRIES)   # requests 4 and 5 not sent
                # the same host's full text is another endpoint, still asked
                self.assertEqual(cp.get("https://www.ebi.ac.uk/europepmc/webservices/rest/PMC1/fullTextXML"), "<x/>")
                # a 400 is an answer, not an outage: never given up on
                for i in range(5):
                    with self.assertRaises(urllib.error.HTTPError): cp.get(f"https://api.openalex.org/works?bad={i}")
                self.assertEqual(sum("openalex" in c for c in calls), 5)
            self.assertIn("skipped", cp._err(urllib.error.URLError("skipped: 3 requests in a row failed earlier in this run")))
        finally:
            cp.urllib.request.urlopen, cp.CACHE = orig, old
            cp.FAILED.clear()

    def test_fetch_records_the_gap(self):
        import urllib.error
        def get(url, accept=None):
            if "europepmc" in url: raise urllib.error.HTTPError(url, 503, "down", {}, None)
            return fake_get(url, accept)
        tmp = tempfile.mkdtemp(); out = os.path.join(tmp, "w.jsonl"); err = io.StringIO()
        with mock.patch.object(cp, "get", get), redirect_stderr(err):
            cp.cmd_fetch(SimpleNamespace(orcid="0000-0002-1825-0097", openalex=None, output=out, limit=0))
        _, rows = cp.load(out)
        self.assertEqual(len(rows), 3)   # nothing dropped
        by = {r["doi"]: r for r in rows}
        self.assertEqual(by["10.1/jats"]["errors"], ["europepmc: HTTP 503"])
        self.assertEqual((by["10.1/cr"]["source"], by["10.1/cr"]["errors"]), ("crossref", []))
        self.assertIn("source was unavailable", err.getvalue())
        out_p = io.StringIO()
        with redirect_stdout(out_p): cp.cmd_profile(SimpleNamespace(jsonl=out, cohort=None, csv=None, svg=None, min_year=None, index_svg=None))
        self.assertIn("run fetch again", out_p.getvalue())

class ArticlePages(unittest.TestCase):
    """Shared with the report page's tests: both readers must agree on every case."""
    def test_shared_fixture_cases(self):
        with open(os.path.join(HERE, "fixtures", "article_html.json"), encoding="utf-8") as f:
            cases = json.load(f)["cases"]
        for case in cases:
            with self.subTest(case["name"]):
                r, e = cp.parse_article_html(case["html"]), case["expect"]
                self.assertEqual([r["doi"], r["year"], len(r["contributors"])], [e["doi"], e["year"], e["n_authors"]])
                self.assertEqual([sorted(c["roles"]) for c in r["contributors"]], e["roles"])
                self.assertEqual(r["statement"], e["statement"])
                if "names" in e:
                    self.assertEqual([[c["name"], c["family"]] for c in r["contributors"]], e["names"])

class PdfStatements(unittest.TestCase):
    """Real pdftotext output: page furniture dropped, the section ends at the next heading, and the
    roles match an independent reference (JATS role tags, Crossref deposits)."""
    def test_real_pdf_sections(self):
        with open(os.path.join(HERE, "fixtures", "pdf_statements.json"), encoding="utf-8") as f:
            cases = json.load(f)["cases"]
        for case in cases:
            with self.subTest(case["name"]):
                stmt = cp.statement_from_lines(case["lines"] + case["repeated_elsewhere"] * 2, paragraph=True)
                cs = [{"name": n, "roles": []} for n in case["authors"]]
                cp.parse_statement(cs, stmt or "")
                self.assertEqual([sorted(c["roles"]) for c in cs], case["roles"])
                self.assertFalse(any(l in (stmt or "") for l in case["repeated_elsewhere"]))

    def test_heading_needs_a_colon_or_its_own_line(self):
        self.assertIsNone(cp.statement_from_lines(["Author contributions are listed in the table below.", "Conceptualization, A.B."]))
        self.assertEqual(cp.statement_from_lines(["Author contributions", "Methodology, A.B."]), "Methodology, A.B.")
        self.assertEqual(cp.statement_from_lines(["Funding acquisition: A.B.", "Author Contributions: Software, A.B."], paragraph=True), "Software, A.B.")
        # Springer PDFs run the heading into the text; IWA adds "STATEMENT"; a period after it (Copernicus)
        self.assertEqual(cp.statement_from_lines(["Author contributions Conceptualization: MS, WFMT; supervision, funding",
                                                  "acquisition: HT, CG.", "Funding Open Access funding enabled"], paragraph=True),
                         "Conceptualization: MS, WFMT; supervision, funding acquisition: HT, CG.")
        self.assertEqual(cp.statement_from_lines(["AUTHOR CONTRIBUTIONS STATEMENT", "Software, A.B."], paragraph=True), "Software, A.B.")
        self.assertEqual(cp.statement_from_lines(["Author contributions. All authors wrote it."], paragraph=True), "All authors wrote it.")
        # a two-column PDF's body wrapped one word per line: "contributions" alone is not a heading
        self.assertIsNone(cp.statement_from_lines(["citizen", "contributions", "into", "stakeholders"], paragraph=True))

class Fulltext(unittest.TestCase):
    """credit-profile fulltext: files the user downloaded fill works no open source covered."""
    def setUp(self):
        with open(os.path.join(HERE, "fixtures", "article_html.json"), encoding="utf-8") as f:
            self.cases = {c["expect"]["doi"]: c["html"] for c in json.load(f)["cases"]}
        self.tmp = tempfile.mkdtemp(); self.dir = os.path.join(self.tmp, "papers"); os.mkdir(self.dir)
        row = lambda doi, names, ti: {"doi": doi, "year": 2026, "title": doi, "roles": [], "source": None, "statement": None,
                                     "target_index": ti, "n_authors": len(names), "position": "first" if ti == 0 else "middle",
                                     "contributors": [{"name": n, "family": None, "orcid": None, "roles": [], "degree": {}} for n in names]}
        self.jsonl = os.path.join(self.tmp, "a.jsonl")
        with open(self.jsonl, "w", encoding="utf-8") as f:
            f.write(json.dumps({"_author": {"name": "Tianzhao Ma", "names": ["Tianzhao Ma"], "orcid": None}}) + "\n")
            for r in (row("10.1088/1361-6501/aea4e3", ["Tianzhao Ma", "Gaochun Li"], 0),
                      row("10.1016/j.x.2025.1", ["Tianzhao Ma", "Bo Li"], 0),
                      row("10.1000/pdf", ["Jane Doe", "Tianzhao Ma"], 1),
                      row("10.1000/none", ["Tianzhao Ma"], 0)):
                f.write(json.dumps(r) + "\n")
    def put(self, name, text):
        with open(os.path.join(self.dir, name), "w", encoding="utf-8") as f: f.write(text)
    def run_cmd(self, folder):
        err, out = io.StringIO(), io.StringIO()
        with redirect_stderr(err), redirect_stdout(out): cp.cmd_fulltext(SimpleNamespace(jsonl=self.jsonl, folder=folder, output=None))
        return out.getvalue() + err.getvalue()

    def test_a_paper_citing_the_work_is_not_that_work(self):
        """Another paper's PDF lists the author's work in its references: its statement must not credit
        the author's paper (seen in a Zotero library: a 2023 statement applied to a 2020 paper)."""
        other = ("Journal Y  https://doi.org/10.5555/other.1\n\nAuthor Contributions: Methodology, T.M.; software, B.L.\n\n"
                 "References\nMa T, Li B. 2025. doi:10.1016/j.x.2025.1\n")
        notitle = "\fThe Measurement of Things\nTianzhao Ma\n\nAuthor Contributions: Software, T.M.\n"   # no DOI: title on page 1
        ft = lambda txt: {"doi": None, "text": txt, "head": cp.first_page(txt)}
        by = {"10.1016/j.x.2025.1": {"title": "10.1016/j.x.2025.1"}, "10.1000/none": {"title": "The measurement of things in general"}}
        self.assertIsNone(cp.which_work("a.pdf", dict(ft(other), doi="10.5555/other.1"), by))
        self.assertIsNone(cp.which_work("a.pdf", ft(other), by))            # no own DOI found: still not from the references
        self.assertEqual(cp.first_page("Title page\n10.1/a\fpage two 10.1/b"), "Title page\n10.1/a")
        by["10.1000/none"]["title"] = "The Measurement of Things"
        self.assertEqual(cp.which_work("x.pdf", ft(notitle.lstrip("\f")), by), "10.1000/none")

    def test_elsevier_xml_and_web_page_saved_as_xml(self):
        r = cp.read_fulltext(os.path.join(HERE, "fixtures", "elsevier_min.xml"))
        self.assertEqual((r["doi"], r["roles_from"]), ("10.1016/j.example.2024.100183", "structured"))
        self.assertEqual([(c["name"], c["orcid"], c["roles"]) for c in r["contributors"]],
                         [("Jane Doe", "0000-0002-1825-0097", ["conceptualization", "writing-review-editing"]), ("Bo Li", None, ["software"])])
        self.assertEqual(r["statement"], "Jane Doe: Conceptualization, Writing – review & editing. Bo Li: Software.")
        page = os.path.join(self.dir, "10_1088_x.xml")                       # a saved article page with an .xml name
        self.put("10_1088_x.xml", self.cases["10.1088/1361-6501/aea4e3"])
        self.assertEqual(cp.read_fulltext(page)["doi"], "10.1088/1361-6501/aea4e3")
        self.put("10_1088_x.pdf", self.cases["10.1088/1361-6501/aea4e3"])   # a web page saved as .pdf: no pdftotext
        with mock.patch.object(cp, "pdf_text", side_effect=AssertionError("not a PDF")):
            self.assertEqual(cp.read_fulltext(os.path.join(self.dir, "10_1088_x.pdf"))["doi"], "10.1088/1361-6501/aea4e3")

    def test_lists_works_without_roles(self):
        out = self.run_cmd(None)
        self.assertIn("4 of 4 works have no CRediT roles", out)
        self.assertIn("https://doi.org/10.1000/pdf", out)

    def test_html_text_and_pdf(self):
        self.put("iop page.html", self.cases["10.1088/1361-6501/aea4e3"])   # DOI from the page's metadata
        self.put("10.1016_j.x.2025.1.txt",                                    # DOI from the file name; statement wraps
                 "Results.\n\nCRediT authorship contribution statement\nTianzhao Ma: Conceptualization,\nMethodology. Bo Li: Software.\n\nFunding\nNone.\n")
        self.put("paper.pdf", "%PDF-1.4 binary")
        self.put("unrelated.html", "<html><head><meta name='citation_doi' content='10.9999/other'></head></html>")
        pdf = "Journal X  https://doi.org/10.1000/pdf\n\nAuthor Contributions: Methodology, T.M.; software, J.D.\n\nReferences\ndoi:10.1088/1361-6501/aea4e3\n"
        with mock.patch.object(cp.shutil, "which", return_value="/usr/bin/pdftotext"), \
             mock.patch.object(cp.subprocess, "run", return_value=SimpleNamespace(stdout=pdf.encode())):
            out = self.run_cmd(self.dir)
        _, rows = cp.load(self.jsonl)
        by = {r["doi"]: r for r in rows}
        iop = by["10.1088/1361-6501/aea4e3"]
        self.assertEqual((iop["source"], iop["match"], iop["roles_from"]), ("file", "name", "structured"))
        self.assertEqual(sorted(iop["roles"]), ["conceptualization", "data-curation", "writing-original-draft", "writing-review-editing"])
        self.assertEqual(len(iop["contributors"]), 6)   # the page's own author list replaces OpenAlex's
        self.assertEqual((by["10.1016/j.x.2025.1"]["roles"], by["10.1016/j.x.2025.1"]["roles_from"]), (["conceptualization", "methodology"], "statement"))
        self.assertEqual((by["10.1000/pdf"]["roles"], by["10.1000/pdf"]["file"]), (["methodology"], "paper.pdf"))   # first DOI in the text, not the reference
        self.assertEqual(by["10.1000/none"]["roles"], [])
        self.assertIn("1 files are not among the works without roles", out)   # counted, not listed
        self.assertIn("roles added for 3 works", out)
        with open(self.jsonl, encoding="utf-8") as f: self.assertEqual(json.loads(f.readline())["format"], cp.FORMATS["jsonl"])

    def test_jats_xml_by_file_name(self):
        self.put("10.1000_none.xml", JATS)   # roles for Müller and Rossi; this author is on neither
        out = self.run_cmd(self.dir)
        r = {r["doi"]: r for r in cp.load(self.jsonl)[1]}["10.1000/none"]
        self.assertEqual((r["source"], r["target_index"], r["roles"]), ("file", None, []))
        self.assertIn("roles, author not matched", out)

    def test_pdf_without_pdftotext_says_how(self):
        self.put("paper.pdf", "%PDF-1.4")
        with mock.patch.object(cp.shutil, "which", return_value=None):
            out = self.run_cmd(self.dir)
        self.assertIn("needs pdftotext", out)
        self.assertIn("roles added for 0 works", out)

    def test_works_with_roles_are_not_touched(self):
        _, rows = cp.load(self.jsonl)
        rows[0].update(roles=["software"], source="crossref")
        with open(self.jsonl, "w", encoding="utf-8") as f:
            f.write(json.dumps({"_author": {"name": "Tianzhao Ma"}}) + "\n"); f.writelines(json.dumps(r) + "\n" for r in rows)
        self.put("iop.html", self.cases["10.1088/1361-6501/aea4e3"])
        self.assertIn("are not among the works without roles", self.run_cmd(self.dir))
        self.assertEqual(cp.load(self.jsonl)[1][0]["roles"], ["software"])

class Statements(unittest.TestCase):
    """Shared with the report page's tests: both parsers must agree on every case."""
    def test_shared_fixture_cases(self):
        with open(os.path.join(HERE, "fixtures", "statements.json"), encoding="utf-8") as f:
            cases = json.load(f)["cases"]
        for case in cases:
            with self.subTest(case["name"]):
                cs = [{"name": n, "family": None, "orcid": None, "roles": [], "degree": {}} for n in case["authors"]]
                assigned, unresolved = cp.parse_statement(cs, case["statement"])
                self.assertEqual([c["roles"] for c in cs], case["roles"])
                self.assertEqual((assigned, unresolved), (case["assigned"], case["unresolved"]))

    def test_old_jsonl_rows_are_parsed_on_load(self):
        # fetched before statement parsing: OpenAlex author list + statement, no roles
        row = {"doi": "10.1/s", "year": 2021, "position": "first", "target_index": 0, "n_authors": 2, "source": None,
               "roles": [], "statement": "Conceptualization, J.D.; software, B.R.",
               "contributors": [{"name": "Jane Doe", "family": None, "roles": []}, {"name": "Bruno Rossi", "family": None, "roles": []}]}
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "a.jsonl")
            with open(path, "w", encoding="utf-8") as f:
                f.write(json.dumps({"_author": {"name": "Jane Doe", "names": ["Jane Doe"]}}) + "\n" + json.dumps(row) + "\n")
            _, rows = cp.load(path)
        self.assertEqual((rows[0]["roles"], rows[0]["roles_from"], rows[0]["role_counts"]["software"]),
                         (["conceptualization"], "statement", 1))
        ag = cp.aggregate(rows)
        self.assertEqual((ag["covered"], ag["from_statement"], ag["roles"]["conceptualization"]["from_statement"]), (1, 1, 1))

class Formats(unittest.TestCase):
    """Contract file versions: written on every file, old files read as before, newer ones refused."""
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
    def jsonl(self, head):
        p = os.path.join(self.tmp, "a.jsonl")
        with open(p, "w", encoding="utf-8") as f: f.write(json.dumps(head) + "\n")
        return p
    def cohort(self, **extra):
        p = os.path.join(self.tmp, "c.json")
        with open(p, "w", encoding="utf-8") as f: json.dump(dict({"_cohort": {"subfield": {"id": "1"}}, "papers": []}, **extra), f)
        return p

    def test_versions_agree_with_the_report_page(self):
        js = open(os.path.join(HERE, "..", "web", "core", "util.js"), encoding="utf-8").read()
        for kind, v in cp.FORMATS.items():
            self.assertRegex(js, rf"CP\.FORMATS = \{{[^}}]*\b{kind}: {v}\b")
    def test_unversioned_files_are_read_as_before(self):
        self.assertEqual(cp.load(self.jsonl({"_author": {"name": "T"}}))[0]["name"], "T")
        self.assertEqual(cp.load_cohort(self.cohort())[1], [])
    def test_current_version_is_read(self):
        self.assertEqual(cp.load(self.jsonl({"_author": {"name": "T"}, "format": cp.FORMATS["jsonl"]}))[0]["name"], "T")
        self.assertEqual(cp.load_cohort(self.cohort(format=cp.FORMATS["cohort"]))[1], [])
    def test_newer_version_is_refused(self):
        with self.assertRaises(SystemExit) as e: cp.load(self.jsonl({"_author": {"name": "T"}, "format": 99}))
        self.assertIn("Update credit-profile", str(e.exception.code))
        with self.assertRaises(SystemExit) as e: cp.load_cohort(self.cohort(format=99))
        self.assertIn("newer", str(e.exception.code))
    def test_not_a_cohort_file(self):
        p = os.path.join(self.tmp, "x.json")
        with open(p, "w") as f: json.dump({"papers": []}, f)
        with self.assertRaises(SystemExit) as e: cp.load_cohort(p)
        self.assertIn("not a cohort file", str(e.exception.code))

if __name__ == "__main__":
    unittest.main()
