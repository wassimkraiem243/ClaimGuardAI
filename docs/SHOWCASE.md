# ClaimGuard AI — video demo script

A click-by-click script for recording a full product walkthrough. Every step below was run
against the local stack before this script was written, so the claim IDs, rule outcomes and
counts are the real ones you will see on screen.

- **Full run:** about 12–13 minutes
- **Short cut:** about 6 minutes (follow the ⭐ steps only)
- **Audience:** jury / reviewer who has not seen the project

The demo assets live in [`demo-assets/`](../demo-assets/):

| File | What it is | Expected result |
|---|---|---|
| `claims/claim-clean.json` | Claim `CG-27BFD8541DEB`, EDU-PLUS | 12 PASS, 3 NOT_APPLICABLE → **Cleared** |
| `claims/claim-with-issues.json` | Claim `CG-63A3C6B299C0`, EDU-PLUS | 4 FAIL: R003, R005, R006, R007 → **Failed** |
| `claims/claim-ambiguous.json` | Claim `CG-F5F2411AC3AD`, EDU-PLUS | R010 UNABLE_TO_ASSESS → **Human review** |
| `claims/claim-missing-document.json` | Claim `CG-610536BBB38B`, EDU-BASIC | R010 FAIL until a document is confirmed |
| `documents/digital-final.pdf` | Text PDF that matches the claim | All 5 fields found, matches line L1 |
| `documents/scanned-final.pdf` | Scan with no text layer | OCR page 1, same result |
| `documents/instruction-inside.pdf` | Contains text addressed to the software | “It was ignored” warning, status draft |
| `documents/wrong-patient.pdf` | Belongs to another patient | Patient-mismatch warning |
| `documents/ambiguous-date.pdf` | `03/04/2026` | Service date left empty (ambiguous) |

---

## 0. Pre-flight (do this 10 minutes before recording)

```powershell
# from the repo root
docker compose ps                      # claimguardai-db-1 must be Up (healthy)
npm run dev                            # UI :4000, API :4001
```

Open and confirm:

- Web UI — <http://localhost:4000>
- API health — <http://127.0.0.1:4001/health> must show
  `{"status":"ok","jwt_configured":true,"reviewer_keys_configured":true,"database":"ok"}`
- API docs — <http://127.0.0.1:4001/docs>
- Payer rules page shows **EDU-BASIC v1.0.0** and **EDU-PLUS v1.0.0** (a clean baseline).

Credentials / keys used in the demo:

| Purpose | Value |
|---|---|
| Findings dashboard login | `demo` / `claimguard-demo!` |
| Payer-rule save (typed on the page) | `admin-dev-key` |
| Reviewer key (typed in the review panel) | `reviewer-dev-key` |

Recording setup:

- Browser at 100% zoom, 1920×1080, bookmarks bar hidden.
- Close extra tabs. Keep this script on a second monitor or phone.
- Turn on Do Not Disturb; hide notifications.
- The document reader runs locally and the first read takes **30–60 seconds** (OCR engine and
  text extraction). Plan to talk over that wait — the script marks those moments with **(wait)**.

> If the page has stale state, use **Start over** on the validate page, or hard-reload
> (Ctrl+Shift+R). The demo does not depend on any prior audit events.

---

## 1. Opening (0:00 – 0:30)

**Show:** <http://localhost:4000> (Validate claim).

**Narration:**

> “ClaimGuard AI validates a healthcare claim before it is submitted. It ingests a claim,
> normalizes it, runs 15 payer rules, explains every failure, routes uncertain cases to a human,
> and records everything in a hash-chained audit log. Everything you will see runs locally.”

Point at the four-step progress strip: **Upload claim → Review envelope → Run rules → Review results**.

---

## 2. ⭐ Clean claim: the happy path (0:30 – 1:30)

1. **Upload file** tab → **Choose file**.
2. Pick `demo-assets/claims/claim-clean.json`.
3. Wait for the green **“1 claim ready for review”**.
4. In **2. Review normalized claim**, point at the three cards: claim ID `CG-27BFD8541DEB`,
   source `JSONL`, policy `EDU-PLUS`. Open **View full envelope JSON**, scroll briefly.
5. Leave **Stream rule results over WebSocket** checked.
6. **Run validation**.

**Expected:** banner **Cleared** with “No issues detected by these payer rules…”; **12 Passed**;
**0 Needs attention**; the Outcome card reads **Cleared · No blocking rules**. The results table
says **“No open issues — All evaluated rules passed or were not applicable.”**

**Narration:**

> “The claim normalizes to an immutable envelope. Validation runs all 15 rules and streams each
> result back over a WebSocket. A clean claim is cleared with no open issues.”

---

## 3. ⭐ Problem claim: explainable failures (1:30 – 3:00)

1. Click **Start over**.
2. Upload `demo-assets/claims/claim-with-issues.json` (claim `CG-63A3C6B299C0`).
3. **Run validation**.

**Expected:** banner **Failed** with “Clear rule failures were found…”; **11 Passed**,
**4 Needs attention**; the Outcome card reads **Failed · Fix before submit**.
The **Issues only** table shows:

| Rule | Meaning | Why it failed (exact text) |
|---|---|---|
| R003 | Coverage active on service date | service outside coverage period |
| R005 | Provider in the supplied network | Provider absent from supplied network |
| R006 | Possible duplicate service lines | Possible duplicate lines require review. |
| R007 | Line arithmetic | Line amount differs from quantity times price |

4. Open the evidence disclosure on one row (**N path(s)**) to show the structured evidence.
5. Toggle **All rules** to show the passing rules alongside the failures.
6. Open **Resolved policy JSON** to show which version of the rules was applied.

**Narration:**

> “Each failure has a severity, a plain-language explanation, a corrective action, and evidence
> paths back into the claim. The run records an audit ID and an input hash, so the result can be
> reproduced later.”

---

## 4. ⭐ Supporting documents: read, cite, confirm (3:00 – 5:30)

1. **Start over** → upload `demo-assets/claims/claim-missing-document.json`
   (claim `CG-610536BBB38B`, policy EDU-BASIC).
2. **Run validation** → **R010 fails: “Matching required document absent.”**
3. In **Supporting documents**, click **Choose document** and pick
   `demo-assets/documents/digital-final.pdf`.
4. **(wait 30–60 s while it reads — narrate below)**
5. Point at the extracted fields and their **page/line citations**: type `service-note`,
   patient `PAT-6DD7B2CA74`, service `SVC-DENTAL`, date `2026-03-21`, status `final`.
   Point at the green **“Matches what line L1 needs.”**
6. Click **Confirm and add to claim** → **“✓ Added as DOC-… Run the rules in step 3.”**
7. **Run again** → **R010 now passes**.

**Narration during the wait:**

> “The server reads the PDF locally. It uses the text layer when there is one, and OCR only when
> a page is a scan. Every suggested value is tied to a page and line, and nothing is added to the
> claim until a person confirms it. This is the human-in-the-loop guard against silent document
> errors.”

**Optional +30 s each (pick one or two):**

- `scanned-final.pdf` → “scanned, read with OCR (page 1)”.
- `instruction-inside.pdf` → **“This document contains text that tries to give instructions. It was ignored.”** (prompt-injection defence); status shows `draft`.
- `wrong-patient.pdf` → **“Patient PAT-0B91C3D7E2 does not match the claim (PAT-6DD7B2CA74)”**.
- `ambiguous-date.pdf` → service date left **empty** because `03/04/2026` is ambiguous.

You can also type a question under **Ask about this document**, e.g.
“What is the patient ID on this document?”, and click **Find passages**
(leave the local-model checkbox off — keyword + embeddings returns in a few seconds).

---

## 5. ⭐ Human-in-the-loop review (5:30 – 7:00)

1. **Start over** → upload `demo-assets/claims/claim-ambiguous.json`
   (claim `CG-F5F2411AC3AD`).
2. **Run validation** → banner **Human review** with “This claim is routed to a human reviewer
   because at least one rule could not be decided automatically.”; the Outcome card reads
   **Human review · Routed to a reviewer**; R010 is
   **UNABLE_TO_ASSESS: “Only draft or uncertain matching documentation”**.
3. Scroll to **Human-in-the-loop review**. Show the escalation banner:
   **Escalation: medium** with **R010: unresolved check (evidence missing)**.
4. Type `reviewer-dev-key` in **Your reviewer key**. In **Reviewer rationale (audited)**, type:
   `Provider sent a draft note; requesting the final signed document.`
5. Click **Request info** (other buttons: Confirm issue, Dismiss, Mark corrected).
6. Show that the item disappears and the audit trail below refreshes.

**Narration:**

> “Ambiguous results are never guessed. They are routed to a reviewer with the rule, severity and
> evidence. The reviewer’s identity comes from a reviewer key, not the request body, and every
> decision is appended to the audit chain.”

---

## 6. ⭐ Audit trail & active-learning export (7:00 – 8:00)

1. Click **Audit & export** in the sidebar.
2. Point at **Global chain: valid · N events**.
3. Show **Human overrides (active learning export)** — the review you just submitted is listed
   with claim, rule, action and reason.
4. Click **Download JSON**, then **Download CSV** (both are real files).

**Narration:**

> “The audit log is hash-chained: each event links to the previous hash, so tampering breaks
> verification. Reviewer overrides are also the active-learning export — the JSON and CSV you
> just downloaded can feed retraining or analytics.”

---

## 7. ⭐ Payer-rule editor: what-if, versioning, rollback (8:00 – 10:00)

1. Click **Payer rules**. Select **EDU-BASIC v1.0.0**.
2. Scroll to **Services** and find the **SVC-DENTAL** row.
3. Change **Max unit price (R013)** from `800` to `900`.
4. The **Review and save** panel shows the diff:
   `max_unit_price[SVC-DENTAL]: 800 → 900`.
5. Click **Preview impact on claims** (about 3 s).
6. **Expected:** **209 Claims evaluated**, **2 Claims changed**, **0 New failures**,
   **2 Cleared failures**; transitions table: **R013 FAIL → PASS, 2 findings**.
7. Type reason: `Payer memo 2026-12: dental cap raised to 900 SAR.`
8. Type the **Admin key**: `admin-dev-key`.
9. Click **Save as v1.1.0** → green notice:
   **“Saved EDU-BASIC v1.1.0. New validations use it immediately, and the change is in the audit log.”**
10. In **Version history**, show **v1.1.0 live**, the reason, and the diff.
11. Click **Restore this version** on v1.0.0 → content of v1.0.0 becomes **v1.2.0**.
    (This keeps the evaluation labels valid and leaves the demo clean.)

**Narration:**

> “Policies are data, not code. Before saving, the editor replays the whole development set with
> the live policy and the draft — here two R013 failures would clear and nothing new would fail.
> Saves are optimistic and versioned; a stale edit is rejected. Nothing is edited in place, so an
> audit entry always points at the exact rules that produced it.”

> **Important:** if you do not restore v1.0.0 content, run the restore step before regenerating
> the evaluation report — the labels assume the original limits.

---

## 8. Benchmark metrics (10:00 – 10:45)

1. Click **Benchmark metrics**.
2. Show the two splits: **adversarial** (66 claims) and **development** (400 claims).
3. Point at macro-F1, false-alarm rate, latency (p50/p95) and the per-rule table.

**Narration:**

> “This is the reproducible evaluation on synthetic data: per-split F1, false-alarm rate, status
> accuracy and latency, plus per-rule breakdowns. The numbers are generated by the evaluation
> scripts, not hard-coded in the UI.”

---

## 9. ⭐ AI findings dashboard (10:45 – 11:45)

1. Click **AI findings (demo)**.
2. Sign in with `demo` / `claimguard-demo!`.
3. Show the three seeded findings:
   - **R007 · HIGH · Line amount differs from quantity × unit price**
   - **R012 · HIGH · Claim total mismatch**
   - **R003 · MEDIUM · Coverage not active on service date**
4. Click **Run AI explain** on the first finding.
5. Show **Explanation** and **Suggested fix**.

**Narration:**

> “The dashboard is JWT-protected and backed by Postgres. Ollama generates a plain-language
> explanation and fix for a finding. Guardrails keep it administrative: it cannot give clinical
> advice, and the model output is constrained to the expected JSON fields.”

> The explanation may return instantly if it was cached by the pre-check. That is normal; the
> API stores completed analyses.

---

## 10. Security & architecture docs (11:45 – 12:30)

1. Open <http://localhost:4000/security> directly (this page is not in the sidebar).
2. Show **Auth modes** (`api_key`, `reviewer_key`, `jwt_bearer`), roles, upload limit,
   audit-verify path, clinical guards.
3. Click **Architecture docs** (`/guides`); open **OpenAPI** (API docs) and show
   `/v1/validate`, `/v1/documents/read`, `/v1/policies`.

**Narration:**

> “The security page is generated from the repo’s threat model, so it cannot drift from the
> implementation. The API reference is live OpenAPI — the same endpoints the UI calls.”

---

## 11. Close (12:30 – 13:00)

> “To recap: ingest and normalize, 15 explainable payer rules, human-confirmed document reading
> with OCR and citations, human review with an auditable decision, a versioned policy editor with
> impact preview, a tamper-evident audit log, and a reproducible benchmark. All of it runs
> locally, and the full test suite passes.”

---

## Short cut (≈6 minutes)

Follow only the ⭐ chapters: 2 → 3 → 4 (digital PDF only) → 5 → 6 → 7 → 9.
Skip the clean-claim section if time is tight; chapter 3 alone shows the rule engine well.

---

## Optional: format tour (adds ~1 minute)

Use **Start over** between uploads and show the claim selector appears for multi-claim files:

| Action / upload | Expected |
|---|---|
| **Paste JSON** tab → paste `demo-assets/claims/claim-clean.json` → **Parse and normalize** | 1 claim, source `JSONL` |
| `data/evaluation/development/claims.jsonl` | **400 claims ready**; claim selector appears |
| `data/synthetic-claims/fhir/valid_bundle.json` | 1 claim, source `FHIR_LEGACY`, 1 ingestion warning |
| `data/synthetic-claims/csv/valid_sample.csv` | 2 claims, source `CSV_LEGACY`, warnings shown |
| `data/evaluation/development/csv/` zipped (5 CSVs) | 400 claims, source `PACK_CSV` |

Do **not** upload `claims.csv` alone — the pack parser requires all five CSVs zipped together,
and the UI explains this.

---

## If something goes wrong on camera

| Symptom | Fix |
|---|---|
| API returns 401 on validate | `apps/web/.env.local` missing or stale → `npm run dev` recreates it from `.env.example` |
| Policy save says key not accepted | Re-type `admin-dev-key`; it is kept only for the tab |
| Findings login fails | Check `docker compose ps`; re-run `python scripts/apply_migrations.py` and `scripts/seed.py` |
| Document read is slow | Expected: the first read takes 30–60 s locally. Keep narrating; do not click twice |
| Port already in use | `npm run dev` frees 4000/4001 automatically in `predev` |

## Reset after recording

The policy restore step (7.11) already puts policy content back. To also clear runtime history
and audit events:

```powershell
git checkout -- data/payer-rules/policies.json
Remove-Item data/payer-rules/policy_history.jsonl -ErrorAction SilentlyContinue
Remove-Item outputs/audit.jsonl, outputs/audit.jsonl.idx -ErrorAction SilentlyContinue
```

Then restart `npm run dev` so the in-memory policy cache reloads.
