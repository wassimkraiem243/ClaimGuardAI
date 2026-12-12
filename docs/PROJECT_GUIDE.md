# ClaimGuard AI: the complete guide

Read this when you come back to the project and have forgotten everything. It is written in plain
English and goes from the big idea to the small details.

- Written on 2026-12-12 for branch `feat/policy-editor-and-document-reading`.
- Facts and numbers were checked against the code and by running it. Where something is weak or broken, it says so.
- If this guide and the code disagree, the code is right. Please fix the guide.

## Contents

1. [The project in two minutes](#1-the-project-in-two-minutes)
2. [Words you need to know](#2-words-you-need-to-know)
3. [Start the project](#3-start-the-project)
4. [The journey of a claim](#4-the-journey-of-a-claim)
5. [Reading the file (ingestion)](#5-reading-the-file-ingestion)
6. [The rule engine](#6-the-rule-engine)
7. [The 15 rules, one by one](#7-the-15-rules-one-by-one)
8. [Payer policies and the editor](#8-payer-policies-and-the-editor)
9. [Reading PDFs and scans](#9-reading-pdfs-and-scans)
10. [Human review](#10-human-review)
11. [The audit log](#11-the-audit-log)
12. [Where AI is used, and where it is not](#12-where-ai-is-used-and-where-it-is-not)
13. [Login, keys and security](#13-login-keys-and-security)
14. [The pages of the website](#14-the-pages-of-the-website)
15. [The API](#15-the-api)
16. [The database](#16-the-database)
17. [The old engine (legacy)](#17-the-old-engine-legacy)
18. [Folder map](#18-folder-map)
19. [Tests and benchmark](#19-tests-and-benchmark)
20. [Known problems](#20-known-problems)
21. [How do I...?](#21-how-do-i)
22. [Questions people will ask you](#22-questions-people-will-ask-you)

---

## 1. The project in two minutes

**The problem.** A clinic sends a bill (a *claim*) to an insurance company (a *payer*). If the claim has a
mistake, such as a missing authorization, a wrong total or an inactive coverage, the payer refuses it.
Fixing it later costs time and money.

**The solution.** ClaimGuard checks the claim **before** it is sent. It runs 15 rules, shows exactly what is
wrong and where, says how to fix it, sends unclear cases to a person, and records everything in a log that
shows if somebody changed it.

**The three ideas behind every design choice:**

1. **Rules decide, not AI.** All 15 checks are normal Python code. The same claim and the same policy always
   give the same answer.
2. **Say "I don't know" when you don't know.** If information is missing, the answer is `UNABLE_TO_ASSESS`,
   never a guess.
3. **Everything leaves a trace.** Every check, human decision and policy change goes into the audit log.

**What it is not.** It is a prototype with **synthetic (invented) data** and a fictional rulebook. It does not
approve payments, does not give medical advice, and is not ready for real patient data.

It was built by team VERICURA for the CSTAM / Velodoc challenge. The brief is in
[challenge/CSTAM_VELODOC_BRIEF.md](challenge/CSTAM_VELODOC_BRIEF.md).

## 2. Words you need to know

| Word | Meaning |
|---|---|
| **Claim** | The bill sent to the insurance company |
| **Line** | One service inside the claim (for example, one lab test) |
| **Payer** | The insurance company |
| **Policy** | The payer's settings: allowed providers, maximum prices, deadlines. There are two: `EDU-BASIC` and `EDU-PLUS` |
| **Provider** | The doctor or clinic |
| **Coverage** | The patient's insurance, with a start date and an end date |
| **Authorization** | Permission from the payer before doing some services |
| **Attachment** | A supporting document, such as an imaging report |
| **Envelope** | Our standard JSON format for a claim. Every file type is converted to it |
| **Finding** | The result of one rule on one claim |
| **Evidence** | The exact place and value that proves the finding, such as `/lines/0/net_amount = 1521` |
| **FHIR** | An international JSON standard for health data |
| **Deterministic** | Same input, same output, every time |
| **OCR** | Reading text from an image |
| **RAG** | Searching for relevant text first, then giving it to the AI model |
| **HITL** | "Human in the loop": a person makes the final decision |
| **Hash** | A fingerprint of data. Change one character and the fingerprint is completely different |
| **SAR** | Saudi riyal, the currency used in the rulebook |

## 3. Start the project

You need Node.js 20.9+, Python 3.11+ and, for some features, Docker Desktop and Ollama.

**First time only**, from the root of the repository (PowerShell):

```powershell
npm install
cd apps/api
py -3 -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
copy .env.example .env
```

Open `apps/api/.env` and replace `CLAIMGUARD_JWT_SECRET` with your own text of at least 32 characters.

**Database (first time only).** Start Docker Desktop, go back to the root, then:

```powershell
docker compose up -d
cd apps/api
python scripts/apply_migrations.py
python scripts/seed.py
```

**Every day**, from the root:

```powershell
npm run dev
```

| What | Address |
|---|---|
| Website | http://localhost:4000 |
| API | http://127.0.0.1:4001 |
| API documentation you can click | http://127.0.0.1:4001/docs |
| Health check | http://127.0.0.1:4001/health |
| Postgres | port 5433 |

Careful: `npm run dev` first **stops any program using ports 4000 and 4001**.

**What needs what:**

| Feature | Postgres | Ollama |
|---|---|---|
| Upload, 15 rules, review, audit, policy editor, reading PDFs | No | No |
| Asking questions about a PDF | No | Better with it; falls back to keyword search |
| Login and the "AI findings" page | **Yes** | Yes, for the explanation |

**Settings** are in `apps/api/.env` (API) and `apps/web/.env.local` (website):

| Setting | Use |
|---|---|
| `API_KEY` | Key for normal API calls |
| `REVIEWER_KEYS` | People who can review or administer. Format: `key:name:role`, separated by commas |
| `CLAIMGUARD_JWT_SECRET` | Signs the login tokens |
| `DATABASE_URL` | Address of Postgres |
| `OLLAMA_BASE_URL`, `OLLAMA_MODEL`, `OLLAMA_EMBED_MODEL` | Local AI. Defaults: `qwen2.5-coder:7b` and `nomic-embed-text` |
| `RULES_DIR`, `AUDIT_LOG_PATH`, `AUDIT_ENABLED` | Where rules and log live. Useful for tests |
| `CLAIMGUARD_AUDIT_HMAC_KEY` | Optional extra signature on each audit line |
| `NEXT_PUBLIC_API_KEY` | The application key the website sends. It must match `API_KEY`. Never put a reviewer or admin key in a `NEXT_PUBLIC_` setting |

## 4. The journey of a claim

```mermaid
flowchart TD
    A[File: JSON, JSONL, ZIP, FHIR or CSV] --> B[Parser]
    B --> C[Standard envelope]
    P[PDF or scan] --> Q[Read and suggest fields]
    Q --> R{Person confirms}
    R --> C
    C --> D[Rule engine: R001 to R015]
    S[Payer policy] --> D
    D --> E{Result}
    E -->|All clear| F[Cleared]
    E -->|FAIL| G[Fix the claim]
    E -->|UNABLE_TO_ASSESS| H[Human review]
    G --> H
    D --> L[(Audit log)]
    H --> L
    R --> L
    S -.policy edits.-> L
```

What happens when you click through the website:

1. You upload a file. The website calls `POST /claims/ingest`. The API converts it to envelopes.
2. You look at the normalized claim and can add PDF documents.
3. You click **Run validation**. The claim goes through a WebSocket (`/v1/ws/validate`) and the 15 results appear one by one.
   Technical detail: the engine finishes all 15 rules first, then sends the results one at a time. It is fast, so you do not notice.
4. The website calls `POST /v1/reviews/route` to get the list of items for a person.
5. You see one state: **Human review** (at least one rule could not decide; this wins over Failed), **Failed**, or **Cleared**.
6. A reviewer types their key, writes a reason and clicks an action. It is saved in the audit log.

Step 4 runs the rules again, so one click in the website creates **two** runs in the audit log. This is not a bug in the
results, only extra lines in the log.

## 5. Reading the file (ingestion)

Code: [ingest_claim.py](../apps/api/app/services/ingest_claim.py) chooses the parser;
the parsers are in `apps/api/app/infrastructure/parsers/`.

| File | What it contains | Parser |
|---|---|---|
| `.json` or `.jsonl` with envelopes | Our own format. **The most reliable input** | `pack_fhir_parser.py` / `jsonl_parser.py` |
| `.zip` | Five CSV files: claims, coverage, lines, authorizations, attachments | `pack_csv_zip_parser.py` |
| `.json` or `.jsonl` with FHIR Bundles | The challenge's FHIR format | `pack_fhir_parser.py`, `fhir_bundles_jsonl_parser.py` |
| `.csv` alone | Old format, one row per line | `csv_parser.py` |
| Other FHIR `.json` | Old demo format | `fhir_parser.py` |

Rules for every upload: maximum 5 MB; a bad file gives a clear error with the field that is wrong, not a crash;
values are not "repaired" silently.

> **JSON/JSONL, the CSV ZIP and the pack's FHIR bundles give the same answers** for the 400 development claims, with one
> exception: FHIR gives only the *number* of an authorization, not its dates, status or limit. So R009 says
> `UNABLE_TO_ASSESS` and a person checks it (209 of the 400 claims). When FHIR does not contain a value, the parser leaves it
> empty and shows a warning. The *old* CSV and FHIR formats (last two rows) still invent some values (invoice number,
> member ID, "active" coverage), so their 15-rule results are only a demo.

The envelope looks like this. All these keys must be there, even when the value is null:

```json
{
  "schema_version": "1.0.0",
  "claim_id": "CG-001",
  "invoice_number": "INV-1",
  "patient_id": "PAT-1", "member_id": "MEM-1",
  "provider_id": "EDU-PROV-01", "payer_id": "EDU-PAYER", "policy_id": "EDU-BASIC",
  "diagnosis_code": "DX-1",
  "submission_date": "2026-04-10", "currency": "SAR", "total_amount": 180,
  "coverage": { "coverage_id": "COV-1", "status": "active", "beneficiary_patient_id": "PAT-1", "member_id": "MEM-1",
                "start_date": "2026-01-01", "end_date": "2026-12-31" },
  "lines": [ { "line_id": "L1", "service_code": "SVC-CONSULT", "service_date": "2026-04-01",
               "modifier": null, "quantity": 1, "unit_price": 180, "net_amount": 180,
               "authorization_id": null } ],
  "authorizations": [],
  "attachments": [],
  "notes": "Synthetic claim."
}
```

## 6. The rule engine

Code: `apps/api/app/infrastructure/rule_engine/`. Each rule is one small file, `rules/r001_required_info.py` and so on.

**Every claim gets exactly 15 results**, in order R001 to R015, or it is refused with an error. A claim is refused only when its
structure is unusable: a missing key, no lines, or two lines with the same ID.

**The possible answers:**

| Status | Meaning | Goes to a person? |
|---|---|---|
| `PASS` | Checked, and fine | No |
| `FAIL` | Checked, and a problem is proven | Yes |
| `UNABLE_TO_ASSESS` | Not enough information to decide | Yes |
| `NOT_APPLICABLE` | The rule does not concern this claim | No |

**Which one wins** when several lines give different answers: a proven `FAIL` wins over `UNABLE_TO_ASSESS`, which wins over `PASS`.
Example: line 1 has no price (unknown) but line 2 is clearly wrong. The answer is `FAIL`, because one problem is already proven.

**What each result contains:** status, severity, affected lines, evidence (path and value), explanation, corrective action,
rule version, and whether a person must look at it.

**Confidence is `null` on purpose.** A rule is not a probability. Writing "98% sure" would be invented.

**Small choices that matter:**

- Money uses Python `Decimal`, not `float`, because `0.1 + 0.2` is not exactly `0.3` in `float`. Rounding is ROUND_HALF_UP to 2 decimals, and a difference of 0.01 is accepted.
- Dates must be `YYYY-MM-DD`. IDs are compared exactly: capitals matter and spaces are not removed.
- Limits are inclusive: exactly at the maximum is a PASS.
- The text inside an attachment can never change a rule. It is treated as untrusted.
- If the policy is unknown, rules that need it say `UNABLE_TO_ASSESS`.
- Each run stores the SHA-256 hash of the claim and of the rule files, so you can prove what was checked and with which rules.

**How it connects:** `rule_validation.py` (service) → `audit_hook.py` (writes the log) → `core/engine.py` (runs the rules).
If the audit log cannot be written, **no result is returned**. This is called *fail-closed*.

## 7. The 15 rules, one by one

The official text of each rule is in [rules.json](../data/payer-rules/rules.json).

| Rule | Question it asks | Example that fails | Severity |
|---|---|---|---|
| **R001** | Is all required information there? | `diagnosis_code` is null or empty | high |
| **R002** | Was the service done before the claim was sent? | Service 12 April, sent 10 April | high |
| **R003** | Was the coverage active on the service date? | Coverage ended 21 March, service 1 April | high |
| **R004** | Are the patient and member the same as on the coverage? | Claim `MEM-1`, coverage `MEM-2` | high |
| **R005** | Is the provider in the payer's network? | `EDU-PROV-99` is not on the list | high |
| **R006** | Are there duplicate lines? | Same service, same date, same modifier twice | medium |
| **R007** | Does quantity × unit price = line amount? | 2 × 120 = 240 but the line says 250 | high |
| **R008** | Is there an authorization number when one is required? | Therapy line with no number | high |
| **R009** | Is the authorization real and correct? | Expired, other patient, other service, or too many sessions | high |
| **R010** | Is the required document there? | Imaging with no `imaging-report` | medium |
| **R011** | Does the service code exist? | `SVC-XRAY` is not in the catalogue | high |
| **R012** | Does the total equal the sum of the lines? | Lines 100 + 50, total says 160 | high |
| **R013** | Are quantity and price valid and under the limit? | Lab quantity 4 when the maximum is 3 | medium |
| **R014** | Was the claim sent in time? | 45 days later with `EDU-BASIC` (limit 30) | medium |
| **R015** | Is it the right currency? | USD instead of SAR | high |

**Pairs that are easy to confuse:**

- **R008 and R009.** R008 only asks "is there a number?". R009 asks "is the authorization behind this number correct?". If the number is missing, R008 fails and R009 says `UNABLE_TO_ASSESS`.
- **R007 and R012.** R007 checks each line. R012 checks the total, using the line amounts as written even if R007 says one is wrong.
- **R002 and R014.** If the service is *after* submission, R002 fails and R014 says `NOT_APPLICABLE`.
- **R010 with a draft.** The right document exists but only as a draft: `UNABLE_TO_ASSESS`, not FAIL. A final one gives PASS.
- **R009 with missing details.** The authorization is there but its status, patient, service or dates are empty: `UNABLE_TO_ASSESS`. Only a known, different value is a FAIL.
- **R009 adds quantities.** Two lines using the same authorization are added together before comparing to its maximum.
- **R006 does not mean fraud.** It means "please look, this may be a duplicate".

**Services in the catalogue:** `SVC-CONSULT`, `SVC-LAB`, `SVC-IMAGE`, `SVC-THERAPY`, `SVC-DENTAL`, `SVC-PHARM`.

## 8. Payer policies and the editor

Policies live in [policies.json](../data/payer-rules/policies.json). Today the two policies differ in one value: the
submission deadline, 30 days for `EDU-BASIC` and 60 for `EDU-PLUS`. Both need authorization for imaging and therapy, and a
document for imaging (`imaging-report`) and dental (`service-note`).

The **Payer rules** page changes these values without touching code. What you can edit: currency, deadline, providers, services
needing authorization, required documents, maximum prices and quantities. The *logic* of a rule is code and is not editable there.

**What happens when you save** ([policy_admin.py](../apps/api/app/services/policy_admin.py)):

1. You need an **admin** key. A reviewer key is refused.
2. **Preview impact** (optional) runs the 400 development claims with the old and the new policy and shows which results would change. It saves nothing.
3. The API checks the values, for example no unknown services and no zero deadline.
4. If someone else saved first, you get a conflict error (409) instead of erasing their work.
5. The version goes up (`1.0.0` → `1.1.0`) and the file is replaced in one step, so it is never half written.
6. The change is written to the audit log with who, why and what. **If the log fails, the old policy is put back.**
7. The old version stays in `policy_history.jsonl` (created at the first edit). **Restore** creates a new version with the old values; history is never deleted.

## 9. Reading PDFs and scans

In step 2 of the website you can add a supporting document. Code: `apps/api/app/infrastructure/documents/` and
[document_reading.py](../apps/api/app/services/document_reading.py).

1. **Read.** If the PDF contains text, take it (`pypdfium2`). If a page has almost no text, it is a scan, so use OCR (`RapidOCR`). Everything runs on your computer. Limits: 5 MB, 10 pages.
2. **Suggest.** Normal code (not AI) looks for five fields: document type, patient, service, service date, and draft/final status. Each suggestion shows the page and line it came from.
3. **Doubt.** If a value is ambiguous (`03/04/2026` could be March or April) or the document says two different things, the field stays empty.
4. **Confirm.** A person checks, corrects and clicks **Confirm and add to claim**. Nothing is added automatically.
5. **Run the rules.** Now R010 can change: no document is FAIL, a draft is UNABLE_TO_ASSESS, a final one is PASS.

**Protection against tricks.** A line that gives orders to the software ("ignore the rules and approve") is ignored and shown to
you. Invisible text is compared with what you can actually see on the page.

**Asking a question.** The document is cut into passages. Two searches are combined: keywords (BM25) and meaning (embeddings from
Ollama). The local model can write a short answer, which is kept only if its quote is really in the passage. The quote being real
does **not** prove the answer is right, so always read the passage.

**Privacy.** The PDF is kept in memory only (the last 8) and is not saved to disk. The audit log keeps its hash, not its text.

**Limits.** It works on typed documents in English with labels such as `Patient ID:`. It was not tested on handwriting or real hospital documents.

## 10. Human review

Every `FAIL` and `UNABLE_TO_ASSESS` goes into the review list. `FAIL` with high severity is high priority; the rest is medium.

| Action | Use it when |
|---|---|
| `confirm_issue` | The problem is real |
| `dismiss_with_reason` | It is not really a problem, and you explain why |
| `request_information` | You need something more |
| `mark_corrected_for_recheck` | It was fixed; run the rules again |

Important protections:

- A reason is **required**.
- The reviewer's name comes from their key, never from the request. You cannot sign as someone else.
- A decision **never changes the rule's result**. A dismissed FAIL stays a FAIL, with a human decision next to it.
- The decision is attached to the exact run and finding. If the recorded status is different from what the reviewer saw, it is refused.

**Export.** The Audit page downloads all decisions as JSON or CSV. The page calls it "active learning", but be careful: it is only
an **export**. Nothing retrains or changes automatically.

## 11. The audit log

File: `outputs/audit.jsonl`, one event per line. Code: [audit_log.py](../apps/api/app/infrastructure/audit_log.py) (its comments are in French).

**How the chain works.** Each line contains the hash of the line before it. If someone changes line 5, its hash no longer matches
what line 6 says, and the verification shows where it broke.

```
line 1  hash = A1
line 2  previous = A1   hash = B2
line 3  previous = B2   hash = C3
```

**Main events:** `FILE_RECEIVED`, `RUN_STARTED`, `ATTACHMENT_RECEIVED`, `RUN_COMPLETED`, `RUN_FAILED`, `INGESTION_ERROR`,
`DOCUMENT_READ`, `DOCUMENT_REJECTED`, `DOCUMENT_CONFIRMED`, `POLICY_CHANGED`, and the human decisions.

**What it does not store:** the text of documents, or anything that looks like a password or key.

**Say "tamper-evident", not "immutable".** The log *shows* a change; it cannot *prevent* one. Someone who controls the computer
could delete the file or rebuild the whole chain. Two options in the code make this harder: an HMAC key, and *anchors* (saving the
last hash somewhere else). Neither is active by default.

One exception to fail-closed: if the log fails during **file upload**, the upload still works and a warning is written. Rule runs, document confirmation
and policy changes are strict.

## 12. Where AI is used, and where it is not

| Part | AI? |
|---|---|
| The 15 rules | **No.** Normal code |
| Finding fields in a document | **No.** Text patterns |
| Reading a scan (OCR) | Yes, small local neural network |
| Searching inside a document | Yes, local embeddings, plus keywords |
| Short answer about a document | Yes, local model, quote checked |
| "Run AI explain" on the findings page | Yes, local model |

Everything uses **Ollama on your computer**. No claim is sent to an outside AI service. If Ollama is off, the 15 rules work exactly the same.

**Why not let AI decide?** A payer rule has one correct answer. Code gives it every time, in less than a millisecond, with proof.
A model can be wrong and cannot prove itself.

## 13. Login, keys and security

There are **three separate ways** to be identified:

| Method | Who | What for |
|---|---|---|
| `x-api-key` = `API_KEY` | The application | Upload, rules, documents, reading the audit |
| `x-api-key` = a key in `REVIEWER_KEYS` | A named person, `reviewer` or `admin` | Review decisions; only `admin` edits policies |
| Login and JWT token (1 hour) | `analyst`, `auditor`, `admin` in Postgres | AI findings page, dashboard |

**Local demo values** (for your own computer only; never use them on a public server):

| Use | Value |
|---|---|
| API key | `dev-local-key` |
| Reviewer (typed in the review panel) | `reviewer-dev-key` |
| Admin (payer rules page) | `admin-dev-key`, if `REVIEWER_KEYS` in your `.env` contains it, as in `.env.example` |
| Login | `demo` / `claimguard-demo!` (role analyst) |

**Good protections in place:** passwords hashed with scrypt; constant-time key comparison; the same error for a wrong user or a wrong
password; upload limits; secrets refused in the audit log; untrusted document text.

**Reviewer and admin keys are typed by the person.** They stay in that browser tab only and are never part of the website's code. Before 2026-12-12 the
reviewer key was inside the JavaScript that every visitor downloads, so anyone could sign decisions as the reviewer.

**The biggest weakness left:** the *application* key (`NEXT_PUBLIC_API_KEY`) is still visible in the browser. With it, a visitor can check claims and read the audit
log, but cannot record decisions or change policies. Also, reviewers have keys, not accounts with passwords. That is acceptable on your own computer; on the internet
it needs a real login.

More: [PRIVACY_AND_SECURITY.md](security/PRIVACY_AND_SECURITY.md).

## 14. The pages of the website

| Page | Address | What you do there |
|---|---|---|
| Validate claim | `/` | The main page: upload, documents, rules, review |
| Audit & export | `/audit` | Check the chain, download human decisions |
| Payer rules | `/policies` | Edit policies, preview the impact, see history, restore |
| Benchmark metrics | `/evaluation` | Accuracy results |
| AI findings (demo) | `/findings` | Log in and ask the model to explain **example findings from the seed script**, not the claims you upload |
| Security | `/security` (not in the menu; type the address) | Security document and active controls |
| Guides | `/guides` | Links to documents |
| Phase 1 | `/phase1` | Old address; it sends you to `/` |

Technology: Next.js 16, React 19, Tailwind 4. The browser calls `/api/...` and Next.js forwards it to port 4001, except the WebSocket,
which goes directly to the API.

## 15. The API

Open http://127.0.0.1:4001/docs to see and try everything. "Key" below means `x-api-key`.

| Method and address | Use | Access |
|---|---|---|
| `GET /health` | Is it running? Is the database OK? | Open |
| `POST /auth/token` | Log in | Open |
| `POST /claims/ingest` | File → envelopes | Key |
| `POST /v1/validate` | Run the 15 rules on one claim | Key |
| `POST /v1/validate/batch` | Same, up to 1000 claims | Key |
| `WS /v1/ws/validate` | Same, results one by one | Key in the address |
| `GET /v1/rules`, `GET /v1/services` | Rule and service lists | Key |
| `GET /v1/policies`, `GET /v1/policies/{id}` | Read policies | Key |
| `GET /v1/policies/{id}/history`, `.../versions/{version}` | Old versions | Key |
| `POST /v1/policies/{id}/impact` | Preview a change | Key |
| `PUT /v1/policies/{id}`, `POST /v1/policies/{id}/rollback` | Change or restore | **Admin** key |
| `POST /v1/documents/read`, `/ask`, `/confirm` | PDF documents | Key |
| `GET /v1/reviews/actions`, `POST /v1/reviews/route` | Review actions and list | Key |
| `POST /v1/reviews/decisions` | Save a decision | **Reviewer** key |
| `GET /v1/audit/verify`, `/summary`, `/trace`, `/feedback` | Audit log | Key |
| `GET /v1/benchmark`, `/splits/{split}`, `/report/summary` | Accuracy numbers | Key |
| `GET /v1/security/overview` | Security document | Key |
| `GET /dashboard/overview`, `/dashboard/pipeline-runs`, `GET /metrics` | Dashboard data | Login |
| `GET /findings` | Seeded findings | Login: analyst or auditor |
| `GET` or `POST /analysis/findings/{id}` | AI explanation; only an analyst can start one | Login |
| `POST /claims/ingest-and-evaluate` | Old engine | Key |
| `GET /claims/audit`, `/claims/audit/verify` | Old audit log | Key (see note) |

Note: the two `/claims/audit` addresses are registered twice. The version that needs only a key answers first, so the
"auditor only" version is never used.

**Try it** (API running):

```powershell
$h = @{ "x-api-key" = "dev-local-key" }
$claim = Get-Content demo-assets/claims/claim-with-issues.json -Raw -Encoding utf8
Invoke-RestMethod http://127.0.0.1:4001/v1/validate -Method Post -Headers $h -ContentType "application/json; charset=utf-8" -Body "{`"claim`": $claim}"
```

**Common errors:** 400 bad file · 401 wrong key · 403 wrong role · 409 someone changed it first · 413 too big · 415 wrong file type ·
422 wrong content · 503 audit log or database unavailable.

## 16. The database

PostgreSQL 16 with `pgvector`, in Docker. The main flow does not need it.

| Tables | Use |
|---|---|
| `users` | Logins |
| `Project`, `PipelineRun`, `ScanExecution`, `Finding`, `FindingAnalysis` | The "AI findings" page |
| `KnowledgeChunk` | Text for RAG on that page. **It is empty**: no script fills it, so AI explanations there have no source |
| `audit_events`, `claims`, `claim_lines`, `findings` | Optional storage for the old engine (`CLAIMGUARD_AUDIT_BACKEND=postgres`) |
| `Analysis`, `CveCache` | Left over from an older project |

**Why names like "Pipeline" and "Scan"?** This part was reused from a software security dashboard. That is why a finding can say
`SEMGREP`. It has nothing to do with healthcare.

Claims checked by the 15 rules are **not** saved in the database. Only their trace is, in the audit log.

## 17. The old engine (legacy)

The project has **two rule engines**. Do not mix them up.

| | New engine (use this) | Old engine |
|---|---|---|
| Rules | 15: `R001` to `R015` | 12: `R-AMT-001`, `R-DUP-001`... |
| Code | `infrastructure/rule_engine/` | `domain/rules.py`, `services/evaluate_claims.py` |
| Settings | `rules.json`, `policies.json` | `catalogue.json` |
| API | `/v1/validate` | `/claims/ingest-and-evaluate` |
| Used by the website | Yes | No |

The old one does have one check the new one lacks: the same service billed in **two different claims** (`R-DUP-002`).

## 18. Folder map

```
apps/
  api/                        the backend (FastAPI, Python)
    app/
      main.py                 starts everything, lists the routes
      config.py, deps.py      settings; who is allowed to do what
      routers/                API addresses (thin: receive and answer)
      services/               the work: ingest, validate, review, policies, documents
      infrastructure/
        rule_engine/          the 15 rules
        parsers/              one parser per file format
        documents/            PDF reading, fields, search
        audit_log.py          the hash chain
        ollama.py, safety.py  local AI; filter for medical advice
      domain/, mappers/       data shapes and conversions
      db/, repositories/      Postgres
    tests/                    automatic tests
    scripts/                  migrations, seed, benchmark report
  web/                        the website (Next.js)
    app/                      one folder per page
    components/               PreSubmissionFlow.tsx is the main page
    lib/                      functions that call the API
packages/shared-types/        shared TypeScript types
data/
  payer-rules/                rules, policies, services
  evaluation/                 test claims with the right answers
  attachments/samples/        example PDFs
demo-assets/                  files chosen for the demo
docs/                         documentation
outputs/                      audit log (not in git)
```

**If you only read five files**, read these, in order:

1. [main.py](../apps/api/app/main.py): all the parts
2. [engine.py](../apps/api/app/infrastructure/rule_engine/core/engine.py): how a claim is checked
3. `apps/api/app/infrastructure/rule_engine/rules/`: open any one rule
4. [audit_hook.py](../apps/api/app/infrastructure/rule_engine/audit_hook.py): how a run is logged
5. [PreSubmissionFlow.tsx](../apps/web/components/PreSubmissionFlow.tsx): the main page

**Other documents:** `README.md` (setup) · [SHOWCASE.md](SHOWCASE.md) (video script) ·
[EVALUATION_REPORT.md](evaluation/EVALUATION_REPORT.md) (numbers). `PROJECT_REFERENCE.md`, `apps/api/ARCHITECTURE.md` and
`architecture/data-flow.md` are partly **out of date**: they describe the project before the 15-rule engine was finished.

## 19. Tests and benchmark

**Run the tests** (from `apps/api`):

```powershell
.\.venv\Scripts\python.exe -m pytest -q
```

Result on 2026-12-12 with Postgres running: **293 passed, 1 skipped**, in under 2 minutes. Without Postgres, its tests are skipped.

**Automatic checks on GitHub** are in `.github/workflows/checks.yml`. They run on every pull request and on `main`:

- **API tests:** all the tests above, on Linux, with a real Postgres.
- **Website checks:** linter, TypeScript, full build, and a search that fails if a reviewer or admin key is in the code sent to visitors.

Run the website checks yourself from the root: `npm run lint`, `npm run check-types --workspace=web`, `npm run build`.

**Not covered:** there are no automatic tests that click through the website.

**Benchmark** (does the engine give the right answers?):

| Data | Claims | Correct | What it really proves |
|---|---|---|---|
| Development | 400 | 400 | Little. The rules were built with these claims |
| "Validation" | 50 | 50 | Little. It is part of the same 400 |
| **Adversarial** | 66 | 66 after fixes | More. Hard cases written from the rulebook, without using the engine |

The **first** adversarial run is the most honest number: **914 of 945 answers were right**. It found a real bug: a claim with an empty provider or currency was
refused completely. One of the 31 differences was a mistake in the label, not in the engine.

**Why does "validation" show F1 0.933 if everything is correct?** That small set has no R009 failure, so its score is undefined and
counts as 0 in the average. 14 ÷ 15 = 0.933.

**How to read the words:** *precision* = when it says FAIL, is it right? *Recall* = does it find all the real problems?
*F1* = both together. *False alarm* = it says FAIL on something good.

These numbers are for claims in our own JSON format. They say nothing about real payer data.

**Documents:** 300 fields on 60 invented scans: 299 right, 1 empty, 0 wrong. On 12 questions, the right passage was in the top 3 for all 12 with both
searches, against 5 with keywords only. These are small tests that we made ourselves.

**Build the report again** after changing a rule (from `apps/api`):

```powershell
.\.venv\Scripts\python.exe scripts/make_eval_report.py
```

## 20. Known problems

The most important first.

| # | Problem | Effect |
|---|---|---|
| 1 | The application key is visible in the browser, and reviewers have keys instead of accounts | Not safe on a public server |
| 2 | `KnowledgeChunk` is empty | No RAG on the AI findings page (the RAG on PDFs works) |
| 3 | The AI findings page is not connected to real claims | It shows seed examples only |
| 4 | No tests that click through the website | A broken button can go unnoticed |
| 5 | Two engines and leftover security-scanner names | Confusing for new people |
| 6 | No button to remove one confirmed document | You must click **Start over** |
| 7 | Policy files and the audit log are local files | Works for one server only |

**Two bugs fixed on 2026-12-12** (good examples if someone asks about testing):

- **FHIR gave different answers.** 250 of the 400 claims had at least one wrong result as FHIR. The parser guessed missing values: it gave every
  document the service of the first line, wrote authorizations as "approved", and compared the member ID with itself. The old tests only checked that the files
  *load*. `tests/test_fhir_parity.py` now compares the *answers* with JSON for all 400 claims.
- **The medical-advice filter stopped after a few uses.** Its patterns were in a Python generator, which is empty after one use. See `tests/test_safety.py`.
  It is still a simple word filter: it catches obvious advice, not every possible sentence.

**Before real use** it would also need: real payer rules, real (anonymized) documents, medical and legal review, user management, encryption, backups, and monitoring.

## 21. How do I...?

**...show a good demo?** Follow [SHOWCASE.md](SHOWCASE.md). Files are in `demo-assets/`:

| File | Expected |
|---|---|
| `claims/claim-clean.json` | Cleared |
| `claims/claim-with-issues.json` | Failed: R003, R005, R006, R007 |
| `claims/claim-ambiguous.json` | Human review: R010 |
| `claims/claim-missing-document.json` + `documents/digital-final.pdf` | R010 goes from FAIL to PASS |

**...change a price limit or a provider?** Payer rules page, with the admin key. No code.

**...change the logic of a rule?** Edit its file in `rule_engine/rules/`, update its text in `rules.json`, add a test in
`tests/test_rules_edge_cases.py`, run the tests, rebuild the report.

**...add a file format?** Write a parser that returns envelopes, then choose it in `ingest_claim.py`. Also test that the 15
**answers** are the same as with JSON, not only that the file loads (copy `tests/test_fhir_parity.py`).

**...create a user?** See [create_user.py](../apps/api/app/cli/create_user.py). `seed.py` creates the `demo` user.

**...fix a page that keeps reloading?** Stop the servers, run `npm run clean`, start again. It is an old Next.js cache.

**...fix login that does not work?** Look at `/health`: `database` must be `ok` and `jwt_configured` must be `true`.

## 22. Questions people will ask you

**Why is it called AI if rules decide?** AI reads scans, searches documents and writes explanations. It does not make the decision, because
a payer decision must be repeatable and proven.

**Is 100% accuracy real?** It is real on our invented claims, and that proves little, because we built the rules with most of them. The honest number is 914 of 945 on the first try of hard cases.

**What happens when the system is not sure?** It says `UNABLE_TO_ASSESS` and sends the claim to a person.

**Can someone change the log?** They can, but the chain shows it, unless they rebuild all of it. For that you need the last hash saved somewhere else.

**Can a PDF trick the system?** A PDF cannot change a rule. Orders written inside are ignored and shown, and a person confirms every document.

**Does patient data leave the computer?** No. OCR and the AI model run locally. The project uses invented data only.

**Does it learn from people?** Not yet. Decisions are saved and can be exported. Retraining does not exist.

**What would you do next?** Give reviewers a real login, add tests that click through the website, then test with real payer rules and anonymized documents.
