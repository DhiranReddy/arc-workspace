"""Two-step sign-in: a code from an authenticator app after the password."""

import time
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
from urllib.parse import parse_qs, urlparse

from fastapi.testclient import TestClient

from app import totp
from app.main import app
from app.store import store

PASSWORD = "correct horse battery"


def code(secret, at=None):
    return totp._code(secret, int((at or time.time()) // totp.STEP))


def turned_on(client):
    ada = client.post(
        "/auth/signup",
        json={
            "name": "Ada",
            "email": "ada@example.com",
            "password": PASSWORD,
        },
    ).json()
    headers = {"Authorization": f"Bearer {ada['access_token']}"}
    setup = client.post("/auth/2fa/setup", headers=headers).json()
    assert setup["link"].startswith("otpauth://totp/Arc%3Aada%40example.com?")
    wrong = client.post(
        "/auth/2fa/enable", headers=headers, json={"code": "000000", "password": PASSWORD}
    )
    assert wrong.status_code == 400
    wrong_password = client.post(
        "/auth/2fa/enable",
        headers=headers,
        json={"code": code(setup["secret"]), "password": "wrong password"},
    )
    assert wrong_password.status_code == 401
    # A step earlier than now, so the next code is new and not a replay.
    enabled = client.post(
        "/auth/2fa/enable",
        headers=headers,
        json={"code": code(setup["secret"], time.time() - 30), "password": PASSWORD},
    )
    return headers, setup["secret"], enabled.json()["recovery_codes"]


def test_rfc_6238_codes() -> None:
    # The RFC's own SHA-1 example: secret "12345678901234567890", 59 seconds.
    import base64

    secret = base64.b32encode(b"12345678901234567890").decode()
    assert totp._code(secret, 59 // 30) == "287082"


def test_authenticator_accepts_one_step_of_clock_skew_but_not_two() -> None:
    secret = totp.new_secret()
    now = 300 * totp.STEP
    assert totp.accepted_step(secret, totp._code(secret, 299), 0, now) == 299
    assert totp.accepted_step(secret, totp._code(secret, 301), 0, now) == 301
    assert totp.accepted_step(secret, totp._code(secret, 298), 0, now) is None
    assert totp.accepted_step(secret, totp._code(secret, 302), 0, now) is None


def test_the_same_two_factor_code_cannot_complete_concurrent_challenges() -> None:
    client = TestClient(app)
    _, secret, _ = turned_on(client)
    challenge = client.post(
        "/auth/login", json={"email": "ada@example.com", "password": PASSWORD}
    ).json()["challenge"]
    current = code(secret)
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(
            pool.map(
                lambda _: client.post(
                    "/auth/2fa/verify", json={"challenge": challenge, "code": current}
                ),
                range(2),
            )
        )
    assert sorted(response.status_code for response in responses) == [200, 401]


def test_authenticator_uri_encodes_account_path_delimiters() -> None:
    uri = totp.setup_link("JBSWY3DPEHPK3PXP", "ada/name@example.com", "Arc")
    assert urlparse(uri).path == "/Arc%3Aada%2Fname%40example.com"
    assert parse_qs(urlparse(uri).query) == {
        "secret": ["JBSWY3DPEHPK3PXP"],
        "issuer": ["Arc"],
    }


def test_signing_in_asks_for_the_code_and_a_code_works_once() -> None:
    client = TestClient(app)
    headers, secret, _ = turned_on(client)

    first = client.post("/auth/login", json={"email": "ada@example.com", "password": PASSWORD})
    assert first.json()["two_factor"] is True and "access_token" not in first.json()
    challenge = first.json()["challenge"]
    wrong = client.post("/auth/2fa/verify", json={"challenge": challenge, "code": "123456"})
    now = code(secret)
    right = client.post("/auth/2fa/verify", json={"challenge": challenge, "code": now})
    again = client.post("/auth/2fa/verify", json={"challenge": challenge, "code": now})

    assert wrong.status_code == 401
    assert right.status_code == 200 and right.json()["user"]["two_factor"] is True
    assert again.status_code == 401  # replayed
    assert (
        client.get(
            "/auth/me", headers={"Authorization": f"Bearer {right.json()['access_token']}"}
        ).status_code
        == 200
    )


def test_a_recovery_code_works_once_and_turning_off_needs_both() -> None:
    client = TestClient(app)
    headers, secret, recovery = turned_on(client)
    challenge = client.post(
        "/auth/login", json={"email": "ada@example.com", "password": PASSWORD}
    ).json()["challenge"]

    used = client.post("/auth/2fa/verify", json={"challenge": challenge, "code": recovery[0]})
    reused = client.post("/auth/2fa/verify", json={"challenge": challenge, "code": recovery[0]})
    no_code = client.post(
        "/auth/2fa/disable", headers=headers, json={"password": PASSWORD, "code": "000000"}
    )
    off = client.post(
        "/auth/2fa/disable", headers=headers, json={"password": PASSWORD, "code": recovery[1]}
    )
    plain = client.post("/auth/login", json={"email": "ada@example.com", "password": PASSWORD})

    assert used.status_code == 200 and reused.status_code == 401
    assert no_code.status_code == 401
    assert off.json()["two_factor"] is False
    assert "access_token" in plain.json()


def test_changing_two_factor_ends_every_other_signed_in_device() -> None:
    client = TestClient(app)
    signup = client.post(
        "/auth/signup",
        json={
            "name": "Ada",
            "email": "ada@example.com",
            "password": PASSWORD,
        },
    ).json()
    current = {"Authorization": f"Bearer {signup['access_token']}"}
    other_token = client.post(
        "/auth/login",
        json={
            "email": "ada@example.com",
            "password": PASSWORD,
        },
    ).json()["access_token"]
    other = {"Authorization": f"Bearer {other_token}"}

    setup = client.post("/auth/2fa/setup", headers=current).json()
    enabled = client.post(
        "/auth/2fa/enable",
        headers=current,
        json={"code": code(setup["secret"], time.time() - 30), "password": PASSWORD},
    )

    assert enabled.status_code == 200
    assert client.get("/auth/me", headers=current).status_code == 200
    assert client.get("/auth/me", headers=other).status_code == 401

    signed_in = client.post(
        "/auth/login",
        json={
            "email": "ada@example.com",
            "password": PASSWORD,
        },
    ).json()
    challenge = signed_in["challenge"]
    fresh = client.post(
        "/auth/2fa/verify",
        json={
            "challenge": challenge,
            "code": code(setup["secret"]),
        },
    ).json()
    fresh_headers = {"Authorization": f"Bearer {fresh['access_token']}"}
    recovery = enabled.json()["recovery_codes"][0]
    disabled = client.post(
        "/auth/2fa/disable",
        headers=fresh_headers,
        json={
            "password": PASSWORD,
            "code": recovery,
        },
    )

    assert disabled.status_code == 200
    assert client.get("/auth/me", headers=fresh_headers).status_code == 200
    assert client.get("/auth/me", headers=current).status_code == 401


def test_a_reset_link_and_a_provider_still_ask_for_the_code() -> None:
    from app.auth import create_reset_token
    from app.config import settings
    from app.routers import oauth

    client = TestClient(app)
    _, secret, _ = turned_on(client)
    token = create_reset_token(store.find_user_by_email("ada@example.com"))
    reset = client.post("/auth/reset-password", json={"token": token, "password": "a new one 123"})
    assert reset.json()["two_factor"] is True

    def call(url, data=None, token=""):
        if url.endswith("/access_token"):
            return {"access_token": "t"}
        if url.endswith("/user"):
            return {"login": "ada"}
        return [{"email": "ada@example.com", "primary": True, "verified": True}]

    with patch.multiple(settings, github_client_id="id", github_client_secret="secret"):
        started = client.get("/auth/oauth/github/start", follow_redirects=False)
        state = parse_qs(urlparse(started.headers["location"]).query)["state"][0]
        with patch.object(oauth, "_call", call):
            back = client.get(
                f"/auth/oauth/github/callback?code=c&state={state}", follow_redirects=False
            )
    fragment = parse_qs(urlparse(back.headers["location"]).fragment)
    assert "oauth" not in fragment and "oauth-2fa" in fragment


def test_the_data_export_never_carries_the_secret() -> None:
    client = TestClient(app)
    headers, secret, recovery = turned_on(client)
    exported = client.get("/auth/me/export", headers=headers)
    assert exported.status_code == 200
    assert secret not in exported.text and "totp" not in exported.text
