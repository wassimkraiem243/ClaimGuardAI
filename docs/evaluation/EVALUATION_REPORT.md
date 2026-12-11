# Evaluation report — ClaimGuard AI (Phase 2)

_Generated 2026-12-11 by `apps/api/scripts/make_eval_report.py`. All numbers are computed, not typed._

## 1. Reproducibility

- Commit: `e7cad43`
- Ruleset fingerprint (sha256 of rule files, first 16): `f2c3622f403ec4e4`
- Command: `cd apps/api && python scripts/make_eval_report.py`
- Rulebook: fictional teaching rulebook v1.0.0 (04_Rulebook); metrics follow 07_Evaluation_and_Acceptance.

## 2. Data discipline (declaration)

- `development` (400 claims): used to build and tune the rule engine. **Perfect scores on it are expected and are not evidence of generalisation.**
- `validation` (50 claims): an evenly spaced **subset of `development`**, not held out. It is a smoke test of the pipeline, not a generalisation measurement, and is reported only for continuity with earlier versions.
- `adversarial` (built by `scripts/build_adversarial_split.py`): boundary and edge-case claims targeting traps named in the rulebook (inclusive limits, ROUND_HALF_UP, null vs empty, case-sensitive IDs, aggregate authorization quantity, untrusted attachment text, missing policy). **Labels are hand-derived from `data/payer-rules/rules.json`; the builder does not import the engine.** This is the split that tests whether the engine follows the specification beyond the data it was tuned on.
- Every engine or label change caused by the adversarial split is listed in section 6.
- The challenge's held-out inputs/labels were never available to the team.

## 3. Summary

| Split | Claims | Pairs | Macro F1 | Issue P | Issue R | Issue F1 | False-alarm | Status acc. | Claim exact | p50 / p95 ms |
|---|---|---|---|---|---|---|---|---|---|---|
| adversarial | 66 | 990 | 1.000 | 1.000 | 1.000 | 1.000 | 0.000 | 1.000 | 66/66 | 0.31 / 0.61 |
| development | 400 | 6000 | 1.000 | 1.000 | 1.000 | 1.000 | 0.000 | 1.000 | 400/400 | 0.50 / 0.92 |
| validation | 50 | 750 | 0.933 | 1.000 | 1.000 | 1.000 | 0.000 | 1.000 | 50/50 | 0.35 / 0.60 |

Metric definitions: issue = FAIL status at claim-rule level; undefined precision/recall is `null` (never 100%); an undefined per-rule F1 counts as 0 in the macro average. False-alarm rate = predicted FAIL among pairs whose expected status is not FAIL.

## 4. Split `adversarial`

Missing pairs: 0 · extra pairs: 0 · false abstentions: 0 · missed abstentions: 0

| Rule | TP | FP | FN | Precision | Recall | F1 | Status acc. | Evidence mismatch |
|---|---|---|---|---|---|---|---|---|
| R001 | 5 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R002 | 1 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R003 | 3 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R004 | 2 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R005 | 2 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R006 | 2 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R007 | 1 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R008 | 1 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R009 | 7 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R010 | 4 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R011 | 2 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R012 | 2 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R013 | 5 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R014 | 2 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R015 | 3 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |

Confusion (expected → predicted):

| Expected | Predicted | Count |
|---|---|---|
| FAIL | FAIL | 42 |
| NOT_APPLICABLE | NOT_APPLICABLE | 138 |
| PASS | PASS | 763 |
| UNABLE_TO_ASSESS | UNABLE_TO_ASSESS | 47 |

Accuracy on the pairs each case was designed to test (`targeted`), by case tag:

| Tag | Correct / targeted pairs |
|---|---|
| ambiguity | 7/7 |
| boundary | 115/115 |
| independence | 3/3 |
| security | 3/3 |

`ambiguity` cases follow the literal rulebook reading; a disagreement there is a policy question, not necessarily a bug.

Remaining disagreements: none.

## 4. Split `development`

Missing pairs: 0 · extra pairs: 0 · false abstentions: 0 · missed abstentions: 0

| Rule | TP | FP | FN | Precision | Recall | F1 | Status acc. | Evidence mismatch |
|---|---|---|---|---|---|---|---|---|
| R001 | 36 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R002 | 11 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R003 | 28 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R004 | 28 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R005 | 26 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R006 | 24 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R007 | 23 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R008 | 11 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R009 | 15 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R010 | 15 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R011 | 10 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R012 | 23 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R013 | 30 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R014 | 20 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R015 | 19 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |

Confusion (expected → predicted):

| Expected | Predicted | Count |
|---|---|---|
| FAIL | FAIL | 319 |
| NOT_APPLICABLE | NOT_APPLICABLE | 487 |
| PASS | PASS | 5014 |
| UNABLE_TO_ASSESS | UNABLE_TO_ASSESS | 180 |

## 4. Split `validation`

Missing pairs: 0 · extra pairs: 0 · false abstentions: 0 · missed abstentions: 0

| Rule | TP | FP | FN | Precision | Recall | F1 | Status acc. | Evidence mismatch |
|---|---|---|---|---|---|---|---|---|
| R001 | 6 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R002 | 1 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R003 | 3 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R004 | 4 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R005 | 3 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R006 | 8 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R007 | 4 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R008 | 1 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R009 | 0 | 0 | 0 | null | null | null | 1.000 | 0 |
| R010 | 3 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R011 | 2 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R012 | 3 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R013 | 5 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R014 | 3 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |
| R015 | 1 | 0 | 0 | 1.000 | 1.000 | 1.000 | 1.000 | 0 |

Confusion (expected → predicted):

| Expected | Predicted | Count |
|---|---|---|
| FAIL | FAIL | 47 |
| NOT_APPLICABLE | NOT_APPLICABLE | 75 |
| PASS | PASS | 600 |
| UNABLE_TO_ASSESS | UNABLE_TO_ASSESS | 28 |

## 5. Latency

Measured in-process per claim (15 rules), single thread, on the author's machine; excludes HTTP, database and audit-log I/O. Treat as an order of magnitude.

## 6. Changes caused by the adversarial split

First run of the engine against the hand-labelled adversarial split (63 cases, 945 pairs): **2 claims were rejected outright (30 pairs with no prediction) and 1 of the remaining 915 pairs disagreed, so 914/945 pairs agreed.** Adjudication against the rulebook:

| Finding | Rulebook says | Verdict | Action |
|---|---|---|---|
| A claim with `provider_id: null` or `currency: null` was rejected as a transport-contract violation, so **all 15 findings were lost** | R005: *missing provider is UNABLE_TO_ASSESS*; R015: *missing currency leaves UNABLE_TO_ASSESS*; R001: the contract supplies all *keys* | **Engine bug** (the rules' UNABLE_TO_ASSESS branch was unreachable) | Contract now requires these keys but accepts null values. Same class checked for `patient_id`, `policy_id`, `submission_date` (3 cases added, labelled before running). Missing keys are still rejected. The `/v1/validate` response model (`RunMetadata.policy_id`) had the same assumption and would have returned HTTP 500 for a null `policy_id`; also fixed. Regression tests in `tests/test_rules_edge_cases.py`. |
| Empty `service_code`: engine gave R010 UNABLE_TO_ASSESS, label said NOT_APPLICABLE | R010: *unknown service ... leaves UNABLE_TO_ASSESS* | **Label error** | Label corrected and noted in the case description. |

After these changes: 66 cases, 990 pairs. Results above.

## 7. Limitations (to keep honest)

- Synthetic, rule-based benchmark: high accuracy here says nothing about real payer data or clinical correctness.
- Evidence checks compare JSON pointer + observed value; they do not prove semantic relevance.
- Ambiguous inputs follow the rulebook literally (no trimming, case-sensitive IDs): e.g. a whitespace-only authorization id counts as present (R008); numeric strings in `quantity` give UNABLE_TO_ASSESS (R013). Real data may need a documented policy for these.
- Deterministic checks carry `confidence=null`; routing to human review is based on status and severity, not on a probability.
- Audit log is a local hash-chained file (tamper-evident, not immutable); anchors must be stored elsewhere.
- LLM-assisted explanations (if used) are evaluated separately; a model failure must never remove a deterministic finding.
