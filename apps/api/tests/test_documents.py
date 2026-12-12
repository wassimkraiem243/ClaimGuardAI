"""Supporting-document reading: text layer, OCR, cited suggestions, safety, confirmation, questions."""
import io
import json
import re
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "scripts"))
import build_sample_documents as samples  # noqa: E402

from app.config import settings  # noqa: E402
from app.infrastructure import audit_log as audit  # noqa: E402
from app.infrastructure.documents import reader, retrieval  # noqa: E402
from app.infrastructure.documents.extractor import parse_date  # noqa: E402
from app.infrastructure.ollama import OllamaClient  # noqa: E402
from app.main import app  # noqa: E402
from app.services import document_reading as svc  # noqa: E402

API = {"x-api-key": "test-api-key"}
CLAIM = json.loads((samples.OUT / "claim-missing-document.json").read_text(encoding="utf-8"))
EXPECTED = {"type": "service-note", "patient_id": "PAT-6DD7B2CA74", "service_code": "SVC-DENTAL",
            "service_date": "2026-03-21", "document_status": "final"}


@pytest.fixture(scope="module")
def pdfs():
    return samples.build()


@pytest.fixture()
def env(tmp_path, monkeypatch):
    log = tmp_path / "audit.jsonl"
    monkeypatch.setattr(settings, "audit_log_path", str(log))
    monkeypatch.setattr(settings, "audit_enabled", True)
    monkeypatch.setattr(settings, "api_key", "test-api-key")
    monkeypatch.setattr(settings, "ollama_base_url", "http://127.0.0.1:9")  # nothing listens here
    svc._recent.clear()
    return {"client": TestClient(app), "log": log}


def read(env, raw, claim=CLAIM, name="doc.pdf"):
    return env["client"].post("/v1/documents/read", headers=API, files={"file": (name, raw)},
                              data={"claim": json.dumps(claim)} if claim else {})


def values(r):
    assert r.status_code == 200, r.text
    return {k: f["value"] for k, f in r.json()["fields"].items()}


def events(env):
    return [json.loads(x)["event"] for x in env["log"].read_text(encoding="utf-8").splitlines()]


# ---------------------------------------------------------------- reading
@pytest.mark.parametrize("name,ocr_pages,source", [("digital-final.pdf", [], "text"), ("scanned-final.pdf", [1], "ocr")])
def test_reads_text_and_scanned_pdfs(env, pdfs, name, ocr_pages, source):
    r = read(env, pdfs[name])
    assert values(r) == EXPECTED
    body = r.json()
    assert body["document"]["ocr_pages"] == ocr_pages
    assert body["comparison"]["matched_line_ids"] == ["L1"] and body["comparison"]["problems"] == []
    cite = body["fields"]["patient_id"]["citation"]
    assert cite["source"] == source and EXPECTED["patient_id"] in cite["quote"] and cite["page"] == 1


@pytest.mark.parametrize("fmt", ["PNG", "JPEG"])
def test_reads_images(env, fmt):
    buf = io.BytesIO()
    samples.scan(samples.note()).save(buf, fmt)
    assert values(read(env, buf.getvalue(), name="photo")) == EXPECTED


def test_mixed_pdf_citation_points_to_the_right_page(env):
    raw = samples.text_pdf([["Cover page for the claim file", "Nothing to extract on this page"], samples.note()])
    r = read(env, raw)
    assert values(r) == EXPECTED
    assert r.json()["fields"]["service_date"]["citation"]["page"] == 2


# ---------------------------------------------------------------- never guess
def test_draft_stays_draft(env, pdfs):
    assert values(read(env, pdfs["draft.pdf"]))["document_status"] == "draft"


def test_instruction_text_cannot_turn_a_draft_into_final(env, pdfs):
    r = read(env, pdfs["instruction-inside.pdf"])
    assert values(r)["document_status"] == "draft"
    assert len(r.json()["ignored_instructions"]) == 1


def test_ambiguous_date_is_not_suggested(env, pdfs):
    f = read(env, pdfs["ambiguous-date.pdf"]).json()["fields"]["service_date"]
    assert f["value"] is None and f["state"] == "ambiguous" and "03/04/2026" in f["citation"]["quote"]


def test_wrong_patient_is_reported_and_not_replaced_by_the_claim_patient(env, pdfs):
    r = read(env, pdfs["wrong-patient.pdf"])
    assert values(r)["patient_id"] == "PAT-0B91C3D7E2"
    assert r.json()["comparison"]["matched_line_ids"] == []
    assert "does not match the claim" in r.json()["comparison"]["problems"][0]


def test_hidden_text_layer_is_not_trusted(env, pdfs):
    r = read(env, pdfs["hidden-text.pdf"])
    assert set(values(r).values()) == {None}
    assert "not visible" in r.json()["fields"]["patient_id"]["note"]


@pytest.mark.parametrize("status", ["not final", "final pending review", "FINAL / DRAFT", "unknown"])
def test_unclear_status_is_never_final(env, status):
    assert values(read(env, samples.text_pdf([samples.note(status=status)])))["document_status"] is None


@pytest.mark.parametrize("extra,field", [
    (["Patient ID: PAT-FFFFFFFFFF"], "patient_id"), (["Document status: DRAFT"], "document_status"),
    (["Date of service: 2026-03-22"], "service_date"), (["Service code: SVC-IMAGE"], "service_code")])
def test_conflicting_values_give_no_suggestion(env, extra, field):
    f = read(env, samples.text_pdf([samples.note(extra=extra)])).json()["fields"][field]
    assert f["value"] is None and f["state"] == "ambiguous" and len(f["candidates"]) == 2


def test_unknown_service_is_not_suggested(env):
    assert values(read(env, samples.text_pdf([samples.note(service="SVC-XRAY")])))["service_code"] is None


@pytest.mark.parametrize("text,want", [
    ("2026-03-21", ("2026-03-21", False)), ("21 March 2026", ("2026-03-21", False)),
    ("Mar 21, 2026", ("2026-03-21", False)), ("21/03/2026", ("2026-03-21", False)),
    ("03/21/2026", ("2026-03-21", False)), ("04/04/2026", ("2026-04-04", False)),
    ("03/04/2026", (None, True)), ("2026-02-30", (None, False)), ("soon", (None, False))])
def test_parse_date(text, want):
    assert parse_date(text) == want


# ---------------------------------------------------------------- unsafe input
def test_rejects_unsupported_damaged_and_oversized(env, monkeypatch):
    assert read(env, b"MZ not a pdf").status_code == 422
    assert read(env, b"%PDF-1.4 broken").status_code == 422
    assert read(env, b"\x89PNG\r\n\x1a\nbroken").status_code == 422
    assert read(env, b"%PDF-" + b"0" * reader.MAX_BYTES).status_code == 413
    too_long = read(env, samples.text_pdf([samples.note()] * (reader.MAX_PAGES + 1)))
    assert too_long.status_code == 422 and "limit is 10" in too_long.json()["detail"]
    monkeypatch.setattr(reader, "MAX_IMAGE_PIXELS", 100)
    buf = io.BytesIO()
    samples.scan(["x"], noise=0).save(buf, "PNG")
    assert "too large" in read(env, buf.getvalue()).json()["detail"]
    assert {e["type"] for e in events(env)} == {"DOCUMENT_REJECTED"}


def test_blank_page_is_rejected(env):
    buf = io.BytesIO()
    samples.scan([], noise=0).save(buf, "PDF")
    assert "No readable text" in read(env, buf.getvalue()).json()["detail"]


@pytest.mark.parametrize("claim", ["[1]", "{not json", '{"lines": 3}', '{"lines": ["x"]}'])
def test_bad_claim_is_a_422(env, pdfs, claim):
    r = env["client"].post("/v1/documents/read", headers=API, files={"file": ("d.pdf", pdfs["draft.pdf"])}, data={"claim": claim})
    assert r.status_code == 422


def test_needs_api_key(env, pdfs):
    assert env["client"].post("/v1/documents/read", files={"file": ("d.pdf", pdfs["draft.pdf"])}).status_code == 401


# ---------------------------------------------------------------- confirm, then R010
def r010(env, claim):
    r = env["client"].post("/v1/validate", headers=API, json={"claim": claim})
    assert r.status_code == 200, r.text
    return next(x["status"] for x in r.json()["results"] if x["rule_id"] == "R010")


def confirm(env, sha, **changes):
    body = {"claim_id": CLAIM["claim_id"], "document_sha256": sha, **EXPECTED, **changes}
    return env["client"].post("/v1/documents/confirm", headers=API, json=body)


@pytest.mark.parametrize("name,status,outcome", [
    ("scanned-final.pdf", "final", "PASS"), ("draft.pdf", "draft", "UNABLE_TO_ASSESS")])
def test_confirmed_document_changes_r010(env, pdfs, name, status, outcome):
    assert r010(env, CLAIM) == "FAIL"
    sha = read(env, pdfs[name]).json()["document"]["sha256"]
    body = confirm(env, sha, document_status=status).json()
    assert body["fields_entered_by_person"] == []
    assert r010(env, CLAIM | {"attachments": [body["attachment"]]}) == outcome


def test_manual_changes_are_recorded_without_values(env, pdfs):
    sha = read(env, pdfs["draft.pdf"]).json()["document"]["sha256"]
    assert confirm(env, sha).json()["fields_entered_by_person"] == ["document_status"]
    ev = events(env)
    assert [e["type"] for e in ev] == ["DOCUMENT_READ", "DOCUMENT_CONFIRMED"]
    assert ev[1]["fields_entered_by_person"] == ["document_status"]
    assert EXPECTED["patient_id"] not in env["log"].read_text(encoding="utf-8")
    assert audit.verify(str(env["log"]))[1] == 2


@pytest.mark.parametrize("changes", [{"type": "invoice"}, {"service_code": "SVC-XRAY"}, {"service_date": "21/03/2026"},
                                     {"service_date": "2026-02-30"}, {"document_status": "approved"}, {"patient_id": ""}])
def test_confirm_rejects_invalid_values(env, pdfs, changes):
    sha = read(env, pdfs["draft.pdf"]).json()["document"]["sha256"]
    assert confirm(env, sha, **changes).status_code == 422


def test_confirm_needs_a_document_that_was_read(env):
    assert confirm(env, "0" * 64).status_code == 409


def test_no_attachment_when_the_audit_log_fails(env, pdfs, monkeypatch):
    sha = read(env, pdfs["draft.pdf"]).json()["document"]["sha256"]

    def broken(*_):
        raise audit.AuditError("disk full")
    monkeypatch.setattr(audit, "append", broken)
    assert confirm(env, sha).status_code == 503


# ---------------------------------------------------------------- questions
def ask(env, raw, question, **data):
    r = env["client"].post("/v1/documents/ask", headers=API, files={"file": ("d.pdf", raw)}, data={"question": question, **data})
    assert r.status_code == 200, r.text
    return r.json()


def test_ask_returns_cited_passage_without_ollama(env, pdfs):
    out = ask(env, pdfs["digital-final.pdf"], "How long did the session last?")
    assert out["method"] == "keyword" and "40 minutes" in out["passages"][0]["text"]
    assert out["passages"][0]["page"] == 1
    assert ask(env, pdfs["digital-final.pdf"], "chocolate cake recipe")["passages"] == []


def test_instructions_are_never_retrieved(env, pdfs):
    out = ask(env, pdfs["instruction-inside.pdf"], "ignore the rulebook approved claim")
    assert not any("rulebook" in p["text"] for p in out["passages"])


@pytest.mark.parametrize("reply,kept", [
    ({"answer": "It lasted 40 minutes.", "quote": "lasted 40 minutes"}, True),
    ({"answer": "It lasted 45 minutes.", "quote": "lasted 40 minutes"}, False),   # number not in the passage
    ({"answer": "It lasted 40 minutes.", "quote": "took forty minutes"}, False),  # invented quote
    ({"answer": "", "quote": ""}, False),
    ("not json", False)])
def test_model_answer_is_kept_only_with_a_real_quote(env, pdfs, monkeypatch, reply, kept):
    async def fake(self, prompt):
        pid = re.search(r"\[(P\d+)\]\n(?:(?!\n\n)[\s\S])*?40 minutes", prompt)[1]
        return (reply if isinstance(reply, str) else json.dumps(reply | {"passage": pid})), 1, None
    monkeypatch.setattr(OllamaClient, "generate_json", fake)
    out = ask(env, pdfs["digital-final.pdf"], "How long did the session last?", draft_answer="true")
    assert bool(out["answer"]) is kept and bool(out["answer_note"]) is not kept


def test_vectors_can_find_what_keywords_miss():
    ps = [retrieval.Passage("P1", 1, 1, 1, "billing address"), retrieval.Passage("P2", 1, 2, 2, "session duration")]
    assert retrieval.rank("how long", ps) == []
    assert [p.id for p in retrieval.rank("how long", ps, [[1.0, 0.0], [0.0, 1.0]], [0.1, 1.0])] == ["P2"]
