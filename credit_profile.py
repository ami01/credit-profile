#!/usr/bin/env python3
"""CRediT contributor-role profile for one author. No API key required.

  credit-profile search "Jane Doe"                   -> candidate OpenAlex authors
  credit-profile fetch  --orcid 0000-0002-1825-0097  -> works.jsonl (roles per paper)
  credit-profile fetch  --openalex A5023888391 -o jane.jsonl
  credit-profile profile jane.jsonl                  -> role table + coverage
  credit-profile profile jane.jsonl --csv roles.csv --svg roles.svg
  credit-profile fulltext jane.jsonl                 -> works still without roles (to download)
  credit-profile fulltext jane.jsonl papers/         -> add roles from the .html/.xml/.txt/.pdf there
  credit-profile subfields "hydrology"               -> OpenAlex subfield ids
  credit-profile cohort --subfield 2312 --years 2018-2025   -> cohort-2312.json
  credit-profile profile jane.jsonl --cohort cohort-2312.json --index-svg idx.svg

Pipeline: OpenAlex (author -> works, positions, PMCIDs)
  -> Crossref /works/{doi} contributor roles (schema 5.5+, sparse)
  -> Europe PMC full-text JATS <role> tags (open-access PMC papers)
Only structured CRediT metadata is used. Papers without it count as "no data",
never as "no contribution" -- always read the coverage line.

Role index = observed / expected. Expected comes from either the author's own
co-authors (always) or a field cohort: a random sample of papers from an OpenAlex
subfield, built once with `cohort` and reused for every author in that field.

Env: CROSSREF_MAILTO / OPENALEX_MAILTO (polite pools), OPENALEX_API_KEY (optional),
CREDIT_CACHE (default ~/.cache/credit-profile; responses are cached per URL).
"""
__version__ = "0.1.0"

import argparse, csv, hashlib, html, json, math, os, re, shutil, subprocess, sys, time, unicodedata
import urllib.error, urllib.parse, urllib.request
import xml.etree.ElementTree as ET

def env(*names):
    """First set env var, with stray quotes removed (“smart quotes” pasted from documents
    otherwise end up in HTTP headers and crash urllib). Non-ASCII values are dropped."""
    for n in names:
        v = os.environ.get(n, "").strip().strip("\"'“”‘’ ")
        if v and not v.isascii():
            print(f"warning: ignoring {n}: contains non-ASCII characters", file=sys.stderr); v = ""
        if v: return v
    return ""

MAILTO = env("OPENALEX_MAILTO", "CROSSREF_MAILTO")
OA_KEY = env("OPENALEX_API_KEY")
UA = "credit-profile/0.1" + (f" mailto:{MAILTO}" if MAILTO else "")
CACHE = os.path.expanduser(os.environ.get("CREDIT_CACHE", "~/.cache/credit-profile"))
DELAY = 0.12  # be polite: ~8 req/s max

# NISO CRediT (ANSI/NISO Z39.104-2022): slug -> display label
ROLES = {
    "conceptualization": "Conceptualization",
    "data-curation": "Data curation",
    "formal-analysis": "Formal analysis",
    "funding-acquisition": "Funding acquisition",
    "investigation": "Investigation",
    "methodology": "Methodology",
    "project-administration": "Project administration",
    "resources": "Resources",
    "software": "Software",
    "supervision": "Supervision",
    "validation": "Validation",
    "visualization": "Visualization",
    "writing-original-draft": "Writing – original draft",
    "writing-review-editing": "Writing – review & editing",
}
ALIASES = {  # normalised label variants seen in publisher XML
    "visualisation": "visualization", "conceptualisation": "conceptualization",
    "writing original draft preparation": "writing-original-draft",
    "original draft": "writing-original-draft", "writing draft": "writing-original-draft",
    "original draft preparation": "writing-original-draft",
    "writing review": "writing-review-editing", "review and editing": "writing-review-editing",
    "writing reviewing and editing": "writing-review-editing",
}

# ---------------------------------------------------------------- http + cache

RETRY = (429, 500, 502, 503, 504)   # temporary: rate limit, server busy or down
TRIES = 3
GIVE_UP = 3      # an endpoint that failed this many requests in a row is skipped for the rest of the run
FAILED = {}      # endpoint -> requests failed in a row

def endpoint(url):
    """'https://www.ebi.ac.uk/europepmc/webservices/rest/PMC1/fullTextXML' -> 'www.ebi.ac.uk/.../rest/*/fullTextXML':
    ids are blanked, so search and full text (same host, one can be down alone) are counted apart"""
    u = urllib.parse.urlsplit(url)
    return u.netloc + re.sub(r"/[^/]*\d[^/]*", "/*", u.path)

def get(url, accept="application/json"):
    """GET with an on-disk cache. Returns text, or None for a 404. Temporary failures are
    retried (honouring Retry-After) and never cached, so a later run fills the gaps."""
    path = os.path.join(CACHE, hashlib.sha1(url.encode()).hexdigest())
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f: txt = f.read()
        return None if txt == "\0404" else txt
    ep = endpoint(url)
    if FAILED.get(ep, 0) >= GIVE_UP:
        raise urllib.error.URLError(f"skipped: {GIVE_UP} requests in a row failed earlier in this run")
    req = urllib.request.Request(url, headers={"Accept": accept, "User-Agent": UA})
    try:
        txt = _fetch(req)
    except urllib.error.HTTPError as e:   # only temporary failures count: a 400 is an answer
        if e.code in RETRY: FAILED[ep] = FAILED.get(ep, 0) + 1
        raise
    except (urllib.error.URLError, TimeoutError, ConnectionError):
        FAILED[ep] = FAILED.get(ep, 0) + 1; raise
    FAILED[ep] = 0
    time.sleep(DELAY)
    os.makedirs(CACHE, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f: f.write(txt)
    return None if txt == "\0404" else txt

def _fetch(req):
    """-> body, or "\0404"; retries temporary failures, then raises"""
    for attempt in range(TRIES):
        try:
            with urllib.request.urlopen(req, timeout=45) as r:
                txt = r.read().decode("utf-8", "replace")
            break
        except urllib.error.HTTPError as e:
            if e.code == 404: txt = "\0404"; break
            if e.code not in RETRY or attempt == TRIES - 1: raise
            wait = e.headers.get("Retry-After") if e.headers else None
            time.sleep(min(int(wait), 30) if wait and wait.isdigit() else 2 ** (attempt + 1))
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            if attempt == TRIES - 1: raise
            time.sleep(2 ** (attempt + 1))
    return txt

def openalex(path, **params):
    if MAILTO: params["mailto"] = MAILTO
    if OA_KEY: params["api_key"] = OA_KEY
    try:
        txt = get("https://api.openalex.org/" + path + "?" + urllib.parse.urlencode(params))
    except urllib.error.HTTPError as e:
        if e.code in (401, 403):
            sys.exit(f"OpenAlex refused the request (HTTP {e.code}). If your plan issues one, set OPENALEX_API_KEY.")
        raise
    return json.loads(txt) if txt else None

# ---------------------------------------------------------------- normalisation

def fold(s):
    """lowercase, strip accents and punctuation: 'Müller-Lüdenscheidt' -> 'muller ludenscheidt'"""
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode()
    return " ".join(re.sub(r"[^a-z0-9]+", " ", s.lower().replace("&", " and ")).split())

def bare_orcid(s):
    m = re.search(r"(\d{4}-\d{4}-\d{4}-\d{3}[\dX])", s or "", re.I)
    return m.group(1).upper() if m else None

PARTICLES = re.compile(r"^(van|von|der|den|de|del|della|da|di|du|le|la|al|el|bin|ibn)$", re.I)

def split_name(raw, initials_last=True):
    """'Doe, Jane A.' | 'Jane A. Doe' | 'Doe JA' | 'Deepika K S' -> {name, family, given} (port of CP.splitName).
    initials_last=False: a trailing capital is not an initial ("Sravani V" is Sravani V); article page
    metadata gives names in the order they are written, Vancouver "Doe JA" is for reference lists."""
    s = " ".join(re.sub(r"[{}]", "", raw or "").split())
    if not s: return {"name": "", "family": "", "given": ""}
    if "," in s:
        family, given = s.split(",", 1)
        family, given = family.strip(), given.strip()
        return {"name": f"{given} {family}".strip(), "family": family, "given": given}
    parts = s.split(" ")
    # a given name and then 2+ single capitals: those are the family name ("Deepika K S", as in South India)
    run = 0
    while run < len(parts) - 1 and re.fullmatch(r"[A-Z]", parts[-1 - run]): run += 1
    if run >= 2:
        return {"name": s, "family": " ".join(parts[-run:]), "given": " ".join(parts[:-run])}
    # Vancouver style "Doe JA": trailing token of 1-3 capitals is initials
    if initials_last and len(parts) > 1 and re.fullmatch(r"[A-Z]{1,3}", parts[-1]):
        given = ". ".join(parts.pop()) + "."
        return {"name": given + " " + " ".join(parts), "family": " ".join(parts), "given": given}
    i = len(parts) - 1
    while i > 1 and PARTICLES.match(parts[i - 1]): i -= 1
    return {"name": s, "family": " ".join(parts[i:]), "given": " ".join(parts[:i])}

def role_slug(text="", uri=""):
    """Map a role label or CRediT term URI to a ROLES slug, or None."""
    m = re.search(r"/(?:contributor-roles|credit)/([a-z-]+)/?$", uri or "")
    if m and m.group(1) in ROLES: return m.group(1)
    t = fold(text)
    if not t: return None
    if t.replace(" ", "-") in ROLES: return t.replace(" ", "-")
    if t in ALIASES: return ALIASES[t]
    t2 = t.replace(" and ", " ")
    if t2.replace(" ", "-") in ROLES: return t2.replace(" ", "-")
    for k, v in ALIASES.items():
        if t.startswith(k): return v
    return None

# ---------------------------------------------------------------- role sources
# Each returns {"contributors": [{name, family, orcid, roles:[slug], degree:{slug:..}}],
#               "statement": str|None} or None when the source has nothing.

def roles_from_crossref(msg):
    """Crossref REST /works message. Since schema 5.5 (in the REST API from May 2026) each author
    has "role": [{"vocabulary": "crossref" | "credit", "role": "<term>"}], CRediT terms being the
    NISO slugs ("data-curation"). Crossref's own roles (author, corresponding-author, editor, ...)
    are not CRediT and are skipped. Shapes without a vocabulary are matched by label."""
    out, any_roles = [], False
    for a in msg.get("author", []):
        roles, degree = [], {}
        for k, v in a.items():
            if "role" not in k.lower(): continue
            for r in (v if isinstance(v, list) else [v]):
                if isinstance(r, dict):
                    if (r.get("vocabulary") or r.get("vocab") or "credit").lower() != "credit": continue
                    s = role_slug(r.get("role") or r.get("type") or r.get("name") or "",
                                  r.get("uri") or r.get("vocabulary-term") or r.get("id") or "")
                    d = r.get("degree") or r.get("specific-use")
                else:
                    s, d = role_slug(str(r)), None
                if s and s not in roles:
                    roles.append(s)
                    if d: degree[s] = d
        any_roles |= bool(roles)
        out.append({"name": " ".join(x for x in (a.get("given"), a.get("family")) if x) or a.get("name", ""),
                    "family": a.get("family") or a.get("name", ""), "given": a.get("given") or "",
                    "orcid": bare_orcid(a.get("ORCID")), "roles": roles, "degree": degree})
    return {"contributors": out, "statement": None} if any_roles else None

def text(el):
    return " ".join("".join(el.itertext()).split()) if el is not None else ""

def roles_from_elsevier(xml):
    """Elsevier's full-text XML (its text-and-data-mining API): <ce:author> holds <ce:contributor-role
    role="http://credit.niso.org/contributor-roles/...">. Port of CP.parseElsevierXML.
    -> {doi, title, year, venue, contributors, statement, roles_from} or None"""
    tx = lambda s: " ".join(html.unescape(re.sub(r"<[^>]+>", " ", s or "")).split())
    tag = lambda t, s: (re.search(rf"<{t}\b[^>]*>(.*?)</{t}>", s, re.S) or [None, ""])[1]
    cs = []
    for group in re.findall(r"<ce:author-group\b.*?</ce:author-group>", xml, re.S):
        for attrs, body in re.findall(r"<ce:author(?=[\s>])([^>]*)>(.*?)</ce:author>", group, re.S):   # not <ce:author-group>
            giv, fam = tx(tag("ce:given-name", body)), tx(tag("ce:surname", body))
            roles = []
            for uri, label in re.findall(r'<ce:contributor-role\b[^>]*?role="([^"]*)"[^>]*>(.*?)</ce:contributor-role>', body, re.S):
                r = role_slug(tx(label), uri)
                if r and r not in roles: roles.append(r)
            m = re.search(r'\borcid="([^"]+)"', attrs)
            cs.append({"name": " ".join(x for x in (giv, fam) if x), "family": fam, "given": giv,
                       "orcid": bare_orcid(m.group(1)) if m else None, "roles": roles, "degree": {}})
    stmt = None                            # "CRediT authorship contribution statement", as text
    for title, body in re.findall(r"<ce:section-title\b[^>]*>(.*?)</ce:section-title>(.*?)</ce:section>", xml, re.S):
        if statement_head(tx(title)): stmt = tx(body)[:4000]; break
    if not cs and not stmt: return None
    roles_from = "structured" if any(c["roles"] for c in cs) else None
    if not roles_from and stmt and cs and parse_statement(cs, stmt)[0]: roles_from = "statement"
    y = re.search(r"\b(?:1[89]|20)\d\d\b", tag("prism:coverDate", xml))
    return {"doi": norm_doi(tag("prism:doi", xml)), "title": tx(tag("dc:title", xml)) or None, "year": int(y.group(0)) if y else None,
            "venue": tx(tag("prism:publicationName", xml)) or None, "contributors": cs, "statement": stmt, "roles_from": roles_from}

def roles_from_jats(xml):
    """JATS full text (Europe PMC / PLOS). Reads <contrib><role> with CRediT
    vocab-term-identifier/content-type URIs or canonical labels; keeps the
    free-text author-contribution statement for later (v2) parsing."""
    try:
        root = ET.fromstring(re.sub(r"<!DOCTYPE[^>]*>", "", xml, count=1))
    except ET.ParseError:
        return None
    for el in root.iter():  # drop namespaces: {ns}tag -> tag, {ns}attr -> attr
        if isinstance(el.tag, str) and "}" in el.tag: el.tag = el.tag.split("}", 1)[1]
        for k in [k for k in el.attrib if "}" in k]: el.attrib[k.split("}", 1)[1]] = el.attrib.pop(k)
    meta = root.find(".//article-meta")
    if meta is None: meta = root
    out, any_roles = [], False
    # a <contrib> without contrib-type takes its group's: PLOS lists the academic editor in
    # <contrib-group content-type="editor">, and that person is not an author
    groups = list(meta.iter("contrib-group")) or [meta]
    contribs = [(c, g.get("content-type", "author")) for g in groups for c in g.iter("contrib")]
    for c, gtype in contribs:
        if (c.get("contrib-type") or gtype).lower() not in ("author", "authors"): continue
        fam, giv = text(c.find(".//surname")), text(c.find(".//given-names"))
        name = " ".join(x for x in (giv, fam) if x) or text(c.find("collab"))
        orcid = None
        for cid in c.iter("contrib-id"):
            orcid = orcid or bare_orcid(text(cid))
        roles, degree = [], {}
        for r in c.iter("role"):
            uri = r.get("vocab-term-identifier") or r.get("content-type") or ""
            s = role_slug(r.get("vocab-term") or text(r), uri)
            # Europe PMC often packs all roles into one tag: "Conceptualization, Data curation, ..."
            found = [s] if s else [role_slug(part) for part in re.split(r"[,;]", text(r))]
            for s in filter(None, found):
                if s in roles: continue
                roles.append(s)
                if r.get("degree-contribution") or r.get("specific-use"):
                    degree[s] = r.get("degree-contribution") or r.get("specific-use")
        any_roles |= bool(roles)
        out.append({"name": name, "family": fam or name, "given": giv, "orcid": orcid, "roles": roles, "degree": degree})
    stmt = None
    for el in root.iter():   # MDPI in PMC uses <notes><title>Author Contributions</title>
        if (el.tag == "fn" and el.get("fn-type") == "con") or \
           (el.tag in ("sec", "notes") and ("contribution" in (el.get("sec-type") or el.get("notes-type") or "") or
                                            statement_head(text(el.find("title")).strip()))):   # not "... fractional contributions"
            # body only, not its heading (a bare <fn>text</fn> has no child elements)
            stmt = (" ".join(text(c) for c in el if c.tag != "title") or text(el))[:4000]; break
    if not any_roles and stmt and parse_statement(out, stmt)[0]:   # no <role> tags: read the statement
        return {"contributors": out, "statement": stmt, "roles_from": "statement"}
    if not any_roles and not stmt: return None
    return {"contributors": out if any_roles else [], "statement": stmt}

# ---------------------------------------------------------------- article web pages (saved .html)
# Port of CP.parseArticleHTML (web/core/importers.js); tests/fixtures/article_html.json holds the
# cases both must agree on. Roles listed per author (eLife "Contribution", PLOS "Roles", IOP "ROLES"),
# else an "Author contributions" statement (MDPI, Elsevier, Springer).

# the heading, then a colon or period, its own line, or the statement run on after it ("Author contributions
# Conceptualization: MS, ..." in Springer PDFs; the next word is capitalised, unlike "author contributions to ...")
STATEMENT_HEAD = re.compile(r"^(?:(?:authors?['’]?s?['’]? contributions?(?:\s+statement)?|credit authorship contribution statement)"
                            r"(?:\s*[:.]\s*|\s+|\s*$)|contributions(?:\s*:\s*|\.?\s*$))(.*)$", re.I)

def statement_head(line):
    """A statement heading at the start of line -> its match (group 1: the text after it), else None.
    Run on without a colon or period, the text must start with a capital: "author contributions are
    listed below" is body text."""
    m = STATEMENT_HEAD.match(line)
    if not m or not line[:1].isupper(): return None
    sep = line[:m.start(1)].rstrip()
    if m.group(1) and not sep.endswith((":", ".")) and not m.group(1)[:1].isupper(): return None
    return m
SECTION_END = re.compile(r"^(?:funding(?!\s+acquisition)|conflicts? of interest|competing interests?|declarations?\b|orcid\b|related research data\b|acknowledge?ments?|data (?:and code )?"
                         r"availability|institutional review board|informed consent|ethics|author orcids|additional information"
                         r"|supporting information|supplementary (?:material|information)|abbreviations|references|(?:financial )?disclosure)\b", re.I)
PAGE_NO = re.compile(r"^(?:page\s*)?\d+(?:\s*(?:/|of)\s*\d+)?$", re.I)
ROLE_LABEL = re.compile(r"^(?:roles?|contributions?)\s*:?\s*(.*)$", re.I)
BLOCK = re.compile(r"<(?:br|hr)\b[^>]*>|</?(?:p|div|li|ul|ol|h[1-6]|dt|dd|dl|section|article|header|footer|tr|td|th|table"
                   r"|blockquote|figure|figcaption|aside|nav)\b[^>]*>", re.I)

def norm_doi(s):
    m = re.search(r"\b(10\.\d{4,9}/[^\s\"<>{}]+)", urllib.parse.unquote(s or ""), re.I)
    return re.sub(r"[.,;:)\]]+$", "", m.group(1)).lower() if m else None

def html_lines(doc):
    """HTML -> visible text, one line per block element"""
    doc = re.sub(r"<(script|style|noscript|template)\b.*?</\1>", " ", doc, flags=re.S | re.I)
    doc = BLOCK.sub("\n", re.sub(r"<!--.*?-->", " ", doc, flags=re.S))
    doc = html.unescape(re.sub(r"<[^>]+>", " ", doc))
    return [l for l in (" ".join(x.split()) for x in doc.split("\n")) if l]

def role_line(line):
    """"Conceptualization, Data curation" -> slugs, only when every part is a CRediT role"""
    parts = [p for p in re.split(r"\s*[,;]\s*", line) if p]
    slugs = [role_slug(re.sub(r"[—–-]", " ", p)) for p in parts]
    return list(dict.fromkeys(slugs)) if parts and all(slugs) else None

def roles_from_lines(lines, authors):
    """A role line (after a "Roles"/"Contribution" label, or 2+ roles) belongs to the nearest
    author name above it, with no other role line in between. -> roles per author, or None
    The name may also be written family first, as the metadata had it: "Deepika K S" was split
    as "S. Deepika K" (the trailing capital read as an initial), "Doe Jane" is Jane Doe."""
    names = {}
    for i, a in enumerate(authors):
        for v in {fold(a["name"]), fold(f'{a.get("family") or ""} {a.get("given") or ""}')} - {""}:
            names.setdefault(v, set()).add(i)
    out, found, prev_end = [[] for _ in authors], False, -1
    for k, line in enumerate(lines):
        lab = ROLE_LABEL.match(line)
        labelled = bool(lab and lab.group(1)) or (k > 0 and re.fullmatch(r"(?:roles?|contributions?)\s*:?", lines[k - 1], re.I))
        slugs = role_line(lab.group(1) if lab and lab.group(1) else line)
        if not slugs or (not labelled and len(slugs) < 2): continue
        for j in range(k - 1, max(prev_end, k - 16), -1):
            hit = names.get(fold(re.sub(r"[\d*†‡§,]+$", "", lines[j])), ())
            if len(hit) == 1:
                i = next(iter(hit)); out[i] += [x for x in slugs if x not in out[i]]; found = True; break
        prev_end = k
    return out if found else None

def statement_from_lines(lines, paragraph=False):
    """Text after an "Author contributions" heading: the rest of that line, else the next block.
    With paragraph=True (plain text, PDF) the lines that follow are joined up to the next section
    heading; statements cross page breaks, so page furniture is dropped first: lines repeated 3+
    times (running heads and feet) and page numbers."""
    if paragraph:
        lines = [re.sub(r"[\x00-\x08\x0b-\x1f\ufeff\u200b-\u200d]", "", l).strip() for l in lines]
        seen = {}
        for l in lines: seen[l] = seen.get(l, 0) + 1
        lines = ["" if seen[l] >= 3 or PAGE_NO.match(l) else l for l in lines]
    for k, line in enumerate(lines):
        m = statement_head(line.strip())     # a heading; not "contributions" wrapped in body text
        if not m: continue
        if m.group(1) and not paragraph: return m.group(1)[:4000]
        out = [m.group(1)] if m.group(1) else []
        for nxt in lines[k + 1:]:
            nxt = nxt.strip()
            if not nxt:
                if out and not paragraph: break
                continue
            if paragraph and (SECTION_END.match(nxt) or sum(map(len, out)) > 4000): break
            if out and re.search(r"\w-$", out[-1]): out[-1] += nxt   # "Fisher-" + "Wellman"
            else: out.append(nxt)
            if not paragraph: break
        return " ".join(" ".join(out).split())[:4000] or None
    return None

def parse_article_html(doc):
    """-> {doi, title, year, venue, contributors:[{name, family, given, orcid, roles, degree}], statement,
    roles_from} with the statement already read when no roles are listed per author, or None"""
    metas = []
    for m in re.finditer(r"<meta\b([^>]*)>", doc, re.I):
        a = dict((k.lower(), html.unescape(v)) for k, _, v in re.findall(r"([\w:.-]+)\s*=\s*([\"'])(.*?)\2", m.group(1)))
        metas.append(((a.get("name") or a.get("property") or "").lower(), a.get("content") or ""))
    def meta(*ks):
        for k in ks:
            for mk, v in metas:
                if mk == k and v: return v
        return None
    ld = {}
    for m in re.finditer(r"<script[^>]*application/ld\+json[^>]*>(.*?)</script>", doc, re.S | re.I):
        try:
            d = json.loads(m.group(1)); d = d if isinstance(d, list) else [d]
            d = next((x for x in d if isinstance(x, dict) and (x.get("author") or x.get("headline"))), None)
            if d: ld = d; break
        except ValueError: pass
    authors = []
    for k, v in metas:
        if k == "citation_author": authors.append({"name": v, "orcid": None})
        elif k == "citation_author_orcid" and authors: authors[-1]["orcid"] = bare_orcid(v)
    if not authors:
        la = ld.get("author") or []
        authors = [{"name": a if isinstance(a, str) else a.get("name") or "",
                    "orcid": None if isinstance(a, str) else bare_orcid(a.get("identifier") or a.get("@id") or "")}
                   for a in (la if isinstance(la, list) else [la])]
        authors = [a for a in authors if a["name"]]
    if not authors:
        authors = [{"name": v, "orcid": None} for k, v in metas if k in ("dc.creator", "dc.contributor")]
    cs = []
    for a in authors:
        sp = split_name(a["name"], initials_last=False)
        cs.append({"name": sp["name"], "family": sp["family"], "given": sp["given"], "orcid": a["orcid"], "roles": [], "degree": {}})
    doi = norm_doi(meta("citation_doi", "prism.doi", "dc.identifier", "bepress_citation_doi"))
    title = meta("citation_title", "dc.title") or ld.get("headline") or meta("og:title")
    if not doi and not title: return None
    lines = html_lines(doc)
    roles = roles_from_lines(lines, cs) if cs else None
    for c, r in zip(cs, roles or []): c["roles"] = r
    stmt = statement_from_lines(lines)
    date = meta("citation_publication_date", "citation_date", "citation_online_date", "dc.date", "prism.publicationdate") \
        or ld.get("datePublished") or ""
    y = re.search(r"\b(?:1[89]|20)\d\d\b", str(date))
    roles_from = "structured" if roles else None
    if not roles and stmt and cs and parse_statement(cs, stmt)[0]: roles_from = "statement"
    return {"doi": doi, "title": title, "year": int(y.group(0)) if y else None,
            "venue": meta("citation_journal_title", "prism.publicationname"),
            "contributors": cs, "statement": stmt, "roles_from": roles_from}

# ---------------------------------------------------------------- free-text CRediT statements
# Port of CP.parseStatement (web/core/importers.js); tests/fixtures/statements.json holds the cases
# both implementations must agree on. Two common shapes:
#   role first (MDPI, Frontiers): "Conceptualization, R.C., A.A. (Alireza Arabameri) and Q.B.P.; data curation, R.C."
#   name first (Elsevier):       "Romulus Costache: Conceptualization, Methodology. Alireza Arabameri: Data curation."
# Only CRediT role names are read; prose such as "R.C. designed the study" yields nothing.

def _letters(s):
    return "".join(p[0] for p in fold(s).split())

def _name_parts(c):
    """-> (given, family); OpenAlex author lists carry only a display name"""
    sp = split_name(c.get("name"))
    return c.get("given") or sp["given"], c.get("family") or sp["family"]

def who_is(contribs, tok):
    """'R.C.' | 'A.A. (Aman Arora)' | 'Romulus Costache' -> index into contribs, or None when not unique"""
    full = re.search(r"\(([^)]+)\)", tok)
    bare = re.sub(r"\(.*\)", "", tok).strip()
    # initials ("R.C.", "QBP", "Ch.L."): need a dot, or no lower case -- "Bo Li" is a name
    if full or not re.fullmatch(r"(?:[A-Z][a-z]?\.?[\s-]*){1,5}", bare) or ("." not in bare and bare != bare.upper()):
        name = full.group(1) if full else bare
        i = match_author({"names": [name]}, contribs)[0]
        w = name.split()
        if i is None and len(w) >= 2:     # family name first: "Wei Yuehan", "Lee Jeong-A"
            i = match_author({"names": [" ".join(w[1:] + w[:1])]}, contribs)[0]
        return i
    ini = re.sub(r"[^A-Za-z]", "", bare).lower()
    parts = [(_letters(g + " " + f), _letters(f)[:1]) for g, f in map(_name_parts, contribs)]
    # exact initials first ("Q.B.P." = Quoc Bao Pham); then first + family initial ("R.C." = Romulus Dumitru Costache)
    for ok in (lambda a, f: a == ini, lambda a, f: len(ini) >= 2 and a[:1] == ini[0] and f == ini[-1]):
        hits = [i for i, (a, f) in enumerate(parts) if ok(a, f)]
        if len(hits) == 1: return hits[0]
        if len(hits) > 1: return None
    return None

def _role_list(s):
    return [x for x in (role_slug(re.sub(r"[—–-]", " ", p)) for p in re.split(r"[,;]|\band\b|&(?!\s*editing)", s, flags=re.I)) if x]

def _people(s):
    return [x.strip() for x in re.split(r",\s*(?:and\s+)?|\s+and\s+|\s*&\s*", s) if x.strip()]   # "S., and V.L."

# a role label followed by ":" starts a clause even without ";" or ". " before it, as when a PDF's line
# breaks become spaces (AGU: "Conceptualization: Zahra Kalantari Formal analysis: Mahdi Panahi")
ROLE_COLON = re.compile(r"(?<=\S)\s+(?=(?:conceptuali[sz]ation|data curation|formal analysis|funding acquisition|investigation|"
                        r"methodology|project administration|resources|software|supervision|validation|visuali[sz]ation|"
                        r"writing\s*[–—-]\s*(?:original draft(?: preparation)?|review (?:&|and) editing))\s*:)", re.I)
ALL_AUTHORS = re.compile(r"all(?: the)?(?: co-?)?(?: authors)?", re.I)

def _names_at_end(contribs, seg):
    """The names that end seg: the shortest tail after ". " or "; " whose names are all authors ("…draft.
    B.S.N.R.", "PGN, RSM"); else the shortest such tail where some are ("S.S., S., and V.L.": "S." is
    not unique); else up to four words with no punctuation before them ("…Visualization Leila Ghasemi").
    -> (start of the tail, [indices], [unresolved names]) or None"""
    cuts = sorted((m.end() for m in re.finditer(r"[.;]\s+", seg)), reverse=True) + [0]
    partial = None
    def resolve(toks):                     # "All authors" is everyone
        out = []
        for t in toks:
            out += list(range(len(contribs))) if ALL_AUTHORS.fullmatch(t.strip(" .")) else [who_is(contribs, t)]
        return out
    for k, c in enumerate(cuts):
        toks = _people(seg[c:])
        ids = resolve(toks)
        if toks and None not in ids:
            # grow while the longer tail names the same people: "MacVicar" -> "Bruce J. MacVicar"
            for c2 in cuts[k + 1:]:
                if resolve(_people(seg[c2:])) != ids: break
                c = c2
            return c, ids, []
        if partial is None and any(i is not None for i in ids) and not any(role_slug(re.sub(r"[—–-]", " ", t)) for t in toks):
            partial = (c, [i for i in ids if i is not None], [t for t in toks if None in resolve([t])])
    if partial: return partial
    words = [m for m in re.finditer(r"\S+", seg)]
    for n in range(1, min(4, len(words) - 1) + 1):
        tail = seg[words[-n].start():]
        if not role_slug(re.sub(r"[—–-]", " ", tail)) and (i := who_is(contribs, tail)) is not None:
            # grow while the longer tail is the same person and no role ends in it: "Ngoc" -> "Thi Do Anh Ngoc"
            while n + 1 < len(words) and not re.search(r"[.;,:]$", words[-n - 1].group()) \
                    and who_is(contribs, seg[words[-n - 1].start():]) == i:
                n += 1
            return words[-n].start(), [i], []
    return None

def _role_first(contribs, t, found, unresolved):
    """"Conceptualization, R.C., A.A. and Q.B.P.; data curation, R.C." -- the label ends at the first ", "
    ": " or ". "; clauses end at ";", or at ". " before "Label:" (PLOS)."""
    for clause in re.split(r";|\.\s+(?=[A-Z][A-Za-z –—&-]{2,45}:)", t):
        m = re.match(r"^\s*([A-Za-z][^,:.]*?)\s*[,:.]\s+(.+)$", clause, re.S)
        slug = m and role_slug(re.sub(r"[—–-]", " ", m.group(1)))
        if not slug: continue
        for tok in _people(m.group(2)):
            if ALL_AUTHORS.fullmatch(tok.strip(" .")):
                for f in found: f.append(slug) if slug not in f else None
                continue
            i = who_is(contribs, tok)
            if i is None: unresolved.append(tok)
            elif slug not in found[i]: found[i].append(slug)

def _name_first(contribs, t, found, unresolved):
    """"Name: role, role. Name2, Name3: role." -- the roles after each colon end where the next names begin."""
    parts = re.split(r":\s*", t)
    hit = _names_at_end(contribs, parts[0])    # skips a preamble: "All authors contributed … Ying Nie: …"
    ids = hit[1] if hit else []
    if hit: unresolved += hit[2]
    elif len(parts) > 1 and parts[0].strip(): unresolved.append(parts[0].strip())
    for k in range(1, len(parts)):
        last = k == len(parts) - 1
        nxt = None if last else _names_at_end(contribs, parts[k])
        if last: roles = parts[k]
        elif nxt: roles = parts[k][:nxt[0]]     # may be empty: "Wei Chen: . Jagabandhu Roy: …"
        else:                              # the next name is no author ("reza fahtiganji"): roles end at the last ". "
            cut = list(re.finditer(r"[.;]\s+", parts[k]))
            roles = parts[k][:cut[-1].start()] if cut else ""
            if cut: unresolved.append(parts[k][cut[-1].end():].strip())
        for i in ids:
            for slug in _role_list(roles):
                if slug not in found[i]: found[i].append(slug)
        ids = nxt[1] if nxt else []
        if nxt: unresolved += nxt[2]

def _names_then_roles(contribs, t, found, unresolved):
    """eLife: "Name, Name, Role, Role; Name, Role"; ACS: "Name role, role; Name role" (no comma after the name)"""
    # not at the dot of initials: "H.G.A Data curation, Investigation. S.M.R. Data curation"
    for clause in re.split(r";|(?<!\b[A-Z])(?<!\b[A-Z][a-z])\.\s+(?=[A-Z])", t):
        items = [x.strip(" .") for x in clause.split(",") if x.strip(" .")]
        slugs = [role_slug(re.sub(r"[—–-]", " ", x)) for x in items]
        # MDPI without a colon: "M.M. Conceptualization, methodology, data analysis" / "D.A., M.A.H. and A.M.E.
        # Supervision": the names end in the item where the first role starts; non-CRediT phrases after it are skipped
        h = next((j for j, x in enumerate(items) if not slugs[j] and _names_then_role(contribs, x)), None)
        if h is not None and all(who_is(contribs, x) is not None for x in items[:h]):
            lead = _names_then_role(contribs, items[h])
            for i in [who_is(contribs, x) for x in items[:h]] + lead[0]:
                found[i] += [x for x in [lead[1]] + [y for y in slugs[h + 1:] if y] if x not in found[i]]
            continue
        k = next((j for j in range(len(items)) if all(slugs[j:])), None)
        if k is None and len(items) == 1 and not slugs[0]: k = 1   # "Jay Falletta formal analysis": one role
        if not k: continue                 # needs a name before the roles
        for n, tok in enumerate(items[:k]):
            i, extra = who_is(contribs, tok), []
            if i is None and n == k - 1:   # "Jeremy Kohlitz conceptualization": the first role follows the name
                w = tok.split()
                for j in range(1, len(w)):
                    slug = role_slug(re.sub(r"[—–-]", " ", " ".join(w[j:])))
                    if slug and (i := who_is(contribs, " ".join(w[:j]))) is not None:
                        extra = [slug]; break
            if i is None:
                if slugs[k:]: unresolved.append(tok)   # a clause with no role names no one
            else: found[i] += [x for x in extra + slugs[k:] if x not in found[i]]

def _names_then_role(contribs, tok):
    """"M.A.H. and A.M.E. Supervision" -> ([indices], slug): initials, then the first role; else None"""
    w = tok.split()
    for j in range(1, len(w)):
        slug = role_slug(re.sub(r"[—–-]", " ", " ".join(w[j:])))
        if not slug: continue
        names = _people(" ".join(w[:j]))
        if not all(re.fullmatch(r"(?:[A-Z][a-z]?\.[\s-]*){1,5}", x) for x in names): return None   # initials only
        ids = [who_is(contribs, x) for x in names]
        return (ids, slug) if ids and None not in ids else None
    return None

def parse_statement(contribs, statement):
    """Assign roles from a statement onto contribs (in place, only to those without roles).
    Each shape is tried; the one that gives roles to the most authors is kept. -> (assigned, unresolved tokens)"""
    t = re.sub(r"^\s*(?:credit(?: authorship contribution statement)?|author(?:s'?|'s)? contributions?(?: statement)?)\s*:?\s*",
               "", statement or "", flags=re.I)
    t = re.sub(r"©[\s\S]*$", "", t)                                       # a page's footer run into the text
    t = re.sub(r"All authors (?:have )?read[^.]*(?:\.|$)", " ", t, flags=re.I)  # only that sentence: roles may follow
    t = re.sub(r"\s*\((?:lead|equal|supporting)\)", "", t, flags=re.I)
    t = re.sub(r"\breview,\s*(and|&)\s*editing\b", r"review \1 editing", t, flags=re.I)   # "Supervision, review, and editing"
    t = ROLE_COLON.sub("; ", " ".join(t.split()))
    # also as "X: conceptualization, methodology" for "X contributed toward conceptualization, methodology"
    # (only CRediT role names count, so "contributed to the study design" still gives nothing)
    verbs = re.sub(r"\s+(?:contributed (?:to(?:wards?)?|in)|(?:was|were) (?:involved in|responsible for))\s+", ": ", t, flags=re.I)
    best = None                            # on a tie the earlier wins, with its unresolved names
    for text_ in ([t, verbs] if verbs != t else [t]):
        for shape in (_role_first, _name_first, _names_then_roles):
            found, unresolved = [[] for _ in contribs], []
            shape(contribs, text_, found, unresolved)
            if best is None or sum(map(bool, found)) > sum(map(bool, best[0])): best = (found, unresolved)
    found, unresolved = best
    assigned = 0
    for c, f in zip(contribs, found):
        if f and not c.get("roles"):
            c["roles"] = f; assigned += 1
    return assigned, unresolved

def apply_statement(r):
    """A .jsonl row with a statement and an author list but no roles (older files, or a statement
    found without role tags): read the roles now. -> True when roles were assigned"""
    cs = r.get("contributors") or []
    if r.get("roles") or r.get("source") or not r.get("statement") or not cs: return False
    if not parse_statement(cs, r["statement"])[0]: return False
    r.update(source="statement", roles_from="statement",
             role_counts={s: sum(s in c["roles"] for c in cs) for s in ROLES})
    i = r.get("target_index")
    if i is not None and i < len(cs): r["roles"] = cs[i]["roles"]
    return True

# ---------------------------------------------------------------- contract files
# Version of each file this tool writes (web/core/util.js CP.FORMATS must agree). A file with
# no "format" is format 0, written before versions existed, and is read as before; a file from
# a newer version is refused rather than misread.
FORMATS = {"jsonl": 1, "cohort": 1}

def check_format(path, kind, v):
    if not isinstance(v, int) or v < 0:
        sys.exit(f"{path}: not a credit-profile {kind} file (format {v!r})")
    if v > FORMATS[kind]:
        sys.exit(f"{path}: {kind} format {v} is newer than this credit-profile reads "
                 f"(up to {FORMATS[kind]}). Update credit-profile.")

# ---------------------------------------------------------------- matching

def match_author(target, contributors):
    """Port of CP.matchAuthor (web/core/match.js); tests/fixtures/matching.json holds the cases both
    must agree on. ORCID first; else a name match that is unique on the paper. Two "J. Doe"s give
    no match unless exactly one is the full name. -> (index, orcid | name | None, name hits)"""
    orcid = bare_orcid(target.get("orcid"))
    if orcid:
        for i, c in enumerate(contributors):
            if bare_orcid(c.get("orcid")) == orcid: return i, "orcid", 1
    names = []
    for n in target.get("names") or [target.get("name")]:
        if not n: continue
        t = split_name(n)
        names.append((fold(t["name"]), fold(t["family"]), fold(t["given"])[:1]))
    hits, exact = [], []
    for i, c in enumerate(contributors):
        sp = split_name(c.get("name"))
        fam, full = fold(c.get("family") or sp["family"]), fold(c.get("name"))
        ini = fold(c.get("given") or sp["given"])[:1]
        if not fam: continue
        # an author with a different ORCID is someone else, whatever the name says
        if orcid and c.get("orcid") and bare_orcid(c["orcid"]) != orcid: continue
        if any(tf == full for tf, _, _ in names): exact.append(i)
        if any(tf == full or (tfam == fam and (not ti or not ini or ti == ini)) for tf, tfam, ti in names):
            hits.append(i)
    if len(hits) == 1: return hits[0], "name", 1
    if len(exact) == 1: return exact[0], "name", len(hits)
    return None, None, len(hits)

def match(target, contributors, position_index, n_authors):
    """Find the target author among a source's contributors.
    -> (index, method) ; method in orcid | name | position | None"""
    i, how, n_hits = match_author(target, contributors)
    if i is not None: return i, how
    if position_index is not None and len(contributors) == n_authors and not n_hits:
        return position_index, "position"   # CLI only: same author count and no name fits, trust the order
    return None, None

# ---------------------------------------------------------------- commands

def resolve_author(args):
    """-> the author's OpenAlex records, largest first. OpenAlex sometimes splits one person into
    several records; an ORCID iD names one person, so --orcid takes every record carrying it, and
    --openalex takes several ids separated by commas."""
    if args.openalex:
        recs = [openalex("authors/" + x.strip().rsplit("/", 1)[-1]) for x in args.openalex.split(",") if x.strip()]
    else:
        o = bare_orcid(args.orcid)
        if not o: sys.exit(f"not an ORCID iD: {args.orcid}")
        recs = ((openalex("authors", filter=f"orcid:{o}", **{"per-page": 25}) or {}).get("results")
                or [openalex("authors/orcid:" + o)])
    recs = sorted([a for a in recs if a], key=lambda a: -(a.get("works_count") or 0))
    if not recs: sys.exit("author not found in OpenAlex")
    return recs

WORK_FIELDS = "id,doi,title,publication_year,type,authorships,ids,primary_topic,primary_location,cited_by_count,open_access"

def doi_of(w):
    return (w.get("doi") or "").replace("https://doi.org/", "") or None

def pmcid_of(w):
    p = ((w.get("ids") or {}).get("pmcid") or "").rstrip("/").rsplit("/", 1)[-1]
    return (p if p.upper().startswith("PMC") else "PMC" + p) if p else None

def subfield_of(w):
    sf = (w.get("primary_topic") or {}).get("subfield") or {}
    return {"id": str(sf["id"]).rsplit("/", 1)[-1], "name": sf.get("display_name")} if sf.get("id") else None

def ncbi_pmcid(doi):
    """DOI -> PMCID via NCBI's ID converter (any PMC article; the full-text request then shows
    whether Europe PMC has it open access)"""
    q = {"ids": doi, "format": "json", "tool": "credit-profile"}
    if MAILTO: q["email"] = MAILTO
    txt = get("https://pmc.ncbi.nlm.nih.gov/tools/idconv/api/v1/articles/?" + urllib.parse.urlencode(q))
    return next((r["pmcid"] for r in (json.loads(txt).get("records", []) if txt else []) if r.get("pmcid")), None)

def epmc_pmcid(doi):
    """DOI -> open-access PMCID via Europe PMC search. OpenAlex often lacks the PMCID
    (e.g. many PLOS papers carry only a PMID there), which used to skip the JATS source.
    When the search service is down (all of 24 October 2026), NCBI's ID converter stands in."""
    q = urllib.parse.urlencode({"query": f'DOI:"{doi}"', "format": "json", "resultType": "lite"})
    try:
        txt = get("https://www.ebi.ac.uk/europepmc/webservices/rest/search?" + q)
    except (OSError, ValueError):
        return ncbi_pmcid(doi)
    for r in (json.loads(txt).get("resultList", {}).get("result", []) if txt else []):
        if r.get("pmcid") and r.get("isOpenAccess") == "Y": return r["pmcid"]
    return None

def _err(e):
    if isinstance(e, urllib.error.HTTPError): return f"HTTP {e.code}"
    return str(e.reason) if isinstance(e, urllib.error.URLError) else type(e).__name__

def role_sources(doi, pmcid, errors=None):
    """-> [(source, roles)] from Crossref, then Europe PMC JATS if Crossref had none.
    A source that fails (after retries) is skipped and noted in errors as "source: reason",
    so one service being down does not lose what the others found."""
    found, errors = [], errors if errors is not None else []
    if doi:
        u = "https://api.crossref.org/works/" + urllib.parse.quote(doi)
        if MAILTO: u += "?mailto=" + urllib.parse.quote(MAILTO)
        try:
            txt = get(u)
            r = roles_from_crossref(json.loads(txt)["message"]) if txt else None
            if r: found.append(("crossref", r))
        except (OSError, ValueError) as e:   # URLError/HTTPError are OSErrors; bad JSON is a ValueError
            errors.append("crossref: " + _err(e))
    if not found and (pmcid or doi):
        try:
            pmcid = pmcid or epmc_pmcid(doi)
            xml = pmcid and get(f"https://www.ebi.ac.uk/europepmc/webservices/rest/{pmcid}/fullTextXML",
                                "application/xml")
            r = roles_from_jats(xml) if xml else None
            if r: found.append(("europepmc", r))
        except (OSError, ValueError, ET.ParseError) as e:
            errors.append("europepmc: " + _err(e))
    return found

def author_works(aids, limit):
    """Works of one or more OpenAlex author records, newest first. Cursor paging needs an OpenAlex API
    key (since 2026); without one, use page= paging (OpenAlex allows it for the first 10,000 results)."""
    aids = [aids] if isinstance(aids, str) else aids
    aid, cursor, num, n = "|".join(x.rsplit("/", 1)[-1] for x in aids), "*", 1, 0
    while cursor or num:
        paging = {"cursor": cursor} if OA_KEY else {"page": num}
        page = openalex("works", filter=f"author.id:{aid}", select=WORK_FIELDS,
                        **paging, **{"per-page": 100, "sort": "publication_year:desc"})
        if not page: return
        for w in page["results"]:
            yield w; n += 1
            if limit and n >= limit: return
        cursor = page["meta"].get("next_cursor") if OA_KEY and page["results"] else None
        num = num + 1 if not OA_KEY and len(page["results"]) == 100 else 0

def cmd_search(args):
    res = openalex("authors", search=" ".join(args.name), **{"per-page": 10})
    for a in (res or {}).get("results", []):
        inst = (a.get("last_known_institutions") or [{}])[0].get("display_name", "-")
        print(f"{a['id'].rsplit('/', 1)[-1]:<14} {a['display_name'][:34]:<34} "
              f"works={a.get('works_count', 0):<5} orcid={bare_orcid(a.get('orcid')) or '-'}\n"
              f"{'':15}{inst[:70]}")

def work_record(w, target):
    aids = set(target.get("ids") or [target["id"]])
    auths = w.get("authorships") or []
    pos_i, pos, raw = None, None, []
    for i, au in enumerate(auths):
        if (au.get("author") or {}).get("id") in aids:
            pos_i, pos = i, au.get("author_position")
            raw.append(au.get("raw_author_name") or "")
    tgt = dict(target, names=target["names"] + raw)
    src = ((w.get("primary_location") or {}).get("source") or {})
    # OpenAlex authorship list, kept even without role data: co-authors, team size and statement
    # parsing need it. A role source, when found, replaces it (its order and names are the paper's own).
    oa_authors = [{"name": (au.get("author") or {}).get("display_name") or au.get("raw_author_name") or "",
                   "family": None, "orcid": bare_orcid((au.get("author") or {}).get("orcid")),
                   "roles": [], "degree": {}, "corresponding": bool(au.get("is_corresponding"))} for au in auths]
    # OpenAlex marks everyone False when it does not know: only a True somewhere makes False mean "not corresponding"
    known = any(au.get("is_corresponding") for au in auths)
    rec = {"openalex": w["id"], "doi": doi_of(w), "subfield": subfield_of(w),
           "title": w.get("title"), "year": w.get("publication_year"), "type": w.get("type"),
           "venue": src.get("display_name"), "cited": w.get("cited_by_count"),
           "oa": (w.get("open_access") or {}).get("oa_status"),
           "n_authors": len(auths), "position": pos,
           "corresponding": bool(auths[pos_i].get("is_corresponding")) if known and pos_i is not None else None,
           "source": None, "match": None, "roles_from": None, "errors": [],
           "roles": [], "degree": {}, "role_counts": {}, "statement": None, "contributors": oa_authors,
           "target_index": pos_i}
    for src, r in role_sources(rec["doi"], pmcid_of(w), rec["errors"]):
        rec["statement"] = rec["statement"] or r["statement"]
        if not r["contributors"]: continue
        i, how = match(tgt, r["contributors"], pos_i, len(auths))
        rec.update(source=src, match=how, contributors=r["contributors"], target_index=i,
                   roles_from=r.get("roles_from", "structured"))
        rec["role_counts"] = {s: sum(s in c["roles"] for c in r["contributors"]) for s in ROLES}
        if i is not None:
            rec["roles"], rec["degree"] = r["contributors"][i]["roles"], r["contributors"][i]["degree"]
        break
    return rec

def cmd_fetch(args):
    recs = resolve_author(args); a = recs[0]
    names = [a["display_name"]] + [n for r in recs for n in [r["display_name"]] + (r.get("display_name_alternatives") or [])]
    target = {"id": a["id"], "ids": [r["id"] for r in recs], "orcid": bare_orcid(a.get("orcid")), "name": a["display_name"],
              "names": list(dict.fromkeys(names))}
    out = args.output or f"{a['id'].rsplit('/', 1)[-1]}.jsonl"
    for r in recs:
        print(f"{r['display_name']}  {r['id']}  orcid={bare_orcid(r.get('orcid')) or '-'}  works={r.get('works_count')}", file=sys.stderr)
    if len(recs) > 1: print(f"  {len(recs)} OpenAlex records for this person: works of all are fetched", file=sys.stderr)
    n = got = failed = 0
    with open(out, "w", encoding="utf-8") as f:
        f.write(json.dumps({"_author": target, "format": FORMATS["jsonl"]}, ensure_ascii=False) + "\n")
        for w in author_works(target["ids"], args.limit):
            try:
                rec = work_record(w, target)
            except Exception as e:
                print(f"  ! {w.get('doi') or w['id']}: {e}", file=sys.stderr); continue
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")
            n += 1; got += bool(rec["roles"]); failed += bool(rec["errors"]) and not rec["roles"]
            tag = (f"{rec['source']}/{rec['match']}" + (" (statement)" if rec["roles_from"] == "statement" else "")
                   if rec["roles"] else
                   "roles, author unmatched" if rec["source"] else
                   "statement only" if rec["statement"] else
                   "! " + ", ".join(rec["errors"]) if rec["errors"] else "-")
            print(f"  {rec['year'] or '????'} {(rec['doi'] or rec['openalex'])[:40]:<40} {tag}",
                  file=sys.stderr)
    print(f"\n{n} works -> {out}; roles found for {got}", file=sys.stderr)
    if failed:
        print(f"  ! {failed} without roles because a source was unavailable (marked !). Run the same "
              f"fetch again later: answers already received are cached, only the gaps are re-requested.",
              file=sys.stderr)

# ---------------------------------------------------------------- full text you supply
# For papers no open source covers: JATS .xml, a saved article page (.html), plain text, or a PDF
# (through pdftotext). Each file is matched to a paper by its DOI: in its metadata, in its file name
# (10.3390_w12061549.pdf), or the first of the author's DOIs in its text.

FULLTEXT_EXT = (".xml", ".nxml", ".html", ".htm", ".txt", ".pdf")

def pdf_text(path):
    exe = shutil.which("pdftotext")
    if not exe:
        raise RuntimeError("needs pdftotext (macOS: brew install poppler; Debian/Ubuntu: apt install poppler-utils), "
                           "or save the article's web page as .html instead")
    return subprocess.run([exe, "-enc", "UTF-8", path, "-"], capture_output=True, check=True, timeout=120).stdout.decode("utf-8", "replace")

def read_fulltext(path):
    """-> {doi, text, contributors (with roles) or [], statement, roles_from}"""
    ext = os.path.splitext(path)[1].lower()
    if ext == ".pdf":
        with open(path, "rb") as f: magic = f.read(1024)
        if b"%PDF" not in magic: ext = ".html"   # a web page (a publisher's bot check) saved as .pdf
    if ext == ".pdf": txt = pdf_text(path)
    else:
        with open(path, encoding="utf-8", errors="replace") as f: txt = f.read()
    # by content, not only the extension: a saved web page may end in .xml
    start = txt.lstrip()[:3000]
    if "<full-text-retrieval-response" in start:
        r = roles_from_elsevier(txt) or {"doi": None, "contributors": [], "statement": None, "roles_from": None}
        has = any(c["roles"] for c in r["contributors"])
        return {"doi": r["doi"], "text": txt, "contributors": r["contributors"] if has else [],
                "statement": r["statement"], "roles_from": r["roles_from"]}
    if ext in (".xml", ".nxml") and re.match(r"(?is)(?:<\?xml[^>]*>\s*)?(?:<!doctype html|<html)", start): ext = ".html"
    if ext in (".xml", ".nxml"):
        m = re.search(r'<article-id[^>]*pub-id-type="doi"[^>]*>([^<]+)<', txt)
        r = roles_from_jats(txt) or {"contributors": [], "statement": None}
        return {"doi": norm_doi(m.group(1)) if m else None, "text": txt, "contributors": r["contributors"],
                "statement": r["statement"], "roles_from": r.get("roles_from", "structured")}
    if ext in (".html", ".htm"):
        r = parse_article_html(txt) or {"doi": None, "contributors": [], "statement": None, "roles_from": None}
        has = any(c["roles"] for c in r["contributors"])
        return {"doi": r["doi"], "text": txt, "contributors": r["contributors"] if has else [],
                "statement": r["statement"], "roles_from": r["roles_from"]}
    head = first_page(txt)
    m = re.search(r"(?i)(?:doi(?:\.org)?\s*[:/]\s*|https?://(?:dx\.)?doi\.org/)(10\.\d{4,9}/\S+)", head) or DOI_IN_TEXT.search(head)
    return {"doi": norm_doi(m.group(1)) if m else None, "text": txt, "head": head, "contributors": [], "roles_from": None,
            "statement": statement_from_lines(txt.splitlines(), paragraph=True)}

DOI_IN_TEXT = re.compile(r"\b(10\.\d{4,9}/[^\s\"<>]+)")

def first_page(txt):
    """The first page of pdftotext output (pages end in a form feed), before any reference list:
    the paper's own DOI and title are there, and other papers' DOIs are not."""
    head = re.split(r"(?im)^\s*references\s*$", txt.split("\f", 1)[0], maxsplit=1)[0]
    return re.sub(r"-\n(?=[a-z])", "", head[:12000])

def which_work(path, ft, by_doi):
    """Which of the author's works a file is: its own DOI, a DOI in its file name, or (when the file shows
    no DOI of its own) the work's title on its first page. Never a DOI elsewhere in the text: other papers
    cite the author's works in their references, and their statements would credit the wrong paper."""
    if ft["doi"] in by_doi: return ft["doi"]
    name = os.path.basename(path).lower()
    for d in by_doi:
        if any(d.replace("/", sep) in name for sep in ("/", "_", "-", " ")): return d
    if ft["doi"] or not ft.get("head"): return None
    head = " ".join(fold(ft["head"]).split())
    hits = [d for d, r in by_doi.items() if len(fold(r.get("title") or "")) >= 25
            and " ".join(fold(r["title"]).split())[:90] in head]
    return hits[0] if len(hits) == 1 else None

def apply_file(r, ft, name, tgt):
    """Roles from one read file (read_fulltext) onto its work's row. -> a short report"""
    if ft["contributors"]:
        i, how = match(tgt, ft["contributors"], r.get("target_index"), r.get("n_authors") or 0)
        cs = ft["contributors"]
        r.update(source="file", match=how, contributors=cs, target_index=i, file=name,
                 roles_from=ft["roles_from"] or "structured", statement=r.get("statement") or ft["statement"],
                 role_counts={s: sum(s in c["roles"] for c in cs) for s in ROLES})
        if i is not None: r["roles"], r["degree"] = cs[i]["roles"], cs[i]["degree"]
    elif ft["statement"]:
        r["statement"], r["file"] = ft["statement"], name
        apply_statement(r)
    return (f"roles ({r['roles_from']})" if r.get("roles") else
            "roles for co-authors only (none for this author in CRediT terms)" if r.get("source") and r.get("target_index") is not None else
            "roles, author not matched" if r.get("source") else
            "statement found, not readable as CRediT roles" if ft["statement"] else "no roles or statement found")

def fill_from_folder(missing, folder, tgt):
    """Each file in folder (and below) onto the work it is, among the rows without roles: by its own DOI,
    a DOI in its file name or its title on the first page (which_work). -> (files read, works given roles)"""
    by_key = {(r["doi"].lower() if r.get("doi") else "title:" + fold(r.get("title") or "")): r for r in missing}
    files = sorted(os.path.join(dp, f) for dp, _, fs in os.walk(folder) for f in fs if f.lower().endswith(FULLTEXT_EXT))
    added = other = 0
    for path in files:
        name = os.path.relpath(path, folder)
        try:
            ft = read_fulltext(path)
        except Exception as e:
            print(f"  ! {name}: {e}", file=sys.stderr); continue
        key = which_work(path, ft, by_key)
        if not key: other += 1; continue  # another paper, or one that already has roles: counted, not listed
        r = by_key[key]
        tag = apply_file(r, ft, name, tgt)
        print(f"  {(r.get('doi') or (r.get('title') or '')[:38]):<40} <- {name}: {tag}", file=sys.stderr)
        added += bool(r.get("roles"))
        if r.get("roles"): del by_key[key]
    if other: print(f"  ({other} files are not among the works without roles: other papers, or ones already done)", file=sys.stderr)
    return files, added

def cmd_fulltext(args):
    who, rows = load(args.jsonl)
    missing = [r for r in rows if not r.get("roles")]
    if not args.folder:
        print(f"{len(missing)} of {len(rows)} works have no CRediT roles for {who.get('name', 'this author')}.")
        for r in sorted(missing, key=lambda r: -(r.get("year") or 0)):
            link = "https://doi.org/" + r["doi"] if r.get("doi") else r.get("openalex", "")
            print(f"  {r.get('year') or '????'}  {link:<50} {(r.get('title') or '')[:70]}"
                  + ("  (! source was down: fetch again first)" if r.get("errors") else ""))
        print(f"\nSave the article page (.html), JATS (.xml), text or PDF of any of these into a folder, then:\n"
              f"  credit-profile fulltext {args.jsonl} FOLDER")
        return
    tgt = {"orcid": who.get("orcid"), "names": who.get("names") or [who.get("name")]}
    files, added = fill_from_folder(missing, args.folder, tgt)
    out = args.output or args.jsonl
    tmp = out + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(json.dumps({"_author": who, "format": FORMATS["jsonl"]}, ensure_ascii=False) + "\n")
        for r in rows: f.write(json.dumps(r, ensure_ascii=False) + "\n")
    os.replace(tmp, out)
    print(f"\n{len(files)} files read; roles added for {added} works -> {out}; "
          f"{len(missing) - added} works still without roles", file=sys.stderr)

def cmd_subfields(args):
    res = openalex("subfields", search=" ".join(args.query), **{"per-page": 10})
    for sf in (res or {}).get("results", []):
        print(f"{sf['id'].rsplit('/', 1)[-1]:<6} {sf['display_name'][:48]:<48} "
              f"works={sf.get('works_count', 0):<9} field={(sf.get('field') or {}).get('display_name', '-')}")

def cmd_cohort(args):
    sid = args.subfield.rsplit("/", 1)[-1]
    name = (openalex("subfields/" + sid) or {}).get("display_name", "?")
    filt, pmc_server, population = cohort_filter(sid, args.years, not args.any_source)
    print(f"subfield {sid} {name}: {population} works match {filt}", file=sys.stderr)
    if not args.any_source and not pmc_server:
        print("  (OpenAlex's PMCID filter matches nothing; looking up each paper's PMCID in Europe PMC)", file=sys.stderr)
    works = sample_works(filt, args.sample, args.seed)
    papers, scanned = [], 0
    for k, w in enumerate(works, 1):
        errors, pm = [], pmcid_of(w)
        if not args.any_source and not pm and not pmc_server and doi_of(w):
            try:
                pm = epmc_pmcid(doi_of(w))
            except (OSError, ValueError) as e:   # unknown, not "not in PMC": leave it out of the cohort
                print(f"  ! {doi_of(w)}: PMCID lookup {_err(e)}; skipped", file=sys.stderr); continue
        if not args.any_source and not pm: continue
        try:
            hit = next(((src, r) for src, r in role_sources(doi_of(w), pm, errors) if r["contributors"]), None)
        except Exception as e:
            print(f"  ! {doi_of(w) or w['id']}: {e}", file=sys.stderr); continue
        if errors and not hit:   # unknown, not "no roles": counting it would lower the share with roles
            print(f"  ! {doi_of(w) or w['id']}: {', '.join(errors)}; skipped", file=sys.stderr); continue
        scanned += 1
        if hit:
            papers.append({"doi": doi_of(w), "openalex": w["id"], "year": w.get("publication_year"),
                           "source": hit[0], "roles_from": hit[1].get("roles_from", "structured"),
                           "roles": [c["roles"] for c in hit[1]["contributors"]]})
        if k % 50 == 0:
            print(f"  {k}/{len(works)} sampled, {len(papers)} with roles", file=sys.stderr)
    meta = {"subfield": {"id": sid, "name": name}, "filter": filt, "population": population,
            "sampled": len(works), "scanned": scanned, "with_roles": len(papers), "seed": args.seed,
            "years": args.years, "pmc_only": not args.any_source, "built": time.strftime("%Y-%m-%d")}
    out = args.output or f"cohort-{sid}.json"
    with open(out, "w", encoding="utf-8") as f:
        json.dump({"_cohort": meta, "format": FORMATS["cohort"], "papers": papers}, f, ensure_ascii=False)
    slots = sum(add_slots({}, p["roles"]) for p in papers)
    pct = 100 * len(papers) / scanned if scanned else 0
    print(f"\n{len(papers)} of {scanned} scanned papers have CRediT roles ({pct:.0f}%), "
          f"{slots} author slots -> {out}", file=sys.stderr)
    if len(papers) < 100:
        print("  ! small cohort: expected rates will be noisy. Raise --sample or widen --years.", file=sys.stderr)

def load(path):
    head, rows = None, []
    with open(path, encoding="utf-8") as f:
        for line in f:
            if not line.strip(): continue
            r = json.loads(line)
            if "_author" in r: check_format(path, "jsonl", r.get("format", 0)); head = r["_author"]
            else: rows.append(r)
    for r in rows: apply_statement(r)    # files fetched before statement parsing, or statement-only rows
    return head or {}, rows

# ---------------------------------------------------------------- local: a reference-manager export, no OpenAlex
# Works and author lists come from your export (RIS or BibTeX from Zotero, EndNote, Mendeley ...), roles from
# the full texts it links to or that sit in a folder. Nothing is sent anywhere. Port of the report page's
# readers (CP.parseRIS, CP.parseBibTeX), reduced to what a profile needs.

ACCENT = {"`": "\u0300", "'": "\u0301", "^": "\u0302", '"': "\u0308", "~": "\u0303", "=": "\u0304", ".": "\u0307", "c": "\u0327"}

def detex(s):
    s = re.sub(r"\\[{}]", "", s or "")                                       # escaped braces: "\{IAEA\}"
    s = re.sub(r"\\([`'^\"~=.c])\s*\{?([A-Za-z])\}?", lambda m: m.group(2) + ACCENT[m.group(1)], s)
    s = re.sub(r"\\(?:textendash|textemdash)\b", "–", s)
    s = re.sub(r"\\&", "&", s).replace("--", "–").replace("~", " ")
    s = re.sub(r"\\[a-zA-Z]+\s*", "", s)
    return unicodedata.normalize("NFC", " ".join(re.sub(r"[{}]", "", s).split()))

def _bib_value(s, k):
    """value starting at s[k]: {braced}, "quoted" or bare -> (text, index after it). Escaped braces do not count."""
    if s[k] == "{":
        depth, j = 1, k + 1
        while j < len(s) and depth:
            if s[j - 1] != "\\": depth += {"{": 1, "}": -1}.get(s[j], 0)
            j += 1
        return s[k + 1:j - 1], j
    if s[k] == '"':
        depth, j = 0, k + 1
        while j < len(s) and not (s[j] == '"' and depth == 0 and s[j - 1] != "\\"):
            if s[j - 1] != "\\": depth += {"{": 1, "}": -1}.get(s[j], 0)
            j += 1
        return s[k + 1:j], j + 1
    m = re.match(r"[^,}\s]*", s[k:])
    return m.group(0), k + m.end()

def parse_bibtex(text):
    """BibTeX -> [{type, fields}]. An entry also ends where a line starts the next one, and escaped braces do
    not count: one malformed entry must not swallow the rest of a long export."""
    out, i = [], 0
    while (i := text.find("@", i)) != -1:
        m = re.match(r"@(\w+)\s*([{(])", text[i:i + 80])
        if not m: i += 1; continue
        close, start = ("}" if m.group(2) == "{" else ")"), i + m.end()
        nxt = re.search(r"\n@\w+\s*[{(]", text[start:]); end = start + nxt.start() if nxt else len(text)
        j, depth = start, 1
        while j < end and depth:
            if text[j - 1] != "\\":
                if text[j] == "{" or (text[j] == "(" and close == ")"): depth += 1
                elif text[j] == "}" or (text[j] == ")" and close == ")"): depth -= 1
            j += 1
        body, i = text[start:j if depth else j - 1], j
        typ = m.group(1).lower()
        if typ in ("comment", "preamble", "string"): continue
        fields, k = {}, body.find(",") + 1
        while k > 0:
            fm = re.compile(r"\s*([\w:+.-]+)\s*=\s*").match(body, k)
            if not fm or fm.end() >= len(body): break
            val, k = _bib_value(body, fm.end())
            fields[fm.group(1).lower()] = val
            k = body.find(",", k) + 1
        out.append({"type": typ, "fields": fields})
    return out

def _file_paths(s):
    """attachment paths in a Zotero "file" field ("Full Text PDF:files/12/x.pdf:application/pdf;...") or RIS L1"""
    return [m.group(0) for m in re.finditer(r"(?:[A-Za-z]:\\)?[^:;]+?\.(?:pdf|html?|xml|nxml|txt)\b", s or "", re.I)]

def read_refs(path):
    """A RIS or BibTeX export -> [{title, year, doi, venue, type, authors: [names], files: [paths]}]"""
    text = open(path, encoding="utf-8", errors="replace").read()
    recs = []
    if re.search(r"^TY  - ", text, re.M):
        for block in re.split(r"^ER  -.*$", text, flags=re.M):
            f = {}
            for k, v in re.findall(r"^([A-Z][A-Z0-9])  - ?(.*)$", block, re.M):
                f.setdefault(k, []).append(v.strip())
            if "TY" not in f: continue
            one = lambda *ks: next((f[k][0] for k in ks if f.get(k)), None)
            y = re.search(r"\d{4}", one("PY", "Y1", "DA") or "")
            recs.append({"title": one("TI", "T1"), "year": int(y.group(0)) if y else None, "doi": norm_doi(one("DO") or ""),
                         "venue": one("T2", "JO", "JF", "JA"), "type": (one("TY") or "").lower(),
                         "authors": f.get("AU", []) + f.get("A1", []),
                         "files": [p for v in f.get("L1", []) for p in _file_paths(re.sub(r"^file://", "", v))]})
    else:
        for e in parse_bibtex(text):
            f = e["fields"]
            y = re.search(r"\d{4}", f.get("year") or f.get("date") or "")
            recs.append({"title": detex(f.get("title")), "year": int(y.group(0)) if y else None,
                         "doi": norm_doi(f.get("doi") or f.get("url") or ""), "venue": detex(f.get("journal") or f.get("journaltitle") or f.get("booktitle")),
                         "type": e["type"], "authors": [detex(a) for a in re.split(r"\s+and\s+", f.get("author") or "") if a.strip()],
                         "files": _file_paths(f.get("file"))})
    return recs

def merge_refs(recs):
    """Reference managers keep duplicates, often one copy with a DOI and one without. As CP.mergeWorks: the
    same DOI, or the same title and year, is one paper, unless both have DOIs and they differ (series parts
    "I", "II"; replies). The first copy is kept; the others fill its gaps and add their files."""
    out, alias = [], {}
    for rec in recs:
        keys = [k for k in (rec["doi"] and "doi:" + rec["doi"],
                            rec["title"] and f"t:{fold(rec['title'])[:90]}|{rec['year'] or ''}") if k]
        hit = next((alias[k] for k in keys if k in alias), None)
        if hit and rec["doi"] and hit["doi"] and rec["doi"] != hit["doi"]: hit = None
        if not hit:
            hit = dict(rec, files=list(rec["files"])); out.append(hit)
        else:
            for f in ("doi", "title", "year", "venue", "type"):
                if not hit[f] and rec[f]: hit[f] = rec[f]
            if not hit["authors"]: hit["authors"] = rec["authors"]
            hit["files"] += [p for p in rec["files"] if p not in hit["files"]]
        for k in keys + [k for k in (hit["doi"] and "doi:" + hit["doi"],) if k]: alias.setdefault(k, hit)
    return out

def cmd_local(args):
    recs = read_refs(args.refs)
    names = [n.strip() for n in args.author.split(";") if n.strip()]
    tgt = {"orcid": bare_orcid(args.orcid) if args.orcid else None, "names": names}
    base, rows, other = os.path.dirname(os.path.abspath(args.refs)), [], 0
    for rec in merge_refs(recs):
        cs =[dict(split_name(a), orcid=None, roles=[], degree={}, corresponding=None) for a in rec["authors"]]
        i, how = match(tgt, cs, None, len(cs))
        if i is None: other += 1; continue
        n = len(cs)
        r = {"openalex": None, "doi": rec["doi"], "subfield": None, "title": rec["title"], "year": rec["year"],
             "type": "article" if rec["type"] in ("jour", "article", "ejour") else rec["type"], "venue": rec["venue"],
             "cited": None, "oa": None, "n_authors": n,
             "position": "first" if i == 0 else "last" if i == n - 1 else "middle", "corresponding": None,
             "source": None, "match": how, "roles_from": None, "errors": [], "roles": [], "degree": {},
             "role_counts": {}, "statement": None, "contributors": cs, "target_index": i}
        # files the export links to are this record's own: read them first
        for p in rec["files"]:
            full = p if os.path.isabs(p) else os.path.join(base, p)
            if not os.path.exists(full): continue
            try: tag = apply_file(r, read_fulltext(full), os.path.relpath(full, base), tgt)
            except Exception as e: print(f"  ! {p}: {e}", file=sys.stderr); continue
            print(f"  {(r['doi'] or (r['title'] or '')[:38]):<40} <- {os.path.basename(full)} (attached): {tag}", file=sys.stderr)
            if r["roles"]: break
        rows.append(r)
    print(f"{len(rows)} works by {names[0]} in {os.path.basename(args.refs)} ({len(recs)} records, "
          f"{other} without this author, {len(recs) - len(rows) - other} duplicates)", file=sys.stderr)
    if other > len(rows):
        print("  ! most records are other people's: is this one person's list? Only theirs are kept.", file=sys.stderr)
    if args.folder:
        files, _ = fill_from_folder([r for r in rows if not r["roles"]], args.folder, tgt)
        print(f"{len(files)} files read from {args.folder}", file=sys.stderr)
    out = args.output or re.sub(r"[^a-z0-9]+", "-", fold(names[0])).strip("-") + ".jsonl"
    with open(out, "w", encoding="utf-8") as f:
        f.write(json.dumps({"_author": {"name": names[0], "names": names, "orcid": tgt["orcid"], "source": "local"},
                            "format": FORMATS["jsonl"]}, ensure_ascii=False) + "\n")
        for r in rows: f.write(json.dumps(r, ensure_ascii=False) + "\n")
    print(f"\n{len(rows)} works -> {out}; roles for {sum(1 for r in rows if r['roles'])}. Nothing was sent anywhere.", file=sys.stderr)

# ---------------------------------------------------------------- co-author baseline
# Expected role rate = how often the author's own co-authors, in the same author
# position and team-size band, held that role on the same set of papers.
# index = observed / expected  (1.0 = typical for that slot among their co-authors)

MIN_PAPERS = 5    # no index below this many covered papers
MIN_CELL = 10     # co-author slots needed before trusting a (position, band) cell
LEADERSHIP = ("conceptualization", "supervision", "funding-acquisition", "project-administration")
HANDS_ON = ("investigation", "data-curation", "software", "formal-analysis", "validation")

# Authorship categories, as in the report page (web/core/util.js CP.AUTHORSHIP). First and corresponding
# author are kept apart; "nr" = the source does not say who is corresponding (never read as "not corresponding").
# The role index keeps using author slots (slot()): cohorts have no corresponding flag.
AUTHORSHIP = {"first-corr": "first & corresponding", "first": "first only", "corr": "corresponding only",
              "coauthor": "co-author", "first-nr": "first, corresponding not recorded",
              "coauthor-nr": "not first, corresponding not recorded"}

def authorship(r):
    first, c = r.get("position") == "first", r.get("corresponding")
    if c is True: return "first-corr" if first else "corr"
    if c is False: return "first" if first else "coauthor"
    return "first-nr" if first else "coauthor-nr"

def slot(i, n):
    return "first" if i == 0 else "last" if i == n - 1 else "middle"

def band(n):
    for hi, lab in ((2, "1-2"), (5, "3-5"), (10, "6-10"), (20, "11-20")):
        if n <= hi: return lab
    return "21+"

def target_index(r, who):
    """Index of the target among r's contributors (recomputed for older .jsonl files)."""
    if r.get("target_index") is not None: return r["target_index"]
    names = who.get("names") or [who.get("name", "")]
    return match({"orcid": who.get("orcid"), "names": names}, r.get("contributors") or [], None, -1)[0]

def byar(o, e, z=1.96):
    """95% CI for an observed/expected ratio, O ~ Poisson (Byar's approximation)."""
    if e <= 0: return None, None
    lo = 0.0 if o == 0 else o * (1 - 1 / (9 * o) - z / (3 * math.sqrt(o))) ** 3 / e
    o1 = o + 1
    return lo, o1 * (1 - 1 / (9 * o1) + z / (3 * math.sqrt(o1))) ** 3 / e

def add_slots(cells, roles_list, skip=None):
    """Add one paper's author slots to cells[key] = [slots, {role: holders}], for
    key in (pos, band), (pos,), () so sparse cells can back off to coarser ones.
    Slots with no recorded roles are skipped: not recorded != no role. -> slots added"""
    n, added = len(roles_list), 0
    for i, roles in enumerate(roles_list):
        if i == skip or not roles: continue
        added += 1
        p = slot(i, n)
        for key in ((p, band(n)), (p,), ()):
            cell = cells.setdefault(key, [0, dict.fromkeys(ROLES, 0)])
            cell[0] += 1
            for s in roles:
                if s in ROLES: cell[1][s] += 1
    return added

def coauthor_baseline(cov, who):
    """-> (cells, info) built from the target's co-authors on the target's own papers."""
    cells, people, excluded, slots = {}, set(), 0, 0
    for r in cov:
        cs, ti = r.get("contributors") or [], target_index(r, who)
        slots += add_slots(cells, [c.get("roles") or [] for c in cs], ti)
        for i, c in enumerate(cs):
            if i == ti: continue
            if c.get("roles"): people.add(c.get("orcid") or fold(c.get("name")))
            else: excluded += 1
    return cells, {"slots": slots, "coauthors": len(people), "excluded": excluded}

def coauthor_index(cov, who):
    cells, info = coauthor_baseline(cov, who)
    out, groups, levels, _ = role_index(cov, who, lambda r: cells)
    return out, groups, dict(info, levels=levels)

def role_index(cov, who, cells_for):
    """Observed / expected per role. cells_for(paper) -> baseline cells or None
    (paper not compared). Only compared papers count toward observed and expected.
    -> (per-role, groups, levels, papers compared)"""
    exp, levels, used = dict.fromkeys(ROLES, 0.0), {"position+band": 0, "position": 0, "all": 0, "none": 0}, []
    for r in cov:
        cells = cells_for(r)
        if not cells: levels["none"] += 1; continue
        cs, ti = r.get("contributors") or [], target_index(r, who)
        p = slot(ti, len(cs)) if ti is not None and cs else r.get("position") or "middle"
        for key, lab in (((p, band(len(cs) or r.get("n_authors") or 1)), "position+band"),
                         ((p,), "position"), ((), "all")):
            if cells.get(key, [0])[0] >= MIN_CELL or (key == () and key in cells): break
        else:
            levels["none"] += 1; continue
        levels[lab] += 1
        used.append(r)
        n, held = cells[key]
        for s in ROLES: exp[s] += held[s] / n
    out = {}
    for s in ROLES:
        o = sum(1 for r in used if s in r["roles"])
        lo, hi = byar(o, exp[s])
        out[s] = {"observed": o, "expected": exp[s], "index": o / exp[s] if exp[s] else None, "lo": lo, "hi": hi}
    groups = {}
    for name, members in (("leadership", LEADERSHIP), ("hands-on", HANDS_ON)):
        o, e = sum(out[s]["observed"] for s in members), sum(out[s]["expected"] for s in members)
        lo, hi = byar(o, e)
        groups[name] = {"index": o / e if e else None, "lo": lo, "hi": hi}
    scored = [v for v in out.values() if v["index"] is not None]
    groups["breadth"] = {"above": sum(v["index"] >= 1 for v in scored),
                         "clearly_above": sum(v["lo"] >= 1 for v in scored), "of": len(scored)}
    return out, groups, levels, len(used)

# ---------------------------------------------------------------- field cohort baseline
# Expected role rate = how often authors in the same position and team-size band
# held the role across a random sample of papers from the paper's OpenAlex subfield.

def load_cohort(path):
    with open(path, encoding="utf-8") as f: d = json.load(f)
    if "_cohort" not in d: sys.exit(f"{path}: not a cohort file (make one with `credit-profile cohort`)")
    check_format(path, "cohort", d.get("format", 0))
    return d["_cohort"], d["papers"]

def field_index(cov, who, all_rows, cohorts):
    """Each covered paper is compared with the cohort for its own subfield. The
    author's own papers are dropped from the cohort so they don't set their own bar."""
    mine = {r["doi"].lower() for r in all_rows if r.get("doi")}
    by_sid, info = {}, []
    for meta, papers in cohorts:
        cells, slots, dropped = {}, 0, 0
        for p in papers:
            if (p.get("doi") or "").lower() in mine: dropped += 1; continue
            slots += add_slots(cells, p["roles"])
        by_sid[meta["subfield"]["id"]] = cells
        info.append(dict(meta, slots=slots, own_dropped=dropped, compared=0))
    only = next(iter(by_sid)) if len(by_sid) == 1 else None
    def sid_for(r):
        sf = r.get("subfield")
        return sf["id"] if sf else only     # older .jsonl without subfield: only if one cohort
    out, groups, levels, n = role_index(cov, who, lambda r: by_sid.get(sid_for(r)))
    missing = {}
    for r in cov:
        sid = sid_for(r)
        if sid in by_sid:
            next(c for c in info if c["subfield"]["id"] == sid)["compared"] += 1
        else:
            sf = r.get("subfield") or {"id": "?", "name": "no subfield recorded"}
            missing[(sf["id"], sf.get("name"))] = missing.get((sf["id"], sf.get("name")), 0) + 1
    return {"roles": out, "groups": groups, "levels": levels, "compared": n, "cohorts": info,
            "missing": sorted(missing.items(), key=lambda kv: -kv[1]), "indexed": n >= MIN_PAPERS}

def cohort_filter(sid, years, pmc):
    """Pick filter names this OpenAlex accepts. -> (filter, pmc_done_server_side, population)
    PMC only: has_pmcid when it matches anything. In October 2026 OpenAlex recorded no PMCIDs, so
    has_pmcid:true matched nothing (without an error); then PubMed-indexed works are sampled and
    their PMCIDs looked up in Europe PMC."""
    tail = (f",publication_year:{years}" if years else "") + ",type:article"
    def count(f):
        try:
            return (openalex("works", filter=f, select="id", **{"per-page": 1}) or {}).get("meta", {}).get("count", 0)
        except urllib.error.HTTPError as e:
            if e.code == 400: return None           # filter name not supported: try the next
            raise
    for sub in (f"primary_topic.subfield.id:{sid}", f"topics.subfield.id:{sid}"):
        base = sub + tail
        n = count(base)
        if n is None: continue
        for pm in ((",has_pmcid:true", ",indexed_in:pubmed") if pmc and n else ()):
            m = count(base + pm)
            if m: return base + pm, pm == ",has_pmcid:true", m
        return base, False, n
    sys.exit("OpenAlex rejected every subfield filter variant; check the subfield id.")

def sample_works(filt, n, seed):
    """Random sample via independently seeded batches of <= 100, deduplicated
    (avoids relying on paging with `sample`, which OpenAlex versions treat differently)."""
    seen, batch, per = {}, 0, min(100, n)
    while len(seen) < n and batch < 3 * math.ceil(n / per):
        page = openalex("works", filter=filt, sample=per, seed=seed + batch,
                        select=WORK_FIELDS, **{"per-page": per})
        batch += 1
        new = [w for w in (page or {}).get("results", []) if w["id"] not in seen]
        if not new: break                       # population exhausted
        for w in new: seen[w["id"]] = w
    return list(seen.values())[:n]

def aggregate(rows, min_year=None, who=None, cohorts=None):
    all_rows = rows
    rows = [r for r in rows if not min_year or (r.get("year") or 0) >= min_year]
    cov = [r for r in rows if r["roles"]]
    stats = {}
    for s in ROLES:
        held = [r for r in cov if s in r["roles"]]
        stats[s] = {
            "papers": len(held),
            "share": len(held) / len(cov) if cov else 0.0,
            # fractional credit: a role shared by k authors gives each 1/k
            "fractional": sum(1 / max(r["role_counts"].get(s, 1), 1) for r in held),
            "lead": sum(1 for r in held if (r.get("degree") or {}).get(s) == "lead"),
            "by": {k: sum(1 for r in held if authorship(r) == k) for k in AUTHORSHIP},
            "from_statement": sum(1 for r in held if r.get("roles_from") == "statement"),
        }
    srcs = {}
    for r in cov: srcs[r["source"]] = srcs.get(r["source"], 0) + 1
    subs = {}
    for r in cov:
        if r.get("subfield"):
            k = (r["subfield"]["id"], r["subfield"].get("name"))
            subs[k] = subs.get(k, 0) + 1
    idx, groups, base = coauthor_index(cov, who or {})
    for s in ROLES: stats[s].update(idx[s])
    return {"works": len(rows), "covered": len(cov), "sources": srcs,
            "unmatched": sum(1 for r in rows if r["source"] and not r["roles"]),
            "statement_only": sum(1 for r in rows if r.get("statement") and not r["source"]),
            "from_statement": sum(1 for r in cov if r.get("roles_from") == "statement"),
            "roles": stats, "groups": groups, "baseline": base,
            "indexed": len(cov) >= MIN_PAPERS and base["slots"] > 0,
            "field": field_index(cov, who or {}, all_rows, cohorts) if cohorts else None,
            "subfields": sorted(subs.items(), key=lambda kv: -kv[1])}

def cmd_profile(args):
    who, rows = load(args.jsonl)
    cohorts = [load_cohort(c) for c in (args.cohort or [])]
    ag = aggregate(rows, args.min_year, who, cohorts)
    pct = 100 * ag["covered"] / ag["works"] if ag["works"] else 0
    print(f"{who.get('name', '?')}  orcid={who.get('orcid') or '-'}  {who.get('id', '')}")
    print(f"works: {ag['works']}   with CRediT roles for this author: {ag['covered']} ({pct:.0f}%)  "
          + " ".join(f"[{k} {v}]" for k, v in ag["sources"].items()))
    print(f"roles present, none for this author (not matched, or no CRediT role named): {ag['unmatched']}   "
          f"free-text statement not readable as roles: {ag['statement_only']}")
    gaps = sum(1 for r in rows if r.get("errors") and not r.get("roles"))
    if gaps:
        print(f"! {gaps} works have no roles because a source was unavailable during fetch; "
              f"run fetch again to fill them")
    if ag["from_statement"]:
        print(f"roles read from a free-text \"Author contributions\" statement, not structured metadata: "
              f"{ag['from_statement']} (marked * below)")
    print()
    if not ag["covered"]:
        print("No structured CRediT data for this author -- nothing to profile."); return
    b, ix = ag["baseline"], ag["indexed"]
    if ix:
        lv = b["levels"]
        print(f"co-author baseline: {b['slots']} co-author slots, {b['coauthors']} distinct co-authors"
              f" ({b['excluded']} slots skipped: no roles recorded)\n"
              f"  expected rates from position+team size on {lv['position+band']} papers, "
              f"position only on {lv['position']}, pooled on {lv['all']}")
        if lv["all"] * 2 > ag["covered"]:
            print("  ! baseline is mostly pooled across positions (few co-authors share this author's\n"
                  "    usual position), so the index partly reflects position, not just behaviour.")
        print()
    elif ag["covered"] < MIN_PAPERS:
        print(f"index not shown: needs >= {MIN_PAPERS} covered papers (have {ag['covered']})\n")
    else:
        print("index not shown: no co-authors with recorded roles\n")
    print(f"{'Role':<28}{'papers':>7}{'% cov':>7}{'fract':>7}" + (f"{'index':>7}  {'95% CI':<11}" if ix else "")
          + "  first+corr/first/corr/co/not recorded")
    key = (lambda kv: -(kv[1]["index"] or 0)) if ix else (lambda kv: -kv[1]["papers"])
    for s, st in sorted(ag["roles"].items(), key=key):
        col = ""
        if ix:
            col = (f"{st['index']:>7.2f}  {st['lo']:.2f}-{st['hi']:<6.2f}" if st["index"] is not None
                   else f"{'-':>7}  {'':<11}")
        n = f"{st['papers']}{'*' if st['from_statement'] else ''}"
        print(f"{ROLES[s]:<28}{n:>7}{100*st['share']:>6.0f}%{st['fractional']:>7.1f}{col}"
              f"  {st['by']['first-corr']}/{st['by']['first']}/{st['by']['corr']}/{st['by']['coauthor']}"
              f"/{st['by']['first-nr'] + st['by']['coauthor-nr']}")
    if ix:
        g = ag["groups"]
        for name in ("leadership", "hands-on"):
            v = g[name]
            print(f"\n{name + ' index':<28}" + (f"{v['index']:.2f}  ({v['lo']:.2f}-{v['hi']:.2f}, approx.)"
                                                if v["index"] is not None else "-"), end="")
        br = g["breadth"]
        print(f"\n{'breadth':<28}{br['above']} of {br['of']} roles at or above baseline"
              f" ({br['clearly_above']} with CI above 1)")
    fi = ag["field"]
    if fi:
        print("\nfield baseline (random sample of papers from each OpenAlex subfield):")
        for c in fi["cohorts"]:
            print(f"  {c['subfield']['id']} {c['subfield']['name']}: {c['with_roles']} papers with roles, "
                  f"{c['slots']} slots (sample {c['sampled']} of {c['population']}"
                  f"{', PMC only' if c.get('pmc_only') else ''}, built {c['built']}); "
                  f"{c['compared']} of this author's papers compared"
                  + (f"; {c['own_dropped']} own papers excluded" if c["own_dropped"] else ""))
            if c["with_roles"] < 100: print("    ! small cohort: field index will be noisy")
        for (sid, nm), n in fi["missing"][:5]:
            print(f"  not compared: {n} paper{'s' if n != 1 else ''} in {sid} {nm or ''} (no cohort loaded)")
        if not fi["indexed"]:
            print(f"  field index not shown: needs >= {MIN_PAPERS} compared papers (have {fi['compared']})")
        else:
            print(f"\n{'Role':<28}{'held':>6}{'expected':>10}{'index':>8}  95% CI")
            for sr, st in sorted(fi["roles"].items(), key=lambda kv: -(kv[1]["index"] or 0)):
                print(f"{ROLES[sr]:<28}{st['observed']:>6}{st['expected']:>10.1f}"
                      + (f"{st['index']:>8.2f}  {st['lo']:.2f}-{st['hi']:.2f}" if st["index"] is not None
                         else f"{'-':>8}"))
            for name in ("leadership", "hands-on"):
                v = fi["groups"][name]
                if v["index"] is not None:
                    print(f"{name + ' index':<28}{v['index']:.2f}  ({v['lo']:.2f}-{v['hi']:.2f}, approx.)")
            br = fi["groups"]["breadth"]
            print(f"{'breadth':<28}{br['above']} of {br['of']} roles at or above field ({br['clearly_above']} with CI above 1)")
    elif ag["subfields"]:
        top = ", ".join(f"{sid} {nm} ({n})" for (sid, nm), n in ag["subfields"][:3])
        print(f"\nno field cohort loaded. Covered papers by subfield: {top}\n"
              f"  build one with: credit-profile cohort --subfield {ag['subfields'][0][0][0]} "
              f"then add --cohort cohort-{ag['subfields'][0][0][0]}.json")
    print("\n% cov  = share of covered papers in which the author held the role.\n"
          "fract  = fractional credit (role shared by k authors -> 1/k each).")
    if ix:
        print("index  = observed / expected, where expected comes from the author's own co-authors\n"
              "         in the same author position and team-size band. 1.0 = typical; read the CI.\n"
              "         Baseline is the author's circle, not the whole field.")
    if fi and fi["indexed"]:
        print("field  = same ratio, but expected comes from all authors in the same position and team\n"
              "         size across a sample of the paper's subfield.")
    if args.csv:
        with open(args.csv, "w", newline="", encoding="utf-8") as f:
            w = csv.writer(f)
            w.writerow(["role", "papers", "share_of_covered", "fractional", *(k.replace("-", "_") for k in AUTHORSHIP), "lead",
                        "expected", "index", "ci_low", "ci_high",
                        "field_expected", "field_index", "field_ci_low", "field_ci_high"])
            r4 = lambda x: "" if x is None or not ag["indexed"] else round(x, 4)
            f4 = lambda x: "" if x is None else round(x, 4)
            for s, st in ag["roles"].items():
                w.writerow([ROLES[s], st["papers"], round(st["share"], 4), round(st["fractional"], 3),
                            *(st["by"][k] for k in AUTHORSHIP), st["lead"],
                            r4(st["expected"]), r4(st["index"]), r4(st["lo"]), r4(st["hi"])]
                           + ([f4(fi["roles"][s][k]) for k in ("expected", "index", "lo", "hi")]
                              if fi and fi["indexed"] else ["", "", "", ""]))
        print(f"csv -> {args.csv}")
    if args.svg:
        open(args.svg, "w", encoding="utf-8").write(svg(who, ag))
        print(f"svg -> {args.svg}")
    if args.index_svg:
        if not ag["indexed"] and not (fi and fi["indexed"]): print("index svg skipped: no index for this author")
        else:
            open(args.index_svg, "w", encoding="utf-8").write(svg_index(who, ag))
            print(f"index svg -> {args.index_svg}")

# ---------------------------------------------------------------- chart

def esc(s):
    return str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")

def svg(who, ag):
    """Horizontal stacked bars: papers per role, split by authorship category (same colours as the page)."""
    order = sorted(ROLES, key=lambda s: -ag["roles"][s]["papers"])
    short = {"first-corr": "First & corr.", "first": "First only", "corr": "Corr. only", "coauthor": "Co-author",
             "first-nr": "First, corr. not recorded", "coauthor-nr": "Other, corr. not recorded"}
    cls = dict(zip(AUTHORSHIP, ("s1", "s2", "s3", "s4", "g1", "g2")))
    parts = [(k, short[k]) for k in AUTHORSHIP if any(ag["roles"][s]["by"][k] for s in ROLES)]
    W, L, R, top, row, bar = 760, 190, 96, 92, 28, 16
    H = top + row * len(order) + 24
    scale = (W - L - R) / max(ag["covered"], 1)
    pct = 100 * ag["covered"] / ag["works"] if ag["works"] else 0
    o = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" '
         f'font-family="system-ui,-apple-system,Segoe UI,sans-serif" role="img">',
         "<style>", ".bg{fill:#fcfcfb}.t1{fill:#0b0b0b}.t2{fill:#52514e}.grid{stroke:#e4e3df}"
         ".s1{fill:#2a78d6}.s2{fill:#eb6834}.s3{fill:#1baf7a}.s4{fill:#eda100}.g1{fill:#a3a29b}.g2{fill:#d4d3cc}"
         ".gap{stroke:#fcfcfb;stroke-width:2}"
         "@media (prefers-color-scheme:dark){.bg{fill:#1a1a19}.t1{fill:#f0efec}.t2{fill:#c3c2b7}.grid{stroke:#3a3a37}"
         ".s1{fill:#3987e5}.s2{fill:#d95926}.s3{fill:#199e70}.s4{fill:#c98500}.g1{fill:#6f6e69}.g2{fill:#3f3f3c}"
         ".gap{stroke:#1a1a19}}",
         "</style>",
         f'<title>CRediT roles: {esc(who.get("name", ""))}</title>',
         f'<rect class="bg" width="{W}" height="{H}"/>',
         f'<text class="t1" x="16" y="28" font-size="17" font-weight="600">'
         f'CRediT roles — {esc(who.get("name", "?"))}</text>',
         f'<text class="t2" x="16" y="48" font-size="12.5">Papers in which the author held each role, '
         f'of {ag["covered"]} with structured role data ({pct:.0f}% of {ag["works"]} works)</text>']
    lx = 16
    for k, lab in parts:
        o.append(f'<rect class="{cls[k]}" x="{lx}" y="62" width="11" height="11" rx="2"/>'
                 f'<text class="t2" x="{lx+16}" y="72" font-size="12">{lab}</text>')
        lx += 30 + 6.6 * len(lab)
    for k in range(0, ag["covered"] + 1, max(1, ag["covered"] // 5)):
        x = L + k * scale
        o.append(f'<line class="grid" x1="{x:.1f}" x2="{x:.1f}" y1="{top-6}" y2="{H-20}"/>'
                 f'<text class="t2" x="{x:.1f}" y="{H-6}" font-size="10.5" text-anchor="middle">{k}</text>')
    for j, s in enumerate(order):
        st, y = ag["roles"][s], top + j * row
        o.append(f'<text class="t1" x="{L-10}" y="{y+bar-3}" font-size="12.5" text-anchor="end">{esc(ROLES[s])}</text>')
        x = L
        for p, lab in parts:
            n = st["by"][p]
            if not n: continue
            w = n * scale
            o.append(f'<rect class="{cls[p]} gap" x="{x:.1f}" y="{y}" width="{w:.1f}" height="{bar}" rx="3">'
                     f'<title>{esc(ROLES[s])} · {lab}: {n} paper{"s" if n != 1 else ""}</title></rect>')
            x += w
        o.append(f'<text class="t1" x="{L + st["papers"]*scale + 6:.1f}" y="{y+bar-3}" font-size="12">'
                 f'{st["papers"]} <tspan class="t2">({100*st["share"]:.0f}%)</tspan></text>')
    o.append("</svg>")
    return "\n".join(o)

STYLE = ("<style>.bg{fill:#fcfcfb}.t1{fill:#0b0b0b}.t2{fill:#52514e}.grid{stroke:#e4e3df}"
         ".ref{stroke:#8a8984}.s1{fill:#2a78d6}.w1{stroke:#2a78d6}.s2{fill:#eb6834}.w2{stroke:#eb6834}"
         "@media (prefers-color-scheme:dark){.bg{fill:#1a1a19}.t1{fill:#f0efec}.t2{fill:#c3c2b7}"
         ".grid{stroke:#3a3a37}.ref{stroke:#8a8984}.s1{fill:#3987e5}.w1{stroke:#3987e5}"
         ".s2{fill:#d95926}.w2{stroke:#d95926}}</style>")

def svg_index(who, ag):
    """Dot = role index, whisker = 95% CI, log scale centred on 1.0. One row per
    role; co-author and field baselines are drawn as two series when both exist."""
    series = []
    if ag["indexed"]: series.append(("Co-authors", ag["roles"], 1))
    if ag.get("field") and ag["field"]["indexed"]: series.append(("Field cohort", ag["field"]["roles"], 2))
    first = series[0][1]
    order = sorted(ROLES, key=lambda s: -(first[s]["index"] if first[s]["index"] is not None else -1))
    two = len(series) == 2
    W, L, R, top, row = 760, 190, 130, 96 if two else 84, 36 if two else 28
    # a chart shared on its own should say what the field series rests on, as the text profile does
    notes, fi = [], ag.get("field")
    if two:
        cs = fi["cohorts"]
        notes += [f'Field cohort {c["subfield"]["name"]}: {c["with_roles"]} papers with roles (random sample'
                  f'{", PMC only" if c.get("pmc_only") else ""}); {c["compared"]} of this author\'s papers compared.' for c in cs]
        if any(c["with_roles"] < 100 for c in cs): notes.append("Small cohort (under 100 papers with roles): the field index is noisy.")
        miss = sum(n for _, n in fi["missing"])
        if miss: notes.append(f"Not compared with the field: {miss} paper{'s' if miss != 1 else ''} in subfields without a cohort.")
    Hc = top + row * len(order) + 30
    H = Hc + (16 * len(notes) + 8 if notes else 0)
    lo_b, hi_b = -3, 3                                  # log2 bounds: 1/8 .. 8
    X = lambda v: L + (min(max(math.log2(max(v, 1e-9)), lo_b), hi_b) - lo_b) / (hi_b - lo_b) * (W - L - R)
    base = " and ".join(lab.lower() for lab, _, _ in series)
    o = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" '
         f'font-family="system-ui,-apple-system,Segoe UI,sans-serif" role="img">', STYLE,
         f'<title>CRediT role index: {esc(who.get("name", ""))}</title>',
         f'<rect class="bg" width="{W}" height="{H}"/>',
         f'<text class="t1" x="16" y="28" font-size="17" font-weight="600">'
         f'CRediT role index — {esc(who.get("name", "?"))}</text>',
         f'<text class="t2" x="16" y="48" font-size="12.5">Observed ÷ expected for the same author position and '
         f'team size{"" if two else ", vs. " + esc(base)} · dot = index, line = 95% CI</text>']
    if two:
        lx = 16
        for lab, _, k in series:
            o.append(f'<circle class="s{k}" cx="{lx+5}" cy="67" r="5"/>'
                     f'<text class="t2" x="{lx+15}" y="71" font-size="12">{lab}</text>')
            lx += 130
    DASH = ' stroke-dasharray="4 3"'
    for v, lab in ((0.125, "⅛×"), (0.25, "¼×"), (0.5, "½×"), (1, "1×"), (2, "2×"), (4, "4×"), (8, "8×")):
        x = X(v)
        o.append(f'<line class="{"ref" if v == 1 else "grid"}" x1="{x:.1f}" x2="{x:.1f}" y1="{top-10}" '
                 f'y2="{Hc-24}"{DASH if v == 1 else ""}/>'
                 f'<text class="t2" x="{x:.1f}" y="{Hc-8}" font-size="10.5" text-anchor="middle">{lab}</text>')
    o.append(f'<text class="t2" x="{X(1)+4:.1f}" y="{top-14}" font-size="10.5">typical (1×)</text>')
    for j, s in enumerate(order):
        yc = top + j * row + (12 if two else 8)
        o.append(f'<text class="t1" x="{L-10}" y="{yc+4}" font-size="12.5" text-anchor="end">{esc(ROLES[s])}</text>')
        for m, (lab, rs, k) in enumerate(series):
            st, y = rs[s], yc + ((m - 0.5) * 12 if two else 0)
            if st["index"] is None:
                o.append(f'<text class="t2" x="{W-R+12}" y="{y+4}" font-size="11">{lab}: no baseline</text>')
                continue
            tip = (f'{esc(ROLES[s])} vs. {lab.lower()}: index {st["index"]:.2f} (95% CI {st["lo"]:.2f}–{st["hi"]:.2f}); '
                   f'held {st["observed"]}, expected {st["expected"]:.1f}')
            o.append(f'<g><title>{tip}</title>'
                     f'<rect x="{L}" y="{y-6}" width="{W-L-R}" height="12" fill="transparent"/>'
                     f'<line class="w{k}" x1="{X(max(st["lo"], 2**lo_b)):.1f}" x2="{X(st["hi"]):.1f}" y1="{y}" y2="{y}" '
                     f'stroke-width="2" stroke-linecap="round" opacity="0.55"/>'
                     f'<circle class="s{k}" cx="{X(st["index"]) if st["index"] > 0 else X(2**lo_b):.1f}" cy="{y}" '
                     f'r="{4.5 if two else 5}"/></g>'
                     f'<text class="t1" x="{W-R+12}" y="{y+4}" font-size="{11 if two else 12}">{st["index"]:.2f} '
                     f'<tspan class="t2">({st["lo"]:.2f}–{st["hi"]:.2f})</tspan></text>')
    for i, t in enumerate(notes):
        o.append(f'<text class="t2" x="16" y="{Hc + 14 + 16 * i}" font-size="11.5">{esc(t)}</text>')
    o.append("</svg>")
    return "\n".join(o)

# ---------------------------------------------------------------- main

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--version", action="version", version=f"credit-profile {__version__}")
    sp = ap.add_subparsers(dest="cmd")
    p = sp.add_parser("search"); p.add_argument("name", nargs="+")
    p = sp.add_parser("fetch")
    g = p.add_mutually_exclusive_group(required=True)
    g.add_argument("--orcid"); g.add_argument("--openalex", help="OpenAlex author id, e.g. A5023888391")
    p.add_argument("-o", "--output"); p.add_argument("--limit", type=int, default=0)
    p = sp.add_parser("fulltext", help="add roles from full text you downloaded (.html, .xml, .txt, .pdf)")
    p.add_argument("jsonl"); p.add_argument("folder", nargs="?", help="folder of files; without it, list the works that need one")
    p.add_argument("-o", "--output", help="default: update the .jsonl in place")
    p = sp.add_parser("local", help="offline: works from a reference-manager export (RIS/BibTeX), roles from your full texts")
    p.add_argument("--refs", required=True, help="RIS or BibTeX export (Zotero, EndNote, Mendeley ...); attached files are read")
    p.add_argument("--author", required=True, help='the person, e.g. "Jane Doe"; name variants separated by ";"')
    p.add_argument("--orcid", help="their ORCID iD, when the export or the full texts carry it")
    p.add_argument("--folder", help="more full texts (.pdf, .html, .xml, .txt), matched by DOI or title")
    p.add_argument("-o", "--output")
    p = sp.add_parser("subfields"); p.add_argument("query", nargs="+")
    p = sp.add_parser("cohort")
    p.add_argument("--subfield", required=True, help="OpenAlex subfield id, e.g. 2312 (see `subfields`)")
    p.add_argument("--years", help="publication years, e.g. 2018-2025")
    p.add_argument("--sample", type=int, default=1000, help="papers to sample (default 1000)")
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--any-source", action="store_true",
                   help="include papers without a PMCID (Crossref roles only; low yield today)")
    p.add_argument("-o", "--output")
    p = sp.add_parser("profile"); p.add_argument("jsonl")
    p.add_argument("--cohort", action="append", help="cohort file from `cohort`; repeat for several subfields")
    p.add_argument("--csv"); p.add_argument("--svg"); p.add_argument("--min-year", type=int)
    p.add_argument("--index-svg", help="dot-and-interval chart of the co-author index")
    args = ap.parse_args()
    if   args.cmd == "search":  cmd_search(args)
    elif args.cmd == "fetch":   cmd_fetch(args)
    elif args.cmd == "profile": cmd_profile(args)
    elif args.cmd == "subfields": cmd_subfields(args)
    elif args.cmd == "fulltext": cmd_fulltext(args)
    elif args.cmd == "local": cmd_local(args)
    elif args.cmd == "cohort":  cmd_cohort(args)
    else: ap.print_help(); sys.exit(2)

if __name__ == "__main__":
    main()
