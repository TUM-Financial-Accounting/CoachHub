from datetime import timedelta

import pytest

import email_service
import models
import security


def register(client, email="new@x.de", password="secret123", name="New Coach"):
    return client.post("/register", json={"email": email, "password": password, "full_name": name})


def login(client, email="new@x.de", password="secret123"):
    return client.post("/login", json={"email": email, "password": password})


def bearer(res):
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


@pytest.fixture
def mailbox(monkeypatch):
    sent = {}
    monkeypatch.setattr(email_service.config, "RESEND_API_KEY", "key")
    monkeypatch.setattr(email_service, "send_verification_email", lambda to, token: sent.update(verify=token))
    monkeypatch.setattr(email_service, "send_reset_password_email", lambda to, token: sent.update(reset=token))
    return sent


def test_register_login_and_me(client):
    created = register(client)
    assert created.status_code == 200
    assert created.json()["email"] == "new@x.de"
    assert register(client).status_code == 400

    res = login(client)
    assert res.status_code == 200
    assert res.json()["user"] == {"email": "new@x.de", "full_name": "New Coach", "role": "coach"}
    assert "access_token" in res.cookies

    assert client.get("/me", headers=bearer(res)).json() == {"email": "new@x.de", "full_name": "New Coach", "role": "coach"}


def test_email_case_cannot_create_a_second_account(client, db):
    register(client)
    assert register(client, email="NEW@X.de").status_code == 400
    assert db.query(models.User).count() == 1
    assert login(client, email=" New@X.DE ").status_code == 200


def test_register_validates_email_and_password(client):
    assert register(client, email="not-an-email").status_code == 400
    assert register(client, password="short").status_code == 400


def test_wrong_password_is_rejected(client):
    register(client)
    assert login(client, password="wrong").status_code == 401
    assert login(client, email="nobody@x.de").status_code == 401


def test_login_is_rate_limited(client):
    register(client)
    codes = [login(client, password="wrong").status_code for _ in range(11)]
    assert codes[:10] == [401] * 10 and codes[10] == 429
    assert login(client).status_code == 429


def test_rate_limits_follow_the_client_behind_the_proxy(client):
    # Railway's proxy appends the real client; a guessing client must not lock out the owner elsewhere.
    register(client)
    attacker = {"X-Forwarded-For": "1.1.1.1"}
    for _ in range(10):
        client.post("/login", json={"email": "new@x.de", "password": "wrong"}, headers=attacker)
    assert client.post("/login", json={"email": "new@x.de", "password": "wrong"}, headers=attacker).status_code == 429
    spoofed = {"X-Forwarded-For": "9.9.9.9, 1.1.1.1"}
    assert client.post("/login", json={"email": "new@x.de", "password": "secret123"}, headers=spoofed).status_code == 429
    owner = {"X-Forwarded-For": "2.2.2.2"}
    assert client.post("/login", json={"email": "new@x.de", "password": "secret123"}, headers=owner).status_code == 200


def test_logout_revokes_the_token(client):
    # Own email: the blacklist is process-wide and same-second tokens are identical.
    register(client, email="logout@x.de")
    headers = bearer(login(client, email="logout@x.de"))
    assert client.post("/logout", headers=headers).status_code == 200
    assert client.get("/me", headers=headers).status_code == 401


def test_scoped_tokens_are_not_sessions(client):
    register(client, email="scope@x.de")
    token = security.create_access_token({"sub": "scope@x.de", "scope": "admin"})
    assert client.get("/me", headers={"Authorization": f"Bearer {token}"}).status_code == 401


def test_password_reset_flow(client, db, mailbox):
    register(client)
    db.query(models.User).update({"is_verified": True})
    db.commit()
    assert client.post("/forgot-password", json={"email": "NEW@x.de"}).status_code == 200
    token = mailbox["reset"]
    assert db.query(models.User).one().reset_token == security.hash_token(token)

    assert client.post("/reset-password", json={"token": "bogus", "new_password": "longenough"}).status_code == 400
    assert client.post("/reset-password", json={"token": token, "new_password": "short"}).status_code == 400
    assert client.post("/reset-password", json={"token": token, "new_password": "changed12"}).status_code == 200
    assert client.post("/reset-password", json={"token": token, "new_password": "again1234"}).status_code == 400
    assert login(client).status_code == 401
    assert login(client, password="changed12").status_code == 200


def test_expired_reset_token_is_rejected(client, db, mailbox):
    register(client)
    client.post("/forgot-password", json={"email": "new@x.de"})
    user = db.query(models.User).one()
    user.reset_token_expires = models.utcnow() - timedelta(minutes=1)
    db.commit()
    assert client.post("/reset-password", json={"token": mailbox["reset"], "new_password": "longenough"}).status_code == 400


def test_mail_alone_does_not_lock_new_accounts_out(client, mailbox):
    # A test sender cannot reach new coaches, so verification is only enforced when switched on.
    assert register(client).status_code == 200
    assert login(client).status_code == 200
    assert "verify" not in mailbox


def test_with_verification_on_accounts_must_be_verified(client, db, mailbox, monkeypatch):
    monkeypatch.setenv("REQUIRE_EMAIL_VERIFICATION", "1")
    assert register(client).status_code == 200
    assert login(client).status_code == 403
    # A taken address answers like a fresh one, so sign-up does not reveal accounts.
    again = register(client, email="New@x.de")
    assert again.status_code == 200 and db.query(models.User).count() == 1

    token = mailbox["verify"]
    assert db.query(models.User).one().verification_token == security.hash_token(token)
    assert client.post("/verify-email", json={"token": "bogus"}).status_code == 400
    assert client.post("/verify-email", json={"token": token}).status_code == 200
    assert client.post("/verify-email", json={"token": token}).status_code == 400
    assert login(client).status_code == 200
