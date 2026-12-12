# Sample supporting documents

Synthetic. Built by `scripts/build_sample_documents.py`.

Upload `claim-missing-document.json` on **Validate claim** (R010 fails), then add one of these:

| File | What it shows |
|---|---|
| `digital-final.pdf` | Text PDF, everything matches the claim |
| `scanned-final.pdf` | Scan with no text layer: needs OCR |
| `draft.pdf` | Matches, but the document is still a draft |
| `wrong-patient.pdf` | Belongs to another patient |
| `ambiguous-date.pdf` | 03/04/2026 could be March or April: no date is suggested |
| `instruction-inside.pdf` | Contains text addressed to the software, which is ignored |
| `hidden-text.pdf` | The file's text layer is invisible on the page: nothing is suggested from it |
