from fastapi import APIRouter, Depends, HTTPException

from app.deps import Principal, require_admin, require_api_key
from app.infrastructure.audit_log import AuditError
from app.services import policy_admin as svc

router = APIRouter(prefix="/v1/policies", tags=["payer policies"])


def _http(fn):
    try:
        return fn()
    except svc.PolicyNotFound as e:
        raise HTTPException(404, f"no such policy or version: {e}") from e
    except svc.PolicyConflict as e:
        raise HTTPException(409, str(e)) from e
    except AuditError as e:
        raise HTTPException(503, f"audit log unavailable; policy NOT changed ({e})") from e
    except ValueError as e:
        raise HTTPException(422, str(e)) from e


@router.get("", dependencies=[Depends(require_api_key)])
def list_policies():
    return svc.list_policies()


@router.get("/{policy_id}/history", dependencies=[Depends(require_api_key)])
def policy_history(policy_id: str):
    return _http(lambda: svc.history(policy_id))


@router.get("/{policy_id}/versions/{version}", dependencies=[Depends(require_api_key)])
def policy_version(policy_id: str, version: str):
    return _http(lambda: svc.get_version(policy_id, version))


@router.post("/{policy_id}/impact", dependencies=[Depends(require_api_key)])
def policy_impact(policy_id: str, draft: svc.PolicyDraft):
    """What-if: findings that would change on the development claims if this draft went live. Saves nothing."""
    return _http(lambda: svc.impact(policy_id, draft))


@router.put("/{policy_id}")
def update_policy(policy_id: str, body: svc.PolicyUpdate, principal: Principal = Depends(require_admin)):
    return _http(lambda: svc.update_policy(policy_id, body, principal.actor))


@router.post("/{policy_id}/rollback")
def rollback_policy(policy_id: str, body: svc.PolicyRollback, principal: Principal = Depends(require_admin)):
    return _http(lambda: svc.rollback_policy(policy_id, body, principal.actor))
