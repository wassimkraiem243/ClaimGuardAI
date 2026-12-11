"""Dynamic payer-policy management: versioning, authorization, audit, rollback, what-if impact.
Every test works on a COPY of data/payer-rules, so the real policies.json is never touched."""
import json
import shutil
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import settings
from app.infrastructure import audit_log as audit
from app.main import app
from app.services import policy_admin, rule_validation

ROOT = Path(__file__).resolve().parents[3]
REAL_RULES = ROOT / "data" / "payer-rules"
DEV_CLAIMS = ROOT / "data" / "evaluation" / "development" / "claims.jsonl"
API = {"x-api-key": "test-api-key"}
ADMIN = {"x-api-key": "admin-test-key"}
REVIEWER = {"x-api-key": "reviewer-test-key"}
KEYS = "reviewer-test-key:demo.reviewer:reviewer,admin-test-key:demo.admin:admin"


@pytest.fixture()
def env(tmp_path, monkeypatch):
    rules = tmp_path / "payer-rules"
    shutil.copytree(REAL_RULES, rules, ignore=shutil.ignore_patterns("policy_history.jsonl"))
    log = tmp_path / "audit.jsonl"
    monkeypatch.setattr(settings, "rules_dir", str(rules))
    monkeypatch.setattr(settings, "audit_log_path", str(log))
    monkeypatch.setattr(settings, "audit_enabled", True)
    monkeypatch.setattr(settings, "api_key", "test-api-key")
    monkeypatch.setattr(settings, "reviewer_keys", KEYS)
    monkeypatch.setenv("REVIEWER_KEYS", KEYS)
    rule_validation.get_policy_store.cache_clear()
    yield {"client": TestClient(app), "rules": rules, "log": log}
    rule_validation.get_policy_store.cache_clear()


def live(env, pid="EDU-PLUS"):
    return json.loads((env["rules"] / "policies.json").read_text(encoding="utf-8"))[pid]


def draft_of(policy, **changes):
    d = {k: v for k, v in policy.items() if k not in ("policy_id", "version")}
    d.update(changes)
    return d


def put(env, policy, base="1.0.0", reason="Tighten the submission window per payer memo", headers=ADMIN, pid="EDU-PLUS"):
    return env["client"].put(f"/v1/policies/{pid}", headers=headers,
                             json={"base_version": base, "reason": reason, "policy": policy})


def plus_claim():
    with DEV_CLAIMS.open(encoding="utf-8") as f:
        return next(c for c in map(json.loads, f) if c["policy_id"] == "EDU-PLUS")


# ---------------------------------------------------------------- read
def test_list_policies(env):
    r = env["client"].get("/v1/policies", headers=API)
    assert r.status_code == 200
    assert {p["policy_id"]: p["version"] for p in r.json()} == {"EDU-BASIC": "1.0.0", "EDU-PLUS": "1.0.0"}


def test_reads_need_api_key(env):
    assert env["client"].get("/v1/policies").status_code == 401


# ---------------------------------------------------------------- authorization
@pytest.mark.parametrize("headers, code", [({}, 401), (API, 401), (REVIEWER, 403)])
def test_only_admin_can_edit(env, headers, code):
    before = (env["rules"] / "policies.json").read_bytes()
    r = put(env, draft_of(live(env), submission_window_days=30), headers=headers)
    assert r.status_code == code
    assert (env["rules"] / "policies.json").read_bytes() == before


# ---------------------------------------------------------------- edit
def test_edit_creates_new_version_used_by_engine_and_audited(env):
    r = put(env, draft_of(live(env), submission_window_days=30))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["policy"]["version"] == "1.1.0"
    assert body["changes"] == ["submission_window_days: 60 → 30"]

    # the engine sees the new version immediately (no restart)
    v = env["client"].post("/v1/validate", headers=API, json={"claim": plus_claim()})
    assert v.status_code == 200
    assert v.json()["run"]["policy_version"] == "1.1.0"

    # audit: one POLICY_CHANGED event, actor from the key (not the body), chain intact
    rows = [json.loads(l) for l in env["log"].read_text(encoding="utf-8").splitlines()]
    changed = [r["event"] for r in rows if r["event"].get("type") == "POLICY_CHANGED"]
    assert len(changed) == 1
    assert changed[0]["actor"] == "demo.admin"
    assert (changed[0]["from_version"], changed[0]["to_version"]) == ("1.0.0", "1.1.0")
    assert changed[0]["after_sha256"] == audit.digest(body["policy"])
    _, n_events = audit.verify(str(env["log"]))  # raises AuditError if the chain is broken
    assert n_events == len(rows)

    hist = env["client"].get("/v1/policies/EDU-PLUS/history", headers=API).json()
    assert [h["version"] for h in hist] == ["1.1.0", "1.0.0"]
    assert hist[0]["is_current"] and hist[0]["reason"].startswith("Tighten")


def test_stale_base_version_is_a_conflict(env):
    assert put(env, draft_of(live(env), submission_window_days=30)).status_code == 200
    r = put(env, draft_of(live(env), submission_window_days=45), base="1.0.0")
    assert r.status_code == 409
    assert live(env)["submission_window_days"] == 30


@pytest.mark.parametrize("change, fragment", [
    ({"currency": "sar"}, "currency"),
    ({"auth_required_services": ["SVC-IMAGE", "SVC-NOPE"]}, "SVC-NOPE"),
    ({"allowed_providers": []}, "at least one provider"),
    ({"allowed_providers": ["EDU-PROV-01", "EDU-PROV-01"]}, "duplicates"),
    ({"max_unit_price": {"SVC-LAB": 0}}, "greater than 0"),
])
def test_invalid_policy_is_rejected_and_nothing_changes(env, change, fragment):
    before = (env["rules"] / "policies.json").read_bytes()
    r = put(env, draft_of(live(env), **change))
    assert r.status_code == 422
    assert fragment in r.text
    assert (env["rules"] / "policies.json").read_bytes() == before


def test_unknown_field_is_rejected(env):
    r = put(env, draft_of(live(env), submision_window_days=10))  # typo must not be silently ignored
    assert r.status_code == 422


def test_reason_is_required(env):
    assert put(env, draft_of(live(env), submission_window_days=30), reason="").status_code == 422


def test_no_op_edit_is_rejected(env):
    r = put(env, draft_of(live(env)))
    assert r.status_code == 422 and "no change" in r.text


def test_audit_failure_restores_policy_file(env, monkeypatch):
    before = (env["rules"] / "policies.json").read_bytes()

    def broken(*a, **k):
        raise audit.AuditError("disk full")
    monkeypatch.setattr(policy_admin.audit, "append", broken)
    r = put(env, draft_of(live(env), submission_window_days=30))
    assert r.status_code == 503
    assert (env["rules"] / "policies.json").read_bytes() == before
    assert rule_validation.get_policy("EDU-PLUS").version == "1.0.0"


# ---------------------------------------------------------------- rollback
def test_rollback_is_a_new_version_with_old_content(env):
    original = live(env)
    assert put(env, draft_of(original, submission_window_days=30)).status_code == 200
    r = env["client"].post("/v1/policies/EDU-PLUS/rollback", headers=ADMIN,
                           json={"base_version": "1.1.0", "target_version": "1.0.0", "reason": "memo withdrawn"})
    assert r.status_code == 200, r.text
    now = live(env)
    assert now["version"] == "1.2.0"
    assert draft_of(now) == draft_of(original)
    hist = env["client"].get("/v1/policies/EDU-PLUS/history", headers=API).json()
    assert [h["action"] for h in hist] == ["rollback", "edit", "baseline"]


# ---------------------------------------------------------------- what-if impact
def test_impact_preview_reports_changes_and_saves_nothing(env):
    before = (env["rules"] / "policies.json").read_bytes()
    r = env["client"].post("/v1/policies/EDU-PLUS/impact", headers=API,
                           json=draft_of(live(env), submission_window_days=5))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["n_claims"] > 0
    assert body["new_failures"] > 0
    assert set(body["by_rule"]) == {"R014"}  # only the window rule depends on this field
    assert all(t["after"] == "FAIL" for t in body["transitions"])
    assert (env["rules"] / "policies.json").read_bytes() == before
    assert not env["log"].exists() or "POLICY_CHANGED" not in env["log"].read_text(encoding="utf-8")


def test_impact_of_identical_policy_is_zero(env):
    r = env["client"].post("/v1/policies/EDU-PLUS/impact", headers=API, json=draft_of(live(env)))
    assert r.json()["n_claims_changed"] == 0


def test_impact_removing_provider_fails_only_their_claims(env):
    p = live(env)
    r = env["client"].post("/v1/policies/EDU-PLUS/impact", headers=API,
                           json=draft_of(p, allowed_providers=[x for x in p["allowed_providers"] if x != "EDU-PROV-03"]))
    body = r.json()
    assert set(body["by_rule"]) == {"R005"}
    assert body["new_failures"] == body["n_claims_changed"] > 0


def test_service_catalogue_endpoint(env):
    r = env["client"].get("/v1/services", headers=API)
    assert r.status_code == 200
    assert "SVC-IMAGE" in r.json() and r.json() == sorted(r.json())


def test_baseline_entry_has_no_edit_time(env):
    assert put(env, draft_of(live(env), submission_window_days=30)).status_code == 200
    hist = env["client"].get("/v1/policies/EDU-PLUS/history", headers=API).json()
    assert hist[-1]["action"] == "baseline" and hist[-1]["changed_at"] is None
