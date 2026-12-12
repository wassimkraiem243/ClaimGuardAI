import os

from fastapi import APIRouter
from sqlalchemy import create_engine, text

from app.config import settings

router = APIRouter(tags=["health"])


@router.get("/")
def root():
    return {
        "service": "ClaimGuard AI API",
        "docs": "/docs",
        "health": "/health",
        "ingest": "POST /claims/ingest (multipart file, header x-api-key)",
        "validate": "POST /v1/validate (JSON body, header x-api-key)",
    }


def _database_status() -> str:
    """Best-effort Postgres check with a short timeout so /health stays responsive."""
    engine = create_engine(
        settings.database_url,
        pool_pre_ping=True,
        connect_args={"connect_timeout": 2},
    )
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
        return "ok"
    except Exception:
        return "unavailable"
    finally:
        engine.dispose()


@router.get("/health")
def health():
    jwt_secret = (
        settings.claimguard_jwt_secret or os.environ.get("CLAIMGUARD_JWT_SECRET") or ""
    ).strip()
    return {
        "status": "ok",
        "jwt_configured": bool(jwt_secret),
        "reviewer_keys_configured": bool(settings.reviewer_keys.strip()),
        "database": _database_status(),
    }
