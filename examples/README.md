# Tutorial: CRediT profiles from full texts

Most papers have no machine-readable CRediT roles. Crossref and Europe PMC hold them for only a few
percent of a typical author's work. Many papers do print an **Author contributions** statement, though.
This tutorial reads those statements from full texts you have, and builds profiles for four authors.

It takes about 15 minutes. You need `credit-profile` (see the main README), an internet
connection (OpenAlex, Crossref, Europe PMC), and `pdftotext` for step 1.

## The example data

`examples/fulltext/` holds 35 open-access articles on flood susceptibility mapping:

| Folder | What |
|---|---|
| `text/` | 33 articles as plain text, one file per article, named by DOI (`10.3390_w12061549.txt`) |
| `pdf/` | 2 articles as PDF, to convert in step 1 |
| `sources.csv` | each file's DOI, title, authors, journal, year and licence |

All 35 are published under **CC BY 4.0**, which allows sharing them with attribution. `sources.csv` is that
attribution. The texts come from the publishers' PDFs and XML, unchanged apart from the conversion to text.

## 1. Convert PDFs to text

`credit-profile` reads text (`.txt`), saved article pages (`.html`), JATS and Elsevier XML (`.xml`) and
PDF. PDFs go through `pdftotext`, from the poppler tools:

```bash
brew install poppler            # macOS
sudo apt install poppler-utils  # Debian, Ubuntu
# Windows: download poppler for Windows, or use WSL
```

Convert one file:

```bash
pdftotext -enc UTF-8 examples/fulltext/pdf/10.1007_s11069-025-07868-y.pdf \
                     examples/fulltext/text/10.1007_s11069-025-07868-y.txt
```

or a whole folder:

```bash
for f in examples/fulltext/pdf/*.pdf; do
  pdftotext -enc UTF-8 "$f" "examples/fulltext/text/$(basename "${f%.pdf}").txt"
done
```

Check that the statement made it through:

```bash
grep -i -A2 "author contributions" examples/fulltext/text/10.1007_s11069-025-07868-y.txt
# Author contributions Conceptualization: MS, WFMT; methodology, data curation, formal analysis, ...
```

Notes:

- **Optional step:** `fulltext` can also read `.pdf` files directly; it runs `pdftotext` itself. Converting first lets you
  check the text, and gives you a folder of small text files.
- **Two-column layouts** are fine: the reader drops running headers and page numbers, and ends the statement at
  the next section (Funding, Declarations, ORCID, ...).
- **Scanned PDFs** have no text layer. Run OCR first (for example `ocrmypdf in.pdf out.pdf`).
- **Name files by DOI** when you can (`/` becomes `_`). A file is matched to a paper by the DOI on its first page,
  by the DOI in its file name, or by the paper's title on its first page, never by the papers it cites.

## 2. Find the author

```bash
credit-profile search "Quoc Bao Pham"
# A5042425451    Quoc Bao Pham     works=258   orcid=0000-0002-0468-5962
# A5111081471    Quoc Bao Pham     works=12    orcid=0000-0002-0468-5962
```

OpenAlex sometimes splits one person into several records. Use the **ORCID** iD: `fetch --orcid` takes every
record that carries it. Or pass several ids: `--openalex A5042425451,A5111081471`.

## 3. Fetch the author's works

```bash
mkdir -p profiles
credit-profile fetch --orcid 0000-0002-0468-5962 --limit 400 -o profiles/quoc-bao-pham.jsonl
# Quoc Bao Pham  https://openalex.org/A5042425451  orcid=0000-0002-0468-5962  works=258
# Quoc Bao Pham  https://openalex.org/A5111081471  orcid=0000-0002-0468-5962  works=12
#   2 OpenAlex records for this person: works of all are fetched
# 270 works -> profiles/quoc-bao-pham.jsonl; roles found for 7
```

`--limit` keeps the newest works. Set it above the author's work count to get all of them.

## 4. See which works lack roles

```bash
credit-profile fulltext profiles/quoc-bao-pham.jsonl
# 263 of 270 works have no CRediT roles for Quoc Bao Pham.
#   2026  https://doi.org/10.5281/zenodo.22225371   Area of Applicability (AoA) for Flood Susceptibility Mapping: ...
#   ...
```

This is the list of papers worth finding a full text for.

## 5. Add roles from the full texts

```bash
credit-profile fulltext profiles/quoc-bao-pham.jsonl examples/fulltext/text
#   10.1002/sd.70772             <- 10.1002_sd.70772.txt: roles (statement)
#   10.1007/s11269-025-04430-0   <- 10.1007_s11269-025-04430-0.txt: roles (statement)
#   10.3390/rs12010106           <- 10.3390_rs12010106.txt: roles (statement)
#   10.3390/w13060758            <- 10.3390_w13060758.txt: roles (statement)
# 35 files read; roles added for 4 works -> profiles/quoc-bao-pham.jsonl; 259 works still without roles
```

Files that belong to none of this author's works are skipped. Each matched file is reported as one of:

| Message | Meaning |
|---|---|
| `roles (statement)` | the statement was read and roles assigned |
| `roles, author not matched` | roles found, but this author's name was not found among them |
| `roles for co-authors only (...)` | the author is named, but with no CRediT role ("RC: modelling and analysis") |
| `statement found, not readable as CRediT roles` | prose such as "A.B. designed the study"; nothing is guessed |
| `no roles or statement found` | the text has no contributions section |

The `.jsonl` file is updated in place. Use `-o` to write a new file instead.

## 6. The profile

```bash
credit-profile profile profiles/quoc-bao-pham.jsonl \
  --csv profiles/quoc-bao-pham.csv --svg profiles/quoc-bao-pham-roles.svg --index-svg profiles/quoc-bao-pham-index.svg
```

Read the coverage line first:

```
works: 270   with CRediT roles for this author: 11 (4%)  [statement 4] [europepmc 7]
```

Roles marked `*` were read from a statement, not from structured metadata.

## 7. More authors

The same folder serves every author; each one picks out their own papers:

```bash
for a in "costache 0000-0002-6876-8572" "binh-thai-pham 0000-0001-9707-840X" \
         "quoc-bao-pham 0000-0002-0468-5962" "mcgrath 0000-0002-6439-3339"; do
  set -- $a
  credit-profile fetch --orcid $2 --limit 400 -o profiles/$1.jsonl
  credit-profile fulltext profiles/$1.jsonl examples/fulltext/text
  credit-profile profile profiles/$1.jsonl --csv profiles/$1.csv \
      --svg profiles/$1-roles.svg --index-svg profiles/$1-index.svg > profiles/$1-profile.txt
done
```

The results (run on 25 October 2026):

| Author | Works | Roles from open sources | Added from the example texts | With roles |
|---|---|---|---|---|
| Romulus Dumitru Costache | 165 | 1 | 7 | 8 (5%) |
| Binh Thai Pham | 328 | 15 | 3 | 18 (5%) |
| Quoc Bao Pham | 270 | 7 | 4 | 11 (4%) |
| Heather McGrath | 57 | 0 | 3 | 3 (5%): too few for an index, roles only |

Even with full texts, these profiles cover about 5% of each author's work. The index needs at least
5 papers with roles. Read it with its confidence interval, and never as a ranking of people.

## 8. Offline: from your reference manager

Without OpenAlex, start from a reference-manager export. Zotero: select the author's papers → right-click →
**Export Items** → RIS or BibTeX (tick "Export Files" to include the attached PDFs).

```bash
credit-profile local --refs my-library.ris --author "Quoc Bao Pham" --folder examples/fulltext/text \
                     -o profiles/quoc-bao-pham-offline.jsonl
credit-profile profile profiles/quoc-bao-pham-offline.jsonl
```

- `--author`: the person, with name variants separated by `;` ("Quoc Bao Pham; Q. B. Pham"). Only their papers are
  kept, so a whole library or a search export works.
- Files the export links to are read first: they are that record's own. Then `--folder`, matched by DOI or title.
- Nothing is sent anywhere. OpenAlex fields such as subfield, open access and citations stay empty, so a field
  index is not possible offline.

`examples/images/` shows a profile built this way from a review project's library and its full texts,
with the names blurred (`docs/tutorial/offline_images.js` makes these images).

## 9. How profiles are saved

Everything lives in `profiles/` (or wherever `-o` points). These files are outputs and are not committed.

| File | Written by | What it is |
|---|---|---|
| `NAME.jsonl` | `fetch`, updated by `fulltext` | **The profile's data.** First line: the author (`_author`: name, ORCID, all OpenAlex ids). Then one line per work: DOI, year, venue, position, the author list with each author's roles, `source` (`crossref`, `europepmc`, `statement`), the statement text and, for full texts, the `file` it came from. Everything else is computed from this file. |
| `NAME-profile.txt` | `profile > ...` | the printed profile: coverage, role table, index with intervals |
| `NAME.csv` | `profile --csv` | one row per role: papers, share, fractional credit, authorship split, index and interval (and field index with `--cohort`) |
| `NAME-roles.svg` | `profile --svg` | bar chart of roles by authorship position |
| `NAME-index.svg` | `profile --index-svg` | dot-and-interval chart of the role index |

To update a profile, run `fetch` again for new works (answers already received are cached), then run
`fulltext` on the same folder again. `fetch` writes a new file, so re-add the full texts after it.

**In the report page:** open `web/dist/credit-profile.html` and drop in `NAME.jsonl`. You can add more files to
it: the `.jsonl` files from `fetch`, a reference-manager export, saved article pages, JATS or Elsevier XML.
**Save session** writes everything, including your corrections, to one `NAME.cp-session.json` file, which
reopens the same view later.

**Against the field:** `credit-profile cohort --subfield ID` samples papers from the author's field. Then
`profile ... --cohort cohort-ID.json` adds a field index (see the main README).
