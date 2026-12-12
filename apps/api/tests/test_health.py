from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_health_reports_setup_diagnostics():
    r = client.get("/health")

    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok"
    assert isinstance(body["jwt_configured"], bool)
    assert isinstance(body["reviewer_keys_configured"], bool)
    assert body["database"] in {"ok", "unavailable"}
