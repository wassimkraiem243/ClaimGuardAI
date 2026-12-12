"""The same claim must get the same answers as FHIR and as JSONL, and FHIR gaps must never be filled with guesses."""
import copy
import json
from pathlib import Path

import pytest

from app.infrastructure.parsers.pack_fhir_parser import bundle_to_envelope
from app.infrastructure.rule_engine.core.engine import evaluate_claim
from app.services.rule_validation import get_policy_store

DEV = Path(__file__).resolve().parents[3] / "data" / "evaluation" / "development"


def _rows(name):
    path = DEV / name
    if not path.exists():
        pytest.skip(f"{name} missing")
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


@pytest.fixture(scope="module")
def claims():
    return {c["claim_id"]: c for c in _rows("claims.jsonl")}


@pytest.fixture(scope="module")
def bundles():
    return {next(r["id"] for r in _resources(b, "Claim")): b for b in _rows("fhir_bundles.jsonl")}


def _resources(bundle, kind):
    return [e["resource"] for e in bundle["entry"] if e["resource"]["resourceType"] == kind]


def _statuses(envelope):
    return {r.rule_id: str(getattr(r.status, "value", r.status))
            for r in evaluate_claim(envelope, get_policy_store())}


def test_every_development_claim_gets_the_same_answers_as_jsonl(claims, bundles):
    assert len(bundles) == len(claims) == 400
    wrong = []
    for cid, bundle in bundles.items():
        expected, got = _statuses(claims[cid]), _statuses(bundle_to_envelope(bundle)[0])
        # The bundles name an authorization but carry none of its details, so R009 cannot be decided from them.
        if expected["R009"] in ("PASS", "FAIL"):
            expected["R009"] = "UNABLE_TO_ASSESS"
        wrong += [(cid, rule, expected[rule], got[rule]) for rule in expected if got[rule] != expected[rule]]
    assert wrong == []


def test_converted_fields_match_the_original_claim(claims, bundles):
    for cid, bundle in bundles.items():
        env, want = bundle_to_envelope(bundle)[0], claims[cid]
        for key in ("invoice_number", "patient_id", "member_id", "provider_id", "payer_id", "policy_id",
                    "diagnosis_code", "submission_date", "currency", "total_amount", "coverage", "lines"):
            assert env[key] == want[key], (cid, key)
        assert env["attachments"] == want["attachments"], cid
        assert ({a["authorization_id"] for a in env["authorizations"]}
                >= {a["authorization_id"] for a in want["authorizations"]}), cid


@pytest.fixture()
def rich(bundles):
    """A bundle with an authorization and a document, safe to modify."""
    return copy.deepcopy(next(b for b in bundles.values()
                              if _resources(b, "DocumentReference")
                              and _resources(b, "Claim")[0]["insurance"][0].get("preAuthRef")))


def test_authorization_details_are_never_invented(rich):
    for auth in bundle_to_envelope(rich)[0]["authorizations"]:
        assert auth["authorization_id"]
        assert {v for k, v in auth.items() if k != "authorization_id"} == {None}


def test_missing_currency_and_policy_stay_missing(rich):
    del _resources(rich, "Claim")[0]["total"]["currency"]
    del _resources(rich, "Coverage")[0]["class"]
    env, warnings = bundle_to_envelope(rich)
    assert env["currency"] is None and env["policy_id"] is None
    assert any("currency" in w for w in warnings) and any("policy_id" in w for w in warnings)
    assert _statuses(env)["R015"] == "UNABLE_TO_ASSESS"


def test_missing_member_on_patient_is_not_copied_from_coverage(rich):
    _resources(rich, "Patient")[0].pop("identifier", None)
    env, _ = bundle_to_envelope(rich)
    assert env["member_id"] is None and env["coverage"]["member_id"]
    assert _statuses(env)["R001"] == "FAIL"


def test_coverage_of_another_patient_is_detected(rich):
    _resources(rich, "Coverage")[0]["beneficiary"] = {"reference": "Patient/SOMEONE-ELSE"}
    assert _statuses(bundle_to_envelope(rich)[0])["R004"] == "FAIL"


def test_document_of_another_patient_does_not_count(rich):
    for doc in _resources(rich, "DocumentReference"):
        doc["subject"] = {"reference": "Patient/SOMEONE-ELSE"}
    env, _ = bundle_to_envelope(rich)
    assert {a["patient_id"] for a in env["attachments"]} == {"SOMEONE-ELSE"}


def test_document_without_a_service_code_is_not_assigned_to_a_line(rich):
    for doc in _resources(rich, "DocumentReference"):
        doc["description"] = "Supporting record"
    env, warnings = bundle_to_envelope(rich)
    assert {a["service_code"] for a in env["attachments"]} == {None}
    assert any("service" in w for w in warnings)


def test_claim_level_authorization_applies_only_when_no_line_names_one(rich):
    claim = _resources(rich, "Claim")[0]
    claim["insurance"][0]["preAuthRef"] = ["AUTH-CLAIM"]
    for item in claim["item"]:
        item.pop("extension", None)
    assert {l["authorization_id"] for l in bundle_to_envelope(rich)[0]["lines"]} == {"AUTH-CLAIM"}
    claim["insurance"][0]["preAuthRef"] = ["AUTH-1", "AUTH-2"]  # which line uses which? unknown
    env, warnings = bundle_to_envelope(rich)
    assert {l["authorization_id"] for l in env["lines"]} == {None}
    assert any("preAuthRef" in w for w in warnings)
