"""Supporting documents (PDF, PNG, JPEG): read, ask, confirm. Nothing here changes a claim or a rule result."""
import json

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from starlette.concurrency import run_in_threadpool

from app.deps import require_api_key
from app.infrastructure.audit_log import AuditError
from app.infrastructure.documents.reader import MAX_BYTES, DocumentRejected
from app.services import document_reading as svc

router = APIRouter(prefix="/v1/documents", tags=["documents"], dependencies=[Depends(require_api_key)])


async def _bytes(file: UploadFile) -> bytes:
    raw = await file.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise HTTPException(413, "The file is too large (limit: 5 MB)")
    return raw


def _claim(text: str) -> dict | None:
    if not text.strip():
        return None
    try:
        claim = json.loads(text)
    except (ValueError, RecursionError) as e:
        raise HTTPException(422, "claim is not valid JSON") from e
    lines = claim.get("lines") if isinstance(claim, dict) else None
    if not isinstance(claim, dict) or not isinstance(lines or [], list) or any(not isinstance(x, dict) for x in lines or []):
        raise HTTPException(422, "claim must be a claim envelope")
    return claim


@router.post("/read")
async def read(file: UploadFile = File(...), claim: str = Form("")):
    raw, envelope = await _bytes(file), _claim(claim)
    try:
        return await run_in_threadpool(svc.read, raw, envelope)
    except DocumentRejected as e:
        raise HTTPException(422, str(e)) from e
    except (AuditError, OSError) as e:
        raise HTTPException(503, "The audit log is unavailable, so the document was not processed") from e


@router.post("/ask")
async def ask(file: UploadFile = File(...), question: str = Form(min_length=3, max_length=300),
              draft_answer: bool = Form(False)):
    raw = await _bytes(file)
    try:
        entry = await run_in_threadpool(svc.load_for_question, raw)
    except DocumentRejected as e:
        raise HTTPException(422, str(e)) from e
    return await svc.ask(entry, question, draft_answer)


@router.post("/confirm")
def confirm(req: svc.ConfirmRequest):
    try:
        return svc.confirm(req)
    except svc.DocumentExpired as e:
        raise HTTPException(409, str(e)) from e
    except (AuditError, OSError) as e:  # before ValueError: AuditError is a subclass of it
        raise HTTPException(503, "The audit log is unavailable, so the attachment was not added") from e
    except ValueError as e:
        raise HTTPException(422, str(e)) from e
