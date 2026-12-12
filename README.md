# ClaimGuard AI

Human-supervised agentic copilot for **healthcare claim pre-validation** (CSTAM-VELODOC, Velodoc Amazit).

The system ingests **synthetic** claim packages, normalizes them to a teaching envelope, runs payer rules **R001-R015**, produces structured explanations and corrective actions, routes ambiguous cases to human reviewers, and records a **hash-chained audit log**. Optional **Ollama** powers plain-language analysis on the JWT findings dashboard.

**Stack:** FastAPI (`apps/api`), Next.js (`apps/web`), shared types (`packages/shared-types`), PostgreSQL with pgvector for dashboard and AI storage.

**New here? Read the [complete project guide](docs/PROJECT_GUIDE.md)** and the [repository structure](docs/FOLDER_STRUCTURE.md).

Further reading: [PROJECT_REFERENCE.md](PROJECT_REFERENCE.md) | [Challenge brief](docs/challenge/CSTAM_VELODOC_BRIEF.md) | [Jury demo walkthrough](docs/SHOWCASE.md) | [Demo assets](demo-assets/)

---

## What is in the web app

| Page | URL | Purpose |
|------|-----|---------|
| Validate claim | http://localhost:4000 | Ingest, envelope review, R001-R015, WebSocket streaming, HITL, per-claim audit panel |
| Audit and export | http://localhost:4000/audit | Global chain verify, human override export (JSON/CSV) |
| Payer rules | http://localhost:4000/policies | Edit policies: impact preview, versions, restore (admin key to save) |
| Benchmark metrics | http://localhost:4000/evaluation | Phase 2 splits (F1, latency, per-rule stats) |
| AI findings (demo) | http://localhost:4000/findings | JWT login, seeded findings, **Run AI explain** (Ollama) |
| Privacy & security | http://localhost:4000/security | Auth modes, upload limits, clinical guards (generated from the threat model) |
| Architecture docs | http://localhost:4000/guides | Links to markdown documentation |

The browser calls the API through **`/api`** (Next.js proxy to port **4001**). Do not point `NEXT_PUBLIC_API_URL` at the wrong port; leave it unset in `apps/web/.env.local` when possible.

---

## Prerequisites

- Node.js 20.9+ and npm 10+ (Next.js 16 requirement)
- Python 3.11+
- Docker Desktop (or Podman), started before the PostgreSQL step
- Optional: [Ollama](https://ollama.com) for live LLM explanations

**Ports:** web **4000**, API **4001**, Postgres **5433** (see `docker-compose.yml`).

---

## Installation

Run from the **repository root**.

### 1. Node and Python

```bash
npm install
```

```bash
cd apps/api
python -m venv .venv
```

**Windows (PowerShell):**

```powershell
.\.venv\Scripts\Activate.ps1
Copy-Item .env.example .env
pip install -r requirements.txt
```

**macOS / Linux:**

```bash
source .venv/bin/activate
cp .env.example .env
pip install -r requirements.txt
```

Edit **`apps/api/.env`**: set **`CLAIMGUARD_JWT_SECRET`** to at least **32 characters**. Defaults for local dev are in `.env.example` (`API_KEY`, `REVIEWER_KEYS`, `DATABASE_URL`, `OLLAMA_*`).

If `python` is not on PATH on Windows, create the virtualenv with `py -3 -m venv .venv`; the dev scripts call `apps/api/.venv/Scripts/python.exe` directly.

### 2. PostgreSQL (dashboard + demo user)

Start Docker Desktop, then from the repo root:

```bash
docker compose up -d
```

Then:

```bash
cd apps/api
python scripts/apply_migrations.py
python scripts/seed.py
cd ../..
```

Seed creates demo findings and user **`demo`** / **`claimguard-demo!`** (analyst). Check **`http://127.0.0.1:4001/health`**: `jwt_configured` should be `true` when the secret is loaded, and `database` should be `"ok"` when Postgres is reachable.

**Note:** Ingest and validation (**R001-R015**) work **without** Postgres. Postgres is required for `/findings`, JWT sign-in, and stored AI analysis.

**Windows bind errors on 5433:** stop the conflicting service or change the host port in `docker-compose.yml` and `DATABASE_URL`. After changing the DB image, recreate the volume once: `docker compose down -v && docker compose up -d`.

### 3. Web environment

`npm run dev` creates **`apps/web/.env.local`** from **`.env.example`** automatically when it is missing. If it already exists, nothing is overwritten.

To record a review decision, type a reviewer key in the review panel (local default: **`reviewer-dev-key`**, from **`REVIEWER_KEYS`** in `apps/api/.env`). It is kept for that browser tab only and is never part of the website's code.

### 4. Start development

```bash
npm run dev
```

This starts the API and web together. API only: **`npm run dev:api`**.

---

## Service URLs

| Service | URL |
|---------|-----|
| Web UI | http://localhost:4000 |
| API root | http://127.0.0.1:4001 |
| OpenAPI | http://localhost:4001/docs |
| Health (incl. JWT diagnostics) | http://127.0.0.1:4001/health |

API requests use header **`x-api-key: dev-local-key`** unless you change **`API_KEY`** in `apps/api/.env`.

---





## Ingest formats

| Upload | Format |
|--------|--------|
| **`claims.jsonl`** | One teaching envelope per line (recommended for demos) |
| **`fhir_bundles.jsonl`** | Pack FHIR bundles |
| **`.zip`** | All five pack CSVs: `claims.csv`, `coverage.csv`, `lines.csv`, `authorizations.csv`, `attachments.csv` (see `data/evaluation/development/csv/`) |
| **`.json`** | Single pack envelope or FHIR Bundle |
| **Legacy wide `.csv`** | e.g. `data/synthetic-claims/csv/valid_sample.csv` (not pack `claims.csv`) |

Do **not** upload pack **`claims.csv` alone**. Zip the full **`csv/`** folder or use **JSONL**.

Sample data: **`data/evaluation/development/`** (claims, expected results, CSV, FHIR). Rules: **`data/payer-rules/`**.

---

## Editing payer rules

Open **Payer rules** (`/policies`) to change a policy without touching code: preview which findings would change on the development claims, then save. Saves need an **admin** key. Add one to `REVIEWER_KEYS` in `apps/api/.env` (comma-separated `key:actor:role`) and restart the API:

```
REVIEWER_KEYS=<reviewer-key>:demo.reviewer:reviewer,<admin-key>:demo.admin:admin
```

Every save or restore creates a new policy version, is written to the audit log, and applies immediately. It updates `data/payer-rules/policies.json`, so restore v1.0.0 content before regenerating the evaluation report: its labels assume the original limits.

---

## Reading PDF and scanned attachments

On **Validate claim**, step 2 accepts a PDF, PNG or JPEG. Pages without a text layer are read with local OCR (RapidOCR, installed by `requirements.txt`; no file leaves the API server).

- **Suggest, then confirm:** each suggested field shows the page and line it came from. Nothing is added to the claim until a person confirms it, and the audit log records which fields they changed.
- **No guessing:** conflicting values, ambiguous dates (`03/04/2026`), unclear statuses and text that is hidden on the page give no suggestion. Lines that look like instructions to the software are ignored and shown.
- **Questions:** passages are found by keyword search plus Ollama embeddings (`nomic-embed-text`) when available. A drafted answer is optional and is shown only if its quote is really in the document; that does not prove the answer is right.
- **Limits:** 5 MB, 10 pages, typed English documents with labels such as `Patient ID:`. Handwriting is not supported. Tested on synthetic documents only.

Try it with [`data/attachments/samples`](data/attachments/samples/README.md).

---

## Optional: Ollama (AI explain on `/findings`)

1. Install and run Ollama.
2. Pull models matching **`apps/api/.env`** (e.g. chat model + **`nomic-embed-text`** for embeddings).
3. Restart **`npm run dev`**.

If Ollama is off, validation, audit, and benchmark still work; **Run AI explain** will fail until Ollama is available.

---

## API reference (short)

| Action | Method | Path |
|--------|--------|------|
| Ingest | POST | `/claims/ingest` (multipart `file`) |
| Validate | POST | `/v1/validate` body `{ "claim": <envelope> }` |
| Stream rules | WebSocket | `/v1/ws/validate?api_key=…` |
| Audit trace | GET | `/v1/audit/trace?claim_id=` |
| Audit verify | GET | `/v1/audit/verify` |
| Human feedback export | GET | `/v1/audit/feedback` |
| HITL route | POST | `/v1/reviews/route` |
| HITL decision | POST | `/v1/reviews/decisions` (reviewer key) |
| Rule catalog | GET | `/v1/rules` |
| Policy | GET | `/v1/policies/{policy_id}` |
| Policy what-if | POST | `/v1/policies/{policy_id}/impact` |
| Policy history | GET | `/v1/policies/{policy_id}/history` |
| Edit policy | PUT | `/v1/policies/{policy_id}` (admin key) |
| Restore policy | POST | `/v1/policies/{policy_id}/rollback` (admin key) |
| Read a document | POST | `/v1/documents/read` |
| Ask about a document | POST | `/v1/documents/ask` |
| Confirm as attachment | POST | `/v1/documents/confirm` |
| JWT token | POST | `/auth/token` |
| Finding analysis | POST | `/analysis/findings/{id}` |

---

## Phase 2 deliverables

| Topic | Location |
|-------|----------|
| Evaluation report | `docs/evaluation/EVALUATION_REPORT.md` |
| Privacy and security | `docs/security/PRIVACY_AND_SECURITY.md` |
| Adversarial split (rulebook edge cases) | `data/evaluation/adversarial/` |
| Validation split (subset of development) | `data/evaluation/validation/` |

Regenerate metrics:

```bash
python scripts/materialize_validation_split.py
cd apps/api
python scripts/make_eval_report.py
```

---

## Bonus features (implemented)

These align with the CSTAM bonus list where applicable:

- **Hash-chained audit log** with verify API and UI export of human overrides (active learning dataset, not auto-retrain).
- **WebSocket** validation stream on the validate page.
- **JWT dashboard** and **Ollama** explanations on seeded findings (administrative guards, no clinical advice).

- **Payer-rule editor** (GUI and API) with impact preview, versioning and audit.
- **PDF and scan reading** (local OCR and cited passage search), confirmed by a person.

Not implemented: full automated retraining pipeline.

---

## Tests

```bash
cd apps/api
.venv\Scripts\activate
python -m pytest tests/ -q
```

(macOS/Linux: `source .venv/bin/activate`)

---

## Repository layout

```
.github/workflows/     automatic checks on every pull request
apps/api/              FastAPI backend
  app/routers/           API addresses
  app/services/          ingest, validation, review, policies, documents
  app/infrastructure/    rule engine (R001-R015), parsers, PDF/OCR, audit log
  tests/                 automatic tests
apps/web/              Next.js website: app/ (pages), components/, lib/ (API calls)
packages/shared-types/ shared TypeScript types
data/                  payer rules, evaluation claims, sample documents (synthetic)
demo-assets/           claims and documents for the demo
docs/                  project guide, demo script, evaluation, security
scripts/               start the project, build test data
outputs/               local audit log (gitignored)
```

Every folder is explained in [docs/FOLDER_STRUCTURE.md](docs/FOLDER_STRUCTURE.md).

Do not commit **`apps/api/.env`**, **`apps/web/.env.local`**, **`outputs/`**, or real patient data.

---

## Data and license

Use only **synthetic** claim data in this repository unless Velodoc provides explicit datasets and sharing rules.
