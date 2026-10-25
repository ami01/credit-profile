# Store listings

Everything the Chrome Web Store (also used by Edge Add-ons) and Firefox Add-ons (AMO) ask for. To publish:

1. `python3 extension/build.py` → upload `extension/dist/credit-profile-chrome.zip` or `credit-profile-firefox.zip`.
2. Copy the fields below. Images are in `images/` (`python3 extension/store/make_assets.py` re-renders them and the icons).
3. **Privacy policy URL:** both stores need a public URL for [`PRIVACY.md`](PRIVACY.md). While the repository is private,
   it has to be hosted somewhere public (a gist, or the repo's GitHub Pages once public).

Checked: Chrome loads the build with all icons; `npx web-ext lint` on the Firefox build gives 0 errors, 0 warnings;
`node extension/test/firefox-e2e.js /path/to/firefox` passes in Firefox 158 (page, Crossref and Europe PMC, and Collect).

## Both stores

**Name:** credit-profile: CRediT roles

**Summary** (Chrome ≤ 132 characters, AMO ≤ 250):
Who did what on this paper: each author's CRediT roles, from the article page, Crossref or Europe PMC.

**Description:**

> See who did what on a research paper. Click the button on an article page and credit-profile lists each author's
> CRediT contributor roles: Conceptualization, Methodology, Investigation, Writing – original draft, Supervision and
> the rest of the 14 roles.
>
> Where the roles come from, in this order:
> • the article page itself: roles listed per author (eLife, PLOS, IOP and others), or an Author contributions statement
> • roles the publisher deposited with Crossref
> • the open-access full text in Europe PMC
>
> "Where we looked" shows what each source said, and roles read from a free-text statement are marked as such.
>
> Collect papers as you read, then download them as a .jsonl file for the credit-profile report page, which charts a
> researcher's roles across their papers.
>
> Roles are self-reported by author teams, and many papers have none. Use them for context, not for ranking people.
>
> Privacy: the page is read only when you click the button. Only the paper's DOI is sent, and only to Crossref, Europe
> PMC and NCBI. No account, no analytics. Collected papers stay in your browser until you download them.
>
> Open source (MIT): https://github.com/ami01/credit-profile

**Images:** `images/screenshot-1.png`, `images/screenshot-2.png` (1280×800); Chrome's small promo tile
`images/promo-small.png` (440×280); store icon `../icons/icon-128.png`.

**Language:** English. **Support / homepage:** https://github.com/ami01/credit-profile

## Chrome Web Store: privacy tab

**Category:** Education (Tools also fits).

**Single purpose:** Shows the CRediT contributor roles of each author of the research article in the current tab, and
lets the user collect those papers into a file.

**Permission justifications:**

| Permission | Why |
|---|---|
| `activeTab` | Read the article in the current tab when the user clicks the button, and only that tab. |
| `scripting` | Run one function in that tab that returns its HTML, which the popup parses for authors, roles and the DOI. |
| `storage` | Keep the papers the user collects until they download or clear them. |
| `https://api.crossref.org/*` | Look up the article's DOI for publisher-deposited roles and metadata. |
| `https://www.ebi.ac.uk/*` | Find and read the article's open-access full text in Europe PMC, which may contain the roles. |
| `https://pmc.ncbi.nlm.nih.gov/*` | Map the DOI to a PubMed Central ID when Europe PMC's search is unavailable. |

**Remote code:** No. All JavaScript is in the package; the extension only fetches JSON and XML data.

**Data usage:** tick **Website content** (the DOI of the open article is sent to the lookup services above). Nothing
else is collected. Certify all three: not sold to third parties; not used or transferred for purposes unrelated to
the single purpose; not used to determine creditworthiness or for lending.

## Firefox Add-ons

**Categories:** Other (or Search Tools).

**Data collection:** declared in the Firefox manifest (`build.py`), shown by Firefox at install:
`websiteContent` and `browsingActivity`, required. The DOI comes from the page or its address and is sent to the
lookup services. This needs Firefox 140 or later (`strict_min_version`).

**Source code:** not needed. The package is the plain, unminified source, except `core/*.js`, which `build.py` copies
unchanged from `web/core/`.

**Notes for reviewers:** Open https://elifesciences.org/articles/106976 and click the button: each author's roles are
read from the page. "Where we looked" lists each source the extension tried. On a page that lists no roles, the extension
falls back to Crossref (https://api.crossref.org/works/10.3390/agriculture16171887 has roles deposited by MDPI), then
Europe PMC.
