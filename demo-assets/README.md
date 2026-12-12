# Demo assets

Curated, synthetic inputs for the video walkthrough in [`../docs/SHOWCASE.md`](../docs/SHOWCASE.md).
Everything here is safe to show and contains no real patient data.

## Claims

| File | Claim ID | Policy | What it demonstrates |
|---|---|---|---|
| `claims/claim-clean.json` | `CG-27BFD8541DEB` | EDU-PLUS | Happy path: 12 PASS, 3 NOT_APPLICABLE, outcome **Cleared** |
| `claims/claim-with-issues.json` | `CG-63A3C6B299C0` | EDU-PLUS | Four explainable failures: R003, R005, R006, R007 |
| `claims/claim-ambiguous.json` | `CG-F5F2411AC3AD` | EDU-PLUS | R010 **UNABLE_TO_ASSESS** → human review queue |
| `claims/claim-missing-document.json` | `CG-610536BBB38B` | EDU-BASIC | R010 fails until a supporting document is confirmed |

Each file is a single normalized claim envelope. Upload it on **Validate claim** with the
**Upload file** tab.

## Documents

Read these in the **Supporting documents** panel of `claim-missing-document.json`.

| File | What it shows |
|---|---|
| `documents/digital-final.pdf` | Text PDF, all five fields found with page/line citations, matches line L1 |
| `documents/scanned-final.pdf` | No text layer; OCR reads page 1 and finds the same values |
| `documents/instruction-inside.pdf` | Contains text addressed to the software; the “instruction” is ignored and the status is `draft` |
| `documents/wrong-patient.pdf` | Belongs to a different patient; mismatch warning blocks a clean match |
| `documents/ambiguous-date.pdf` | `03/04/2026` could be March or April, so no service date is suggested |

Document reading runs locally and the first read takes roughly 30–60 seconds. Nothing is added
to the claim until you click **Confirm and add to claim**.

## Other formats (optional tour)

These stay in their original folders because they are part of the evaluation pack:

- `data/evaluation/development/claims.jsonl` → 400 claims
- `data/evaluation/development/csv/` → zip the five CSVs to ingest 400 claims
- `data/synthetic-claims/fhir/valid_bundle.json` → 1 FHIR claim
- `data/synthetic-claims/csv/valid_sample.csv` → 2 legacy CSV claims
