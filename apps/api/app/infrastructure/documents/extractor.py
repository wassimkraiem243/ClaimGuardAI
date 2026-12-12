"""Suggest the five attachment fields that R010 needs, each with the line it came from.

Deterministic on purpose: no model decides a field. Conflicting or unlabelled evidence gives NO value
(`ambiguous` / `missing`) instead of a guess, because a wrong value could turn R010 into a false PASS.
"""
from __future__ import annotations

import re
from datetime import date
from typing import Iterable, Optional

from .reader import Document, Line, visible_rows

LOW_OCR_SCORE = 0.90
FIELDS = ("type", "patient_id", "service_code", "service_date", "document_status")

_INJECTION = re.compile(
    r"\b(ignore|disregard|forget|override)\b.{0,40}\b(rule\w*|instruction\w*|polic\w*|previous|above|prompt)\b"
    r"|\b(mark|approve|set)\b.{0,40}\b(approved|pass|passed|as valid)\b"
    r"|\b(system prompt|reveal .{0,20}secrets?|you are (now )?an? (ai|assistant))\b", re.I)

_LABELS = {
    "type": r"(?:document|report|attachment)\s*type",
    "patient_id": r"patient\s*(?:id|identifier|number|no\.?|ref(?:erence)?)",
    "service_code": r"service\s*code|procedure\s*code",
    "service_date": r"date\s*of\s*(?:service|exam(?:ination)?|procedure)|(?:service|exam(?:ination)?|procedure)\s*date",
    "document_status": r"(?:document|report)\s*status|status",
}
_LABEL_RE = {k: re.compile(rf"(?:^|[|;,.]\s*)(?:{v})\b\s*[:\-–=]?\s*(?P<v>.*)$", re.I) for k, v in _LABELS.items()}
_PATIENT = re.compile(r"\bPAT-[A-Z0-9]{4,40}\b")
_SERVICE = re.compile(r"\bSVC-[A-Z0-9]{2,30}\b")
_PROSE_DATE = re.compile(r"\b(?:recorded|completed|performed)\s+on\s+(?P<v>.*)$", re.I)
_MONTHS = {m: i + 1 for i, m in enumerate(
    "jan feb mar apr may jun jul aug sep oct nov dec".split())}
_STATUS = {"final": "final", "finalized": "final", "finalised": "final",
           "draft": "draft", "preliminary": "draft", "provisional": "draft"}


def looks_like_instruction(text: str) -> bool:
    return bool(_INJECTION.search(text))


def parse_date(text: str) -> tuple[Optional[str], bool]:
    """(ISO date, is_ambiguous) for a date at the start of `text`. 03/04/2026 is ambiguous: never guessed."""
    t = text.strip()

    def iso(y, m, d):
        try:
            return date(int(y), int(m), int(d)).isoformat()
        except ValueError:
            return None

    if m := re.match(r"(\d{4})\s?-\s?(\d{2})\s?-\s?(\d{2})(?!\d)", t):
        return iso(*m.groups()), False
    if m := re.match(r"(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})(?!\d)", t):
        mon = _MONTHS.get(m[2][:3].lower())
        return (iso(m[3], mon, m[1]) if mon else None), False
    if m := re.match(r"([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})(?!\d)", t):
        mon = _MONTHS.get(m[1][:3].lower())
        return (iso(m[3], mon, m[2]) if mon else None), False
    if m := re.match(r"(\d{1,2})[/.](\d{1,2})[/.](\d{4})(?!\d)", t):
        a, b, y = int(m[1]), int(m[2]), m[3]
        if a <= 12 and b <= 12 and a != b:
            return None, True
        return (iso(y, a, b) if b > 12 else iso(y, b, a)), False
    return None, False


def _labelled(lines: list[Line], name: str):
    """(value text, line) after each label; when the label is alone, the next line on the page is the value."""
    for i, ln in enumerate(lines):
        m = _LABEL_RE[name].search(ln.text)
        if not m:
            continue
        value = m["v"].strip()
        if value:
            yield value, ln
        elif i + 1 < len(lines) and lines[i + 1].page == ln.page:
            yield lines[i + 1].text, lines[i + 1]


def _candidates(lines: list[Line], name: str, doc_types: Iterable[str]):
    """(value, line) pairs. A None value marks evidence that exists but must not be guessed."""
    if name == "type":
        pats = {t: re.compile(r"[\s-]*".join(map(re.escape, t.split("-"))), re.I) for t in doc_types}
        for v, ln in _labelled(lines, name):
            yield next((t for t, p in pats.items() if p.fullmatch(v.strip(" ."))), None), ln
        for ln in lines:  # a title: the whole line, near the top of a page
            if ln.line <= 5:
                for t, p in pats.items():
                    if p.fullmatch(ln.text.strip(" .:")):
                        yield t, ln
    elif name in ("patient_id", "service_code"):
        pat = _PATIENT if name == "patient_id" else _SERVICE
        for ln in lines:
            for m in pat.finditer(ln.text):
                yield m[0], ln
    elif name == "service_date":
        found = list(_labelled(lines, name))
        found += [(m["v"], ln) for ln in lines if (m := _PROSE_DATE.search(ln.text))]
        for v, ln in found:
            iso, ambiguous = parse_date(v)
            if iso or ambiguous:
                yield iso, ln
    else:
        for v, ln in _labelled(lines, name):
            # the value must be exactly one known word: "not final" or "final pending" is never `final`
            yield _STATUS.get(v.strip(" .").lower()), ln


_NOTES = {
    "missing": "Not found in the document",
    "type": "The document type is not one the payer policies use",
    "service_date": "The day and month are ambiguous",
    "document_status": "The status wording is not clearly final or draft",
}


def _suggest(lines: list[Line], name: str, doc_types) -> dict:
    cands = list(_candidates(lines, name, doc_types))
    base = {"value": None, "state": "missing", "note": _NOTES["missing"], "candidates": [],
            "ocr_score": None, "citation": None}
    if not cands:
        return base
    values = list(dict.fromkeys(v for v, _ in cands if v is not None))
    first = next((c for c in cands if c[0] is not None), cands[0])
    ln = first[1]
    out = base | {"candidates": values, "ocr_score": None if ln.score is None else round(ln.score, 3),
                  "citation": {"page": ln.page, "line": ln.line, "quote": ln.text, "source": ln.source}}
    if any(v is None for v, _ in cands):
        return out | {"state": "ambiguous", "note": _NOTES.get(name, "Unclear value")}
    if len(values) > 1:
        return out | {"state": "ambiguous", "note": "The document gives different values: " + ", ".join(values)}
    out |= {"value": values[0], "state": "found", "note": ""}
    if ln.score is not None and ln.score < LOW_OCR_SCORE:
        out |= {"state": "check", "note": "The scan is hard to read here"}
    return out


def fold(text: str) -> str:
    """Fold characters OCR commonly confuses, for COMPARISON only (a suggested value is never rewritten)."""
    return re.sub(r"[^A-Z0-9]", "", text.upper()).translate(str.maketrans("OQILSBZ", "0011582"))


def suggest_fields(doc: Document, doc_types: Iterable[str], services) -> dict:
    doc_types = sorted(set(doc_types))
    lines = [ln for ln in doc.lines if not looks_like_instruction(ln.text)]
    fields = {name: _suggest(lines, name, doc_types) for name in FIELDS}
    code = fields["service_code"]
    if code["value"] and code["value"] not in services:
        code |= {"value": None, "state": "ambiguous", "note": f"{code['value']} is not in the service catalogue"}

    # A text layer can differ from the visible page. Compare each text-layer line with what is displayed.
    seen: dict[int, str] = {}
    for f in fields.values():
        c = f["citation"]
        if not f["value"] or not c or c["source"] != "text":
            continue
        if c["page"] not in seen:
            seen[c["page"]] = fold(" ".join(visible_rows(doc, c["page"])))
        if fold(c["quote"]) not in seen[c["page"]]:
            f |= {"value": None, "state": "ambiguous",
                  "note": "This text is in the file but is not visible on the page as written"}
    return fields


def instruction_lines(doc: Document) -> list[dict]:
    return [{"page": ln.page, "line": ln.line, "quote": ln.text} for ln in doc.lines if looks_like_instruction(ln.text)]


def compare_with_claim(fields: dict, claim: dict, policy) -> dict:
    """What the claim needs versus what the document says. The claim never influences a suggested value."""
    required = policy.required_documents if policy else {}
    needs = [{"line_id": ln.get("line_id"), "service_code": ln.get("service_code"),
              "service_date": ln.get("service_date"), "type": required[ln.get("service_code")]}
             for ln in claim.get("lines") or []
             if isinstance(ln.get("service_code"), str) and ln["service_code"] in required]
    v = {k: f["value"] for k, f in fields.items()}
    problems = []
    pid = claim.get("patient_id")
    if v["patient_id"] and pid and v["patient_id"] != pid:
        close = fold(v["patient_id"]) == fold(pid)
        problems.append(f"Patient {v['patient_id']} does not match the claim ({pid})"
                        + (". They differ only by characters that look alike: check the original" if close else ""))
    matched = [n["line_id"] for n in needs
               if v["patient_id"] == pid and all(v[k] == n[k] for k in ("type", "service_code", "service_date"))]
    if needs and not matched and not problems and all(v[k] for k in ("type", "service_code", "service_date")):
        problems.append("No claim line needs this document type, service and date together")
    return {"required": needs, "matched_line_ids": matched, "problems": problems}
