import httpx
import pytest
from fastapi.testclient import TestClient

from app.admin import create_invites
from app.config import Settings
from app.main import create_app


@pytest.fixture
def settings(tmp_path):
    return Settings(
        secret_key="test-secret",
        database_url=f"sqlite:///{(tmp_path / 'test.db').as_posix()}",
        img_cache_dir=str(tmp_path / "imgcache"),
        cors_origins=["http://localhost:5173"],
    )


@pytest.fixture
def make_client(settings):
    def make(transport=None, **overrides):
        for k, v in overrides.items():
            setattr(settings, k, v)
        return TestClient(create_app(settings, transport=transport))

    return make


@pytest.fixture
def client(make_client):
    return make_client()


def new_invites(client, n=1, expires_days=30):
    st = client.app.state
    with st.sessionmaker() as db:
        return create_invites(db, st.settings.secret_key, n, "test", expires_days)


@pytest.fixture
def invite(client):
    return lambda: new_invites(client)[0]


@pytest.fixture
def signup(client):
    """signup(name) -> (login_code, auth headers) for a brand-new user."""

    def go(name="Ada", device="Laptop"):
        code = new_invites(client)[0]
        r = client.post("/api/auth/redeem", json={"invite_code": code, "name": name, "device_name": device})
        assert r.status_code == 200, r.text
        j = r.json()
        return j["login_code"], {"Authorization": f"Bearer {j['token']}"}

    return go


def mock_transport(handler):
    return httpx.MockTransport(handler)
