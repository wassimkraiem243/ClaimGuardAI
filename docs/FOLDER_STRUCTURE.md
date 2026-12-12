# Repository structure

Where everything is, and where to add something new. For how it all works, read [PROJECT_GUIDE.md](PROJECT_GUIDE.md).

## The whole repository

```
ClaimGuardAI/
├── .github/workflows/
│   └── checks.yml              # Automatic tests and website checks on every pull request
├── apps/
│   ├── api/                    # Backend (FastAPI, Python)
│   └── web/                    # Website (Next.js, TypeScript)
├── packages/
│   └── shared-types/           # Shared TypeScript types
├── data/
│   ├── payer-rules/            # rules.json, policies.json, services.json
│   ├── evaluation/             # Labelled claims: development, validation, adversarial
│   ├── synthetic-claims/       # Small CSV and FHIR examples
│   └── attachments/samples/    # Example PDFs and scans
├── demo-assets/                # Claims and documents used in the demo
├── docs/                       # Guide, demo script, evaluation, security, brief
├── scripts/                    # Start the project, build test data
├── Conceptions/                # Early planning
├── docker-compose.yml          # Postgres with pgvector
├── package.json                # npm workspaces and `npm run dev`
└── README.md
```

## Backend: `apps/api/`

```
apps/api/
├── app/
│   ├── main.py                 # Creates the API and connects the routes
│   ├── config.py               # Settings from .env
│   ├── deps.py, security.py    # Keys, roles, login tokens
│   ├── routers/                # API addresses: receive and answer only
│   ├── services/               # The work: ingest, validate, review, policies, documents
│   ├── infrastructure/
│   │   ├── rule_engine/        # The 15 payer rules
│   │   │   ├── core/           # Runs the rules, hashes the input
│   │   │   ├── rules/          # One file per rule: r001 to r015
│   │   │   ├── domain/         # Claim, policy and result models
│   │   │   ├── stores/         # Loads rules and policies
│   │   │   ├── reporting/      # Findings and escalation
│   │   │   ├── utils/          # Dates, decimals, JSON pointers
│   │   │   └── audit_hook.py   # Logs every run
│   │   ├── parsers/            # JSONL, CSV ZIP, FHIR, CSV
│   │   ├── documents/          # PDF and OCR reading, field suggestions, search
│   │   ├── audit_log.py        # Hash-chained audit log
│   │   ├── ollama.py           # Local AI models
│   │   └── safety.py           # Filter for medical advice
│   ├── domain/, mappers/       # Shared models and conversions
│   ├── db/, repositories/      # Postgres access
│   └── cli/                    # Create a user
├── db/migrations/              # SQL migrations (dashboard tables)
├── migrations/                 # Alembic migrations (claims, audit, users)
├── scripts/                    # Migrations, demo data, evaluation report
└── tests/                      # Automatic tests
```

Requests go one way: **router → service → infrastructure**. Rules contain no web or database code.

## Website: `apps/web/`

```
apps/web/
├── app/                        # One folder per page
│   ├── page.tsx                # Validate a claim (main page)
│   ├── audit/                  # Audit log and export
│   ├── policies/               # Payer-rule editor
│   ├── evaluation/             # Benchmark results
│   ├── findings/               # AI explanations (demo)
│   ├── security/, guides/      # Information pages
│   └── layout.tsx, globals.css
├── components/                 # PreSubmissionFlow, DocumentPanel, HumanReviewPanel...
├── lib/                        # Functions that call the API
└── next.config.ts              # Sends /api to the backend
```

## Documents: `docs/`

| Path | Contents |
|---|---|
| [PROJECT_GUIDE.md](PROJECT_GUIDE.md) | Complete explanation of the project |
| [SHOWCASE.md](SHOWCASE.md) | Demo script, step by step |
| [evaluation/EVALUATION_REPORT.md](evaluation/EVALUATION_REPORT.md) | Accuracy results and limits |
| [security/PRIVACY_AND_SECURITY.md](security/PRIVACY_AND_SECURITY.md) | Threats, access and privacy |
| [architecture/data-flow.md](architecture/data-flow.md) | First version of the ingestion design |
| [challenge/CSTAM_VELODOC_BRIEF.md](challenge/CSTAM_VELODOC_BRIEF.md) | Challenge brief |

## Where do I add...?

| New thing | Place |
|---|---|
| A rule | `apps/api/app/infrastructure/rule_engine/rules/`, its text in `data/payer-rules/rules.json`, and a test |
| A file format | `apps/api/app/infrastructure/parsers/`, selected in `services/ingest_claim.py` |
| An API address | `apps/api/app/routers/`, with the work in `services/` |
| A page | `apps/web/app/<name>/page.tsx`, with the link in `components/Sidebar.tsx` |
| A test | `apps/api/tests/` |

## Never commit

Real patient data, `apps/api/.env`, `apps/web/.env.local`, or `outputs/` (the local audit log).
