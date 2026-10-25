# Privacy policy: credit-profile browser extension

*Last updated: 25 October 2026*

The credit-profile extension shows the CRediT contributor roles of the article in the current tab. It has no account,
no analytics and no server of its own.

## What it reads

When you click its button, and only then, it reads the page in the current tab to find the article's authors, their
roles and its DOI. It does not read other tabs or pages you visit.

## What it sends, and to whom

If the page lists no roles, the extension looks the article up by its **DOI only**, using these public services:

- Crossref (`api.crossref.org`): the article's metadata and any roles its publisher deposited
- Europe PMC (`www.ebi.ac.uk`): the open-access full text
- NCBI PMC ID converter (`pmc.ncbi.nlm.nih.gov`): only if Europe PMC's search is down, to find the full text

These requests carry the DOI and nothing that identifies you. Like any web request, they reach those services from your
IP address, under their own privacy policies. The extension sends nothing else to anyone.

## What it stores

Papers you click **Collect** on (title, year, venue, DOI, authors and roles) are kept in the browser's extension storage
on your computer until you click **Clear** or remove the extension. They leave your computer only when you click
**Download**, as a file you save yourself.

## Contact

Questions: use the support details on the extension's page in the Firefox Add-ons or Chrome Web Store
listing.
