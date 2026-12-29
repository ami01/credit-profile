# credit-profile

[![arXiv](https://img.shields.io/badge/arXiv-2612.43606-b31b1b.svg)](https://arxiv.org/abs/2612.43606)
[![DOI](https://img.shields.io/badge/Zenodo-10.5281%2Fzenodo.25757871-1682d4.svg)](https://doi.org/10.5281/zenodo.25757871)
[![tests](https://github.com/ami01/credit-profile/actions/workflows/tests.yml/badge.svg)](https://github.com/ami01/credit-profile/actions/workflows/tests.yml)

CRediT contributor-role profiles for researchers: what roles an author actually
declared across their published papers (Conceptualization, Methodology, Data
curation, …), compared with their co-authors and with their field.

One Python module, standard library only (Python 3.9+). No API key required.

**Preprint:** Aman Arora (2026), *credit-profile: CRediT contributor-role profiles of researchers from open
metadata and from full texts*, [arXiv:2612.43606](https://arxiv.org/abs/2612.43606) (not yet peer reviewed). It describes
the design, the validation (identical roles for 995 of 1,066 authors, 93.3%) and how many papers carry roles in practice.
See [How to cite](#how-to-cite).

**Status: early release (0.1.2).** Offline tests, plus checks against the live services
(OpenAlex, Crossref, Europe PMC, NCBI, publisher pages) in October 2026; see *Checked live*.

**[Tutorial: profiles from full texts](examples/README.md)** with 35 open-access example articles.
**[Tutorial video](https://github.com/ami01/credit-profile/releases/download/v0.1.0/credit-profile-tutorial.mp4)** (3 minutes, on the v0.1.0 release). It is built from real runs by [`docs/tutorial/`](docs/tutorial/README.md).

## Install

The report page needs no install: [open it online](https://ami01.github.io/credit-profile/) ([demo](https://ami01.github.io/credit-profile/#demo)) or use the file
offline (below). Your files are read in the browser and never uploaded. For the command line:

```bash
pipx install git+https://github.com/ami01/credit-profile   # or: uv tool install git+https://github.com/ami01/credit-profile
credit-profile --version
```

`pip install git+https://github.com/ami01/credit-profile` works too (best inside a virtualenv).
From a clone, `./credit-profile …` runs without installing. Update with `pipx upgrade credit-profile`.

## Browser extension

On any article page, click the extension's button to see each author's CRediT roles. It reads them
from the page itself (eLife, PLOS, IOP list them; MDPI and Elsevier have a statement), else from
Crossref, else from the Europe PMC full text, and says where it looked. It also works in the browser's
PDF viewer when the address contains the DOI. **Collect** papers as you read, then **Download** them
as a `.jsonl` and drop it on the report page.

```bash
python3 extension/build.py     # -> extension/dist/chrome, extension/dist/firefox (+ .zip for the stores)
```

Firefox: install it from [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/credit-profile-credit-roles/).
To run your own build:

Chrome / Edge: `chrome://extensions` → Developer mode → Load unpacked → `extension/dist/chrome`.
Firefox: `about:debugging` → This Firefox → Load Temporary Add-on → `extension/dist/firefox/manifest.json`.

It reads a page only when you click the button (`activeTab`), sends only the paper's DOI, and only to
Crossref, Europe PMC and NCBI. It keeps collected papers in the browser's extension storage
([privacy policy](extension/store/PRIVACY.md)). Store listing text and images: [`extension/store/`](extension/store/README.md).

## Report page (offline, no install)

Open **`web/dist/credit-profile.html`** in any browser: it is one self-contained file
(it works from a USB stick, by email, or with no internet). Drop files on it:

| You have | What you get |
|---|---|
| `.bib`, `.ris`, CSL-JSON / Zotero export, a pasted reference list or DOI list | output over time, authorship (first / corresponding), subjects, co-authors, venues |
| JATS article XML from PubMed Central (`.xml`) | the above **plus CRediT roles** |
| a `.jsonl` from `credit-profile fetch` (online) | the above with roles from Crossref / Europe PMC and OpenAlex subjects |
| `cohort-*.json` from `credit-profile cohort` | role index against the field |

Nothing is uploaded. Click **Demo** to try it with a fictional author.

**Whose profile.** The page suggests the person who appears on most papers (in a list of
someone's own publications that is the owner). Add name variants (`Jane Doe; J. A. Doe`)
or an ORCID iD to fix misses; papers where the author can't be found are listed, not hidden.

**Subjects.** Each paper gets an OpenAlex subfield: from OpenAlex itself when online,
otherwise by ranking the 4,516 OpenAlex topics against its title, keywords and abstract
(BM25). Short, ambiguous titles are resolved with the author's other papers (marked "·",
hover for the evidence). Abstracts help a lot: titles alone are often too short.

**Profile in one subject only** (e.g. meteorology for someone who also publishes in
physics): Subject → *Custom subject…*, type words (`meteorology, monsoon, cyclone,
precipitation`), press *Find topics*, untick anything off-target. You can also star
example papers. The relevance slider and per-paper *auto → in → out* override decide the
final set; every chart, tile and the role index follow it. OpenAlex spreads such subjects
over several subfields (most climate work sits under *Environmental Science*), which is
why the custom subject usually beats picking one field.

URL options, for sharing a view: `credit-profile.html#custom=meteorology,monsoon&from=2015&position=last`
(also `subject=field:19`, `min=0.5`, `to=`, `theme=dark`, `demo`).

**One report, any source.** Every chart card is always shown, whether the data came from an
online fetch or from offline exports; a card with nothing to show says what is missing. To
write a report that opens with its data already loaded (to email or archive):

```bash
python3 web/tools/build.py --data jane.jsonl -o jane.html                      # online fetch
python3 web/tools/build.py --data refs.ris PMC1234567.xml -o profile.html       # offline files
```

**One person's list.** The page warns when the file does not look like one person's publications
(the chosen author is on fewer than half of the papers that list authors, e.g. a lab's or a
search's export), and counts only that person's papers. Subjects are read from each paper's own
words. Generic MeSH tags (Humans, Male, Rats, …) barely count, and the author's other papers can
settle an ambiguous paper's subject but cannot override clear evidence.

**Data checks.** Records are set aside, with the reason shown in the table, when they are
editorial items (book reviews, announcements, contents), when the DOI carries a year well before
the recorded one, or when a small tail of papers follows a 10+ year gap in output (typically old
papers re-dated when a publisher put its archive online). Set *Use* to *in* to count one anyway.

Source files live in `web/` (`core/` is shared logic, `app/` the page). Rebuild the single file
with `python3 web/tools/build.py`; refresh the topic lexicon with `python3 web/tools/build_lexicon.py`.
Tests: `node --test web/test/*.test.js extension/test/*.test.js`. In a real Firefox (online):
`node extension/test/firefox-e2e.js /path/to/firefox`.

## Two ways to build a profile: online and offline

Both end in the same `.jsonl` file, so `profile`, its charts and the report page look the same either way.

```
online   credit-profile fetch --orcid ID -o NAME.jsonl                  open sources: OpenAlex, Crossref, Europe PMC
           + credit-profile fulltext NAME.jsonl FOLDER                    any full texts you have, to fill the gaps
offline  credit-profile local --refs library.ris --author "Name" --folder FOLDER -o NAME.jsonl
                                                                          your reference-manager export + your full texts,
                                                                          nothing sent anywhere
then     credit-profile profile NAME.jsonl --csv NAME.csv --svg NAME-roles.svg --index-svg NAME-index.svg
```

**Offline** reads the works and their author lists from a RIS or BibTeX export (Zotero, EndNote, Mendeley),
keeps the given person's papers, and takes roles from the files the export links to (Zotero's attached PDFs)
or from a folder: PDF, saved article pages, JATS or Elsevier XML, or text. Use the full texts you have
access to: open-access copies, your institution's subscriptions, or a publisher's text-and-data-mining
service. `credit-profile` downloads nothing itself and reads only the files you give it.

Open sources cover few papers: for most authors a few percent carry machine-readable roles. Full texts close
much of the gap. One researcher's 66 papers in a review library: 22 with roles from the library's PDFs and
XML (33%), against 1 from open sources.

A profile built offline, names blurred:

| | |
|---|---|
| ![Overview: papers, years, authorship, co-authors, share with role data](examples/images/offline-overview.png) | ![CRediT roles by authorship position](examples/images/offline-roles.png) |
| ![Role index against the author's co-authors](examples/images/offline-index.png) | ![Frequent co-authors](examples/images/offline-coauthors.png) |

The tutorial [`examples/README.md`](examples/README.md) walks through both, with 35 open-access articles.

## Command line (online fetch)

```bash
credit-profile search "Jane Doe"                        # find the OpenAlex author id
credit-profile fetch --orcid 0000-0002-1825-0097 -o jane.jsonl
credit-profile profile jane.jsonl --csv jane.csv --svg jane.svg
```

Add a field baseline:

```bash
credit-profile subfields "water science"                # -> subfield id, e.g. 2312
credit-profile cohort --subfield 2312 --years 2018-2025 --sample 1000
credit-profile profile jane.jsonl --cohort cohort-2312.json --index-svg jane-index.svg
```

**Papers no open source covers.** Most publishers block automated downloads, but you can save
what your browser shows you:

```bash
credit-profile fulltext jane.jsonl            # the works still without roles, with DOI links
credit-profile fulltext jane.jsonl papers/    # read the files you saved there; updates jane.jsonl
```

It reads saved article pages (`.html`), JATS (`.xml`), text (`.txt`) and PDFs (through
`pdftotext`; macOS `brew install poppler`, Debian/Ubuntu `apt install poppler-utils`). A file is
matched to its paper by its own DOI (in the metadata or on the first page), a DOI in its file name
(`10.3390_w12061549.pdf`) or the work's title on the first page, never by a DOI elsewhere in the text. Article pages often list each author's roles (eLife, PLOS,
IOP) or carry an "Author contributions" statement (MDPI, Elsevier, PLOS and eLife PDFs); both are
read. In PDFs, running heads, feet and page numbers are removed first, since statements often cross a
page break. Works that
already have roles are never changed. The report page reads saved `.html` pages too: drop them
next to the reference-manager export.

Optional environment variables:

| Variable | Purpose |
|---|---|
| `OPENALEX_MAILTO` / `CROSSREF_MAILTO` | your email, for the APIs' "polite pool" (faster, more reliable) |
| `OPENALEX_API_KEY` | recommended. Free at openalex.org/settings/api. Without one, all keyless users on your network share a small daily budget, and paging falls back to `page=` (fine up to 10,000 works) |
| `CREDIT_CACHE` | response cache directory (default `~/.cache/credit-profile`) |

Every HTTP response is cached per URL, so re-running `fetch` or `cohort` is free.

## Where the data comes from

1. **OpenAlex** — author lookup (ORCID or id), their works, author position, corresponding author,
   and each paper's primary-topic subfield. (Its PMCIDs were missing in October 2026; see below.)
2. **Crossref** `/works/{doi}` — CRediT contributor roles, deposited under schema 5.5 and in the
   REST API since May 2026 as `author[].role = [{"vocabulary": "credit", "role": "data-curation"}, …]`
   (`vocabulary: "crossref"` entries such as `author` are not CRediT and are skipped). New but
   growing fast: in October 2026 about half of new MDPI papers and a quarter of new IOP papers
   carried them, and eLife nearly all; older papers mostly have none.
3. **Europe PMC** full-text JATS — `<role>` tags on open-access PMC papers, asked only when
   Crossref has no roles. Still the main source for papers before 2026. The PMCID comes from
   OpenAlex when it has one, else Europe PMC search, and NCBI's ID converter when that search is down.

If a source is down, requests are retried, then the paper is kept without that source and marked
(`"errors"` in the `.jsonl`, `!` in the output). Run the same `fetch` again later: answers already
received are cached, so only the gaps are re-requested.

Structured CRediT metadata is used first. When a paper has no role tags but a free-text
"Author contributions" statement, both the CLI and the report page read CRediT roles from it if
it follows one of the two common shapes (role first, MDPI: `Conceptualization, R.C. and A.A.; …`;
name first, Elsevier: `Jane Doe: Conceptualization, Methodology. …`). Such roles are marked `*` and
stored with `"roles_from": "statement"`; `profile` also reads statements in `.jsonl` files fetched
before this existed. Both parsers are held to the same cases in `tests/fixtures/statements.json`.

The author is found on each paper by ORCID first, then by a name that is unique on that paper
(`Doe, Jane`, `Jane Doe` and `Doe J` all work; an author with a different ORCID never matches).
The CLI and the report page agree on every case in `tests/fixtures/matching.json`; the CLI also
falls back to author position when the author counts agree and no name fits.

`fetch` also keeps each work's OpenAlex author list, venue, citation count and open-access
status, so co-author, team-size and venue charts work without role data.

**Read the coverage line first.** Papers without role data count as *no data*,
not *no contribution*. Coverage is typically well under half of an author's
papers and lower for older or non-biomedical work.

## What `profile` reports

Per CRediT role:

| Column | Meaning |
|---|---|
| `papers` | covered papers in which the author held the role |
| `% cov` | share of covered papers |
| `fract` | fractional credit: a role shared by k authors gives each 1/k |
| `first+corr/first/corr/co/not recorded` | split by authorship (below) |
| `index` | observed ÷ expected vs. co-authors (below) |
| field `index` | observed ÷ expected vs. the field cohort (below) |

Plus a leadership index (conceptualization, supervision, funding acquisition,
project administration), a hands-on index (investigation, data curation,
software, formal analysis, validation), and breadth (roles at or above 1.0).
There is deliberately **no single overall score**.

### Authorship

Each paper is put in one category: **first & corresponding**, **first only**, **corresponding only**,
or **co-author**. First and corresponding author are kept apart because they often differ: the first
author usually did the work, the corresponding author answers for it. The corresponding author comes
from OpenAlex (`is_corresponding`) online, or from JATS (`corresp="yes"`, a corresponding `xref`, or an
MDPI-style correspondence note) offline. BibTeX and RIS do not record it, and OpenAlex rarely does for
older papers: such papers are shown as **corresponding not recorded**, never as "not corresponding".

The role index below still compares like with like by author *slot* (first, middle, last): field
cohorts and offline files carry no corresponding flag to build that baseline from.

### Co-author index

Expected = how often the author's own co-authors, in the same author position and
team-size band (1-2, 3-5, 6-10, 11-20, 21+), held the role on the same papers.
1.0 = typical among their collaborators. 95% CIs use Byar's approximation. Shown
from 5 covered papers. Sparse cells (< 10 slots) back off to position only, then
to all positions pooled, with a warning when pooling dominates (e.g. an author
who is nearly always last author: their baseline is then mostly their students).

### Field-cohort index

`cohort` draws a seeded random sample of a subfield's articles, keeps those with
structured roles, and stores each paper's roles per author slot. `profile
--cohort` compares each of the author's papers with the cohort for *that paper's*
subfield, same position and team-size band. Repeat `--cohort` for authors who
publish across subfields. The author's own papers are excluded from the cohort;
papers with no matching cohort are listed as not compared.

By default the cohort samples only papers open access in PubMed Central, which skews it toward
biomedical and open-access venues. Sampling uses OpenAlex's `has_pmcid` filter when it matches
anything; otherwise it samples PubMed-indexed papers and looks up each one in Europe PMC (slower:
about a third of them are open access in PMC). `--any-source` widens it (Crossref roles only
for non-PMC papers: worthwhile for 2026 papers, rare before). Under ~100 papers with roles, the field index is
noisy and `cohort` says so.

Percentiles against other authors are not computed: a random sample of papers
rarely contains enough papers per author to rank them.

## Limits worth stating whenever you share results

- CRediT roles are **self-reported** by author teams; gift roles happen.
- Many teams list "Writing – review & editing" for everyone.
- Degree (lead / equal / supporting) is rarely recorded.
- Coverage bias: authors who publish in CRediT-tagging journals look more complete.
- Use profiles for context, not for ranking people (see DORA / CoARA).

## Checked live (25 October 2026)

- **OpenAlex PMCIDs**: none recorded. `has_pmcid:true` is accepted but matches nothing (0 of
  94,000 recent ecology papers, 18,000 of them in PubMed), so `cohort` would have sampled no papers.
  It now falls back as above. `primary_topic.subfield.id` works; `topics.subfield.id` stays as the
  fallback for an HTTP 400.
- **OpenAlex sampling**: the same `seed` gives the same papers, other seeds give no overlap,
  `per-page` up to 200 is accepted and a sample can be paged. `cohort` keeps its seeded batches of
  ≤ 100, which work either way.

## Tests

```bash
python3 -m unittest discover tests      # CLI: offline, fixtures only
node --test web/test/*.test.js extension/test/*.test.js   # report page core and extension: offline
```

## How to cite

Please cite the preprint; GitHub's "Cite this repository" button gives the same reference ([`CITATION.cff`](CITATION.cff)).

```bibtex
@misc{arora2026creditprofile,
  title         = {credit-profile: {CRediT} contributor-role profiles of researchers from open metadata and from full texts},
  author        = {Arora, Aman},
  year          = {2026},
  eprint        = {2612.43606},
  archivePrefix = {arXiv},
  primaryClass  = {cs.DL},
  doi           = {10.48550/arXiv.2612.43606},
  url           = {https://arxiv.org/abs/2612.43606}
}
```

To name the exact software you used, add the archived release: [doi:10.5281/zenodo.25757871](https://doi.org/10.5281/zenodo.25757871) (version 0.1.2).
The preprint cites version 0.1.1, [doi:10.5281/zenodo.23762504](https://doi.org/10.5281/zenodo.23762504).

## Contributing and support

Bug reports, article pages that are read wrongly, and questions are welcome as
[issues](https://github.com/ami01/credit-profile/issues). See [`CONTRIBUTING.md`](CONTRIBUTING.md).

## Acknowledgements

This work was completed during the author's SMASH postdoctoral fellowship at the University of Nova Gorica, funded by the
European Union's Horizon Europe research and innovation programme under the Marie Skłodowska-Curie COFUND grant agreement
No 101081355. The software and its documentation were produced with the assistance of Claude (Anthropic) under the author's
direction; the preprint has the full statement.

## License

MIT, see [LICENSE](LICENSE).
