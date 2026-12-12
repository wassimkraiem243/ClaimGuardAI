"""Dynamic payer-policy management: versioned edits, rollback, history and what-if impact.

Design rules
- A policy is never edited in place. Every save (including a rollback) creates a NEW version, so audit
  entries that recorded `policy_version` keep pointing at the exact rules that produced their findings.
- Saves are optimistic: the caller names the version it edited (`base_version`); a stale one is a conflict.
- Every save writes a POLICY_CHANGED event to the hash-chained audit log (actor from the authenticated key,
  mandatory reason). If the audit write fails, the policy file is restored: no unaudited policy change.
- The live policies stay in `policies.json` (the engine and the ruleset fingerprint read it). Full history is
  kept in `policy_history.jsonl` beside it; `*.jsonl` is outside the fingerprint glob (`*.json`).
"""
from __future__ import annotations

import json
import os
import re
import threading
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional, Union

from pydantic import BaseModel, ConfigDict, Field

from app.config import settings
from app.infrastructure import audit_log as audit
from app.infrastructure.rule_engine import audit_hook
from app.infrastructure.rule_engine.core.engine import IngestionError, evaluate_claim
from app.infrastructure.rule_engine.domain.policy import Policy
from app.services import rule_validation

_LOCK = threading.Lock()  # one writer per process; the dev server runs a single process
REPO_ROOT = Path(__file__).resolve().parents[4]
IMPACT_CLAIMS = REPO_ROOT / "data" / "evaluation" / "development" / "claims.jsonl"
MAX_CHANGES_LOGGED = 40


class PolicyConflict(Exception):
    """The caller edited a version that is no longer live."""


class PolicyNotFound(Exception):
    pass


class PolicyDraft(BaseModel):
    """Editable fields. `policy_id` and `version` are owned by the server. Unknown fields are refused
    (a typo like `submision_window_days` must not be silently ignored)."""
    model_config = ConfigDict(extra="forbid")

    payer_id: str = Field(min_length=1, max_length=64)
    currency: str
    submission_window_days: int = Field(ge=1, le=365)
    allowed_providers: list[str]
    auth_required_services: list[str]
    required_documents: dict[str, str]
    max_unit_price: dict[str, Union[int, float]]
    max_quantity_per_line: dict[str, int]


class PolicyUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    base_version: str
    reason: str = Field(min_length=5, max_length=500)
    policy: PolicyDraft


class PolicyRollback(BaseModel):
    model_config = ConfigDict(extra="forbid")
    base_version: str
    target_version: str
    reason: str = Field(min_length=5, max_length=500)


_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")


def check_draft(draft: PolicyDraft) -> list[str]:
    """Semantic checks the type system cannot express. Returns human-readable errors (empty = valid)."""
    errors: list[str] = []
    catalogue = rule_validation.get_policy_store().services
    if not re.fullmatch(r"[A-Z]{3}", draft.currency):
        errors.append("currency must be a 3-letter upper-case code (e.g. SAR)")
    if not draft.allowed_providers:
        errors.append("allowed_providers must list at least one provider")
    for name, items in (("allowed_providers", draft.allowed_providers),
                        ("auth_required_services", draft.auth_required_services)):
        dupes = sorted(k for k, n in Counter(items).items() if n > 1)
        if dupes:
            errors.append(f"{name} has duplicates: {', '.join(dupes)}")
        bad = [i for i in items if not _ID.fullmatch(i)]
        if bad:
            errors.append(f"{name} has invalid identifiers: {', '.join(map(repr, bad[:5]))}")
    service_refs = {
        "auth_required_services": draft.auth_required_services,
        "required_documents": list(draft.required_documents),
        "max_unit_price": list(draft.max_unit_price),
        "max_quantity_per_line": list(draft.max_quantity_per_line),
    }
    for name, codes in service_refs.items():
        unknown = sorted(c for c in codes if c not in catalogue)
        if unknown:
            errors.append(f"{name} references codes missing from the service catalogue: {', '.join(unknown)}")
    for code, doc_type in draft.required_documents.items():
        if not _ID.fullmatch(doc_type):
            errors.append(f"required_documents[{code}] must be a document type identifier")
    for code, price in draft.max_unit_price.items():
        if not price > 0:
            errors.append(f"max_unit_price[{code}] must be greater than 0")
    for code, qty in draft.max_quantity_per_line.items():
        if qty < 1:
            errors.append(f"max_quantity_per_line[{code}] must be at least 1")
    return errors


# ---------------------------------------------------------------- files
def _rules_dir() -> Path:
    return settings.resolved_rules_dir()


def _policies_path() -> Path:
    return _rules_dir() / "policies.json"


def _history_path() -> Path:
    return _rules_dir() / "policy_history.jsonl"


def _read_policies() -> dict[str, dict]:
    return json.loads(_policies_path().read_text(encoding="utf-8"))


def _atomic_write(path: Path, data: bytes) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    with open(tmp, "wb") as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def _read_history() -> list[dict]:
    p = _history_path()
    if not p.exists():
        return []
    return [json.loads(line) for line in p.read_text(encoding="utf-8").splitlines() if line.strip()]


def _append_history(entries: list[dict]) -> None:
    with open(_history_path(), "a", encoding="utf-8") as f:
        for e in entries:
            f.write(json.dumps(e, ensure_ascii=False) + "\n")
        f.flush()
        os.fsync(f.fileno())


def _refresh_caches() -> None:
    """Everything that read policies.json must see the new file (engine store AND audit fingerprint)."""
    rule_validation.get_policy_store.cache_clear()
    audit_hook._fingerprint.cache_clear()


# ---------------------------------------------------------------- versions
def bump_minor(version: str) -> str:
    m = re.fullmatch(r"(\d+)\.(\d+)\.(\d+)", version)
    if not m:
        raise ValueError(f"policy version is not semver: {version!r}")
    return f"{m[1]}.{int(m[2]) + 1}.0"


def diff_policies(before: dict, after: dict) -> list[str]:
    """Short, human-readable field changes (fits the audit log's string limits)."""
    out: list[str] = []
    for key in sorted(set(before) | set(after)):
        if key in ("version", "policy_id"):
            continue
        a, b = before.get(key), after.get(key)
        if a == b:
            continue
        if isinstance(a, list) and isinstance(b, list):
            added, removed = sorted(set(b) - set(a)), sorted(set(a) - set(b))
            if added:
                out.append(f"{key}: +{', +'.join(added)}")
            if removed:
                out.append(f"{key}: -{', -'.join(removed)}")
        elif isinstance(a, dict) and isinstance(b, dict):
            for k in sorted(set(a) | set(b)):
                if a.get(k) != b.get(k):
                    out.append(f"{key}[{k}]: {a.get(k, '∅')} → {b.get(k, '∅')}")
        else:
            out.append(f"{key}: {a} → {b}")
    return [c[:200] for c in out]


def _history_entry(policy: dict, previous_version: Optional[str], actor: str, reason: str, action: str) -> dict:
    return {
        "policy_id": policy["policy_id"], "version": policy["version"], "previous_version": previous_version,
        "action": action, "actor": actor, "reason": reason,
        "changed_at": datetime.now(timezone.utc).isoformat(),
        "policy_sha256": audit.digest(policy), "policy": policy,
    }


# ---------------------------------------------------------------- queries
def list_policies() -> list[dict]:
    hist = _read_history()
    out = []
    for pid, p in sorted(_read_policies().items()):
        entries = [h for h in hist if h["policy_id"] == pid]
        out.append({
            "policy_id": pid, "version": p["version"], "payer_id": p["payer_id"], "currency": p["currency"],
            "n_providers": len(p["allowed_providers"]),
            "updated_at": entries[-1]["changed_at"] if entries else None,
            "n_versions": max(len(entries), 1),
        })
    return out


def history(policy_id: str) -> list[dict]:
    current = _read_policies().get(policy_id)
    if current is None:
        raise PolicyNotFound(policy_id)
    entries = [h for h in _read_history() if h["policy_id"] == policy_id]
    if not entries:  # never edited: the file version is the baseline
        entries = [_history_entry(current, None, "system", "baseline from policies.json", "baseline")
                   | {"changed_at": None}]
    rows = []
    for i, e in enumerate(entries):
        prev = entries[i - 1]["policy"] if i else None
        rows.append({k: v for k, v in e.items() if k != "policy"}
                    | {"changes": diff_policies(prev, e["policy"]) if prev else [],
                       "is_current": e["version"] == current["version"]})
    return list(reversed(rows))  # newest first


def get_version(policy_id: str, version: str) -> dict:
    for e in _read_history():
        if e["policy_id"] == policy_id and e["version"] == version:
            return e["policy"]
    current = _read_policies().get(policy_id)
    if current is not None and current["version"] == version:
        return current
    raise PolicyNotFound(f"{policy_id}@{version}")


# ---------------------------------------------------------------- writes
def _save(policy_id: str, base_version: str, new_body: dict, actor: str, reason: str, action: str) -> dict:
    with _LOCK:
        path = _policies_path()
        original_bytes = path.read_bytes()
        policies = json.loads(original_bytes)
        current = policies.get(policy_id)
        if current is None:
            raise PolicyNotFound(policy_id)
        if current["version"] != base_version:
            raise PolicyConflict(f"policy {policy_id} is at version {current['version']}, not {base_version}")
        new_policy = {"policy_id": policy_id, "version": bump_minor(current["version"]), **new_body}
        Policy.model_validate(new_policy)  # the engine's own model must accept it
        changes = diff_policies(current, new_policy)
        if not changes:
            raise ValueError("no change: the submitted policy equals the live version")

        policies[policy_id] = new_policy
        _atomic_write(path, (json.dumps(policies, indent=2, ensure_ascii=False) + "\n").encode("utf-8"))
        try:
            if settings.audit_enabled:
                audit.append(str(settings.resolved_audit_log()), [{
                    "type": "POLICY_CHANGED", "policy_id": policy_id, "action": action,
                    "from_version": current["version"], "to_version": new_policy["version"],
                    "actor": actor, "reason": reason,
                    "before_sha256": audit.digest(current), "after_sha256": audit.digest(new_policy),
                    "changes": changes[:MAX_CHANGES_LOGGED], "n_changes": len(changes),
                }])
        except Exception:
            _atomic_write(path, original_bytes)  # no unaudited policy change
            _refresh_caches()
            raise
        entries = []
        if not any(h["policy_id"] == policy_id for h in _read_history()):
            # The baseline predates the editor: it has no edit time of its own.
            entries.append(_history_entry(current, None, "system", "baseline from policies.json", "baseline")
                           | {"changed_at": None})
        entries.append(_history_entry(new_policy, current["version"], actor, reason, action))
        _append_history(entries)
        _refresh_caches()
        return {"policy": new_policy, "changes": changes}


def update_policy(policy_id: str, body: PolicyUpdate, actor: str) -> dict:
    errors = check_draft(body.policy)
    if errors:
        raise ValueError("; ".join(errors))
    return _save(policy_id, body.base_version, body.policy.model_dump(), actor, body.reason.strip(), "edit")


def rollback_policy(policy_id: str, body: PolicyRollback, actor: str) -> dict:
    target = get_version(policy_id, body.target_version)
    draft = PolicyDraft.model_validate({k: v for k, v in target.items() if k not in ("policy_id", "version")})
    reason = f"rollback to {body.target_version}: {body.reason.strip()}"[:500]
    return _save(policy_id, body.base_version, draft.model_dump(), actor, reason, "rollback")


# ---------------------------------------------------------------- what-if
def impact(policy_id: str, draft: PolicyDraft, sample: int = 12) -> dict[str, Any]:
    """Re-run every development claim on this policy with the live policy and with the draft,
    and report which findings would change. Read-only: no audit entries, nothing saved."""
    store = rule_validation.get_policy_store()
    current = store.get(policy_id)
    if current is None:
        raise PolicyNotFound(policy_id)
    errors = check_draft(draft)
    proposed = Policy.model_validate({"policy_id": policy_id, "version": "draft", **draft.model_dump()})
    claims = [json.loads(l) for l in IMPACT_CLAIMS.read_text(encoding="utf-8").splitlines() if l.strip()]
    claims = [c for c in claims if c.get("policy_id") == policy_id]

    transitions: Counter = Counter()
    by_rule: Counter = Counter()
    changed_claims: list[dict] = []
    new_fail = cleared_fail = 0
    for c in claims:
        try:
            before = {r.rule_id: r.status for r in evaluate_claim(c, store)}
            after = {r.rule_id: r for r in evaluate_claim(c, store, policy_override=proposed)}
        except IngestionError:
            continue
        diffs = []
        for rid, r in after.items():
            a, b = str(getattr(before[rid], "value", before[rid])), str(getattr(r.status, "value", r.status))
            if a != b:
                transitions[(rid, a, b)] += 1
                by_rule[rid] += 1
                new_fail += b == "FAIL"
                cleared_fail += a == "FAIL"
                diffs.append({"rule_id": rid, "before": a, "after": b, "explanation": r.explanation})
        if diffs:
            changed_claims.append({"claim_id": c["claim_id"], "changes": diffs})
    return {
        "policy_id": policy_id, "live_version": current.version,
        "validation_errors": errors,
        "n_claims": len(claims), "n_claims_changed": len(changed_claims),
        "new_failures": new_fail, "cleared_failures": cleared_fail,
        "by_rule": dict(sorted(by_rule.items())),
        "transitions": [{"rule_id": r, "before": a, "after": b, "count": n}
                        for (r, a, b), n in sorted(transitions.items())],
        "sample": changed_claims[:sample],
        "dataset": "data/evaluation/development (synthetic)",
    }
