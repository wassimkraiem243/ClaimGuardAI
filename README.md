# ClaimGuard AI

Human-supervised agentic copilot for **healthcare claim pre-validation** (CSTAM-VELODOC × Velodoc Amazit).

Monorepo: **FastAPI** (`apps/api`), **Next.js** (`apps/web`), shared DTOs (`packages/shared-types`), Postgres (pgvector). Ingest synthetic claims (JSONL, pack CSV zip, FHIR), normalize to the teaching claim envelope, run **R001–R015**, optional LLM on seeded dashboard findings.

Details for developers: [PROJECT_REFERENCE.md](PROJECT_REFERENCE.md) · Challenge brief: [docs/challenge/CSTAM_VELODOC_BRIEF.md](docs/challenge/CSTAM_VELODOC_BRIEF.md)

## Prerequisites

- Node.js ≥ 18, npm 10+
- Python ≥ 3.11
- Docker or Podman (Postgres for dashboard / seed data)
- Optional: [Ollama](https://ollama.com) for LLM finding analysis on `/findings`

## Install and run

From the repository root:

```bash
npm install

docker compose up -d

cd apps/api
python -m venv .venv
# Windows:
.venv\Scripts\activate
# macOS/Linux:
# source .venv/bin/activate

copy .env.example .env
docker compose up -d
pip install -r requirements.txt
python scripts/apply_migrations.py
python scripts/seed.py
cd ../..

npm run dev
```

**Postgres port (Windows):** Compose publishes Postgres on **5433** (same as `DATABASE_URL` in `apps/api/.env.example`). The DB image includes **pgvector** (required by SQL migration `20260714140845_add_ai_analysis_tables`). If `docker compose up` fails with *bind* / *access permissions*, another service may be using 5433 — stop it or set `ports: ["5434:5432"]` in `docker-compose.yml` and update `DATABASE_URL` accordingly. After changing the DB image, recreate the volume once: `docker compose down -v && docker compose up -d`. The pre-submission validate flow (ingest + R001–R015) does **not** require Postgres.

| Service | URL |
|---------|-----|
| Web UI | http://localhost:4000 |
| API (OpenAPI) | http://localhost:4001/docs |
| Pre-submission flow | http://localhost:4000/ |
| Audit & feedback | http://localhost:4000/audit |
| AI findings (JWT demo) | http://localhost:4000/findings |

**Jury demo script:** [docs/SHOWCASE.md](docs/SHOWCASE.md)

Copy `apps/web/.env.example` to `apps/web/.env.local` and set `NEXT_PUBLIC_REVIEWER_API_KEY=reviewer-dev-key` to enable override buttons in the UI.

API requests need header **`x-api-key: dev-local-key`** (default in `apps/api/.env` and `NEXT_PUBLIC_API_KEY` for the web app).

### Start the backend (API only)

From repo root (after `apps/api` venv + `pip install -r requirements.txt` + `copy .env.example .env`):

```bash
npm run dev:api
```

Check:

| URL | Expected |
|-----|----------|
| http://localhost:4001/ | JSON with links to `/docs`, `/health`, ingest/validate paths |
| http://localhost:4001/health | `{"status":"ok"}` |
| http://localhost:4001/docs | Swagger UI |

`{"detail":"Not Found"}` on a random path is normal. Upload **claims** through the **web UI** at http://localhost:4000 (run `npm run dev` for UI + API), or `POST http://localhost:4001/claims/ingest` with header `x-api-key: dev-local-key` and form field `file` (use `data/evaluation/development/claims.jsonl`, not a lone `claims.csv`).

### Phase 1 user flow (UI)

1. Open **Validate claim** in the sidebar.
2. **Ingest** a file: `.jsonl` (pack envelope), `.zip` (pack `csv/` folder), or `.json` (pack FHIR bundle / single envelope).
3. Review the normalized **envelope**, then **Run validation** → 15 rule results (optional WebSocket streaming).
4. Use **Human-in-the-loop** controls to confirm/dismiss findings; open **Audit trail** for hash-chain verification.
5. Optional: JWT dashboard at `/findings` for seeded findings + LLM explain (Ollama).

### Editing payer rules

Open **Payer rules** (`/policies`) to change a policy without touching code: preview which findings would change on the development claims, then save. Saves need an **admin** key. Add one to `REVIEWER_KEYS` in `apps/api/.env` (comma-separated `key:actor:role`) and restart the API:

```
REVIEWER_KEYS=<reviewer-key>:demo.reviewer:reviewer,<admin-key>:demo.admin:admin
```

Every save or restore creates a new policy version, is written to the audit log, and applies immediately. It updates `data/payer-rules/policies.json`, so restore v1.0.0 content before regenerating the evaluation report: its labels assume the original limits.

### Reading PDF and scanned attachments

On **Validate claim**, step 2 accepts a PDF, PNG or JPEG. Pages without a text layer are read with local OCR (RapidOCR, installed by `requirements.txt`; no file leaves the API server).

- **Suggest, then confirm:** each suggested field shows the page and line it came from. Nothing is added to the claim until a person confirms it, and the audit log records which fields they changed.
- **No guessing:** conflicting values, ambiguous dates (`03/04/2026`), unclear statuses and text that is hidden on the page give no suggestion. Lines that look like instructions to the software are ignored and shown.
- **Questions:** passages are found by keyword search plus Ollama embeddings (`nomic-embed-text`) when available. A drafted answer is optional and is shown only if its quote is really in the document; that does not prove the answer is right.
- **Limits:** 5 MB, 10 pages, typed English documents with labels such as `Patient ID:`. Handwriting is not supported. Tested on synthetic documents only.

Try it with [`data/attachments/samples`](data/attachments/samples/README.md).

### API-only (curl / Swagger)

| Step | Method | Path |
|------|--------|------|
| Ingest | `POST` | `/claims/ingest` (multipart `file`) |
| Validate | `POST` | `/v1/validate` body `{ "claim": <envelope> }` |
| Stream validate | WebSocket | `/v1/ws/validate?api_key=…` |
| Audit trace | `GET` | `/v1/audit/trace?claim_id=` |
| Audit verify | `GET` | `/v1/audit/verify` |
| HITL route | `POST` | `/v1/reviews/route` |
| HITL decision | `POST` | `/v1/reviews/decisions` (reviewer key) |
| Rules | `GET` | `/v1/rules` |
| Policy | `GET` | `/v1/policies/{policy_id}` |
| Policy what-if | `POST` | `/v1/policies/{policy_id}/impact` |
| Policy history | `GET` | `/v1/policies/{policy_id}/history` |
| Edit policy | `PUT` | `/v1/policies/{policy_id}` (admin key) |
| Restore policy | `POST` | `/v1/policies/{policy_id}/rollback` (admin key) |
| Read a document | `POST` | `/v1/documents/read` |
| Ask about a document | `POST` | `/v1/documents/ask` |
| Confirm as attachment | `POST` | `/v1/documents/confirm` |

Synthetic evaluation data: `data/evaluation/development/` (claims, expected results, CSV, FHIR bundles). Rule catalogue: `data/payer-rules/`.

## Phase 2 — integration, benchmark, HITL, security

| Deliverable | Location |
|-------------|----------|
| Evaluation report (F1, false-alarm rate, latency) | `docs/evaluation/EVALUATION_REPORT.md` (+ `metrics.json`) |
| Privacy & security note | `docs/security/PRIVACY_AND_SECURITY.md` |
| Validation split (50 claims) | `data/evaluation/validation/` (generate below) |
| Reviewer routing & decisions | `POST /v1/reviews/route`, `POST /v1/reviews/decisions` (reviewer key) |

Regenerate the validation split and evaluation report:

```bash
python scripts/materialize_validation_split.py
cd apps/api
python scripts/make_eval_report.py
```

HITL smoke test (after `npm run dev`):

1. `POST /v1/validate` with a claim envelope (`x-api-key: dev-local-key`).
2. `POST /v1/reviews/route` with the same envelope → inspect `queue` / `escalation_*`.
3. `POST /v1/reviews/decisions` with `x-api-key: reviewer-dev-key` (see `.env.example`) and `original_status` matching the validated row.

## Tests

```bash
cd apps/api
.venv\Scripts\activate
python -m pytest tests/ -q
```

Pack gold scoring (optional): generate predictions with the rule engine, then use the official pack `src/evaluate.py` against `data/evaluation/development/expected_results.jsonl` (see pack doc `06_Setup_and_First_Run.md`).

## Repository layout

```
apps/api/          FastAPI — ingest, rule engine, validation, audit hook
apps/web/          Next.js — dashboard, findings, Phase 1 flow
packages/shared-types/
data/              synthetic claims, payer-rules, evaluation splits
docs/              challenge brief, ingestion data-flow (public)
```

Root **`npm run dev`** starts API (4001) and web (4000). Python dependencies are **not** npm workspaces — install `apps/api/requirements.txt` separately.

Do not commit `apps/api/.env`, `outputs/`, or real patient data.

## License / data

Use only **synthetic** claim data in this repository unless Velodoc provides explicit datasets and sharing rules.
