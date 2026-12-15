from datetime import timedelta

import database
import models


def _share(owner, member):
    invite = owner.post(f"/teams/{owner.team['id']}/invites", json={"email": member.email})
    assert invite.status_code == 200, invite.text
    res = member.post(f"/invites/{invite.json()['id']}/accept")
    assert res.status_code == 200, res.text
    return invite.json()


def test_invite_accept_makes_the_team_readable(make_coach):
    a, b = make_coach("a@x"), make_coach("b@x")
    player = a.player()
    match = a.match()
    session = a.session()
    a.event()
    team_id = a.team["id"]
    assert b.get("/matches", params={"team_id": team_id}).status_code == 404

    pending = b.get("/invites").json()
    assert pending == []
    invite = a.post(f"/teams/{team_id}/invites", json={"email": "B@X"}).json()
    [shown] = b.get("/invites").json()
    assert shown["team_name"] == a.team["name"] and shown["invited_by"] == "a@x"
    assert b.post(f"/invites/{invite['id']}/accept").status_code == 200

    assert [p["id"] for p in b.get("/players", params={"team_id": team_id}).json()] == [player["id"]]
    assert [m["id"] for m in b.get("/matches", params={"team_id": team_id}).json()] == [match["id"]]
    assert [s["id"] for s in b.get("/training_sessions", params={"team_id": team_id}).json()] == [session["id"]]
    assert len(b.get("/events", params={"team_id": team_id}).json()) == 1
    assert b.get(f"/matches/{match['id']}/substitutions").status_code == 200
    assert b.get(f"/matches/{match['id']}/events").status_code == 200
    assert b.get(f"/training_sessions/{session['id']}/attendance").status_code == 200
    assert b.get("/stats/ratings", params={"team_id": team_id}).status_code == 200
    assert b.get("/exercises", params={"team_id": team_id}).status_code == 200

    teams = {t["id"]: t for t in b.get("/teams/accessible").json()}
    assert teams[team_id]["is_owner"] is False and teams[team_id]["owner_name"] == "a@x"
    assert teams[team_id]["season_name"] == "2026/27"
    assert teams[b.team["id"]]["is_owner"] is True
    assert b.get("/invites").json() == []


def test_members_cannot_write(make_coach):
    a, b = make_coach("a@x"), make_coach("b@x")
    match = a.match()
    session = a.session()
    _share(a, b)
    team_id = a.team["id"]
    assert b.post("/matches", json={"opponent": "x", "date": "2026-09-01", "time": "10:00", "location": "",
                                    "team_id": team_id, "season_id": a.season["id"]}).status_code == 404
    assert b.delete(f"/matches/{match['id']}").status_code == 404
    assert b.put(f"/training_sessions/{session['id']}/attendance", json={"records": []}).status_code == 404
    assert b.post("/exercises", params={"team_id": team_id}, json={"name": "x", "intensity": "Low", "description": "d"}).status_code == 404
    assert b.put(f"/teams/{team_id}", json={"name": "mine now"}).status_code == 404
    assert b.delete(f"/teams/{team_id}").status_code == 404
    assert b.post(f"/teams/{team_id}/invites", json={"email": "c@x"}).status_code == 404


def test_outsiders_still_get_404(make_coach):
    a, b, c = (make_coach(e) for e in ("a@x", "b@x", "c@x"))
    match = a.match()
    _share(a, b)
    assert c.get("/matches", params={"team_id": a.team["id"]}).status_code == 404
    assert c.get(f"/matches/{match['id']}/substitutions").status_code == 404
    assert c.get(f"/teams/{a.team['id']}/members").status_code == 404
    assert a.team["id"] not in {t["id"] for t in c.get("/teams/accessible").json()}


def test_invites_belong_to_the_invited_email(make_coach):
    a, b, c = (make_coach(e) for e in ("a@x", "b@x", "c@x"))
    invite = a.post(f"/teams/{a.team['id']}/invites", json={"email": "b@x"}).json()
    assert c.post(f"/invites/{invite['id']}/accept").status_code == 404
    assert a.post(f"/teams/{a.team['id']}/invites", json={"email": "b@x"}).status_code == 409
    assert a.post(f"/teams/{a.team['id']}/invites", json={"email": "a@x"}).status_code == 400
    assert a.post(f"/teams/{a.team['id']}/invites", json={"email": "nope"}).status_code == 400

    assert c.delete(f"/team_invites/{invite['id']}").status_code == 404
    assert a.delete(f"/team_invites/{invite['id']}").status_code == 200
    assert b.post(f"/invites/{invite['id']}/accept").status_code == 404


def test_decline_and_expiry(make_coach):
    a, b = make_coach("a@x"), make_coach("b@x")
    invite = a.post(f"/teams/{a.team['id']}/invites", json={"email": "b@x"}).json()
    assert b.post(f"/invites/{invite['id']}/decline").status_code == 200
    assert b.get("/invites").json() == []

    again = a.post(f"/teams/{a.team['id']}/invites", json={"email": "b@x"}).json()
    session = database.SessionLocal()
    row = session.get(models.TeamInvite, again["id"])
    row.expires_at = models.utcnow() - timedelta(minutes=1)
    session.commit()
    session.close()
    assert b.get("/invites").json() == []
    assert b.post(f"/invites/{again['id']}/accept").status_code == 404


def test_invite_waits_for_an_unregistered_email(make_coach):
    a = make_coach("a@x")
    a.post(f"/teams/{a.team['id']}/invites", json={"email": "later@x"})
    later = make_coach("later@x")
    [invite] = later.get("/invites").json()
    assert later.post(f"/invites/{invite['id']}/accept").status_code == 200


def test_members_list_leave_and_remove(make_coach):
    a, b, c = (make_coach(e) for e in ("a@x", "b@x", "c@x"))
    _share(a, b)
    _share(a, c)
    a.post(f"/teams/{a.team['id']}/invites", json={"email": "d@x"})
    team_id = a.team["id"]

    owner_view = a.get(f"/teams/{team_id}/members").json()
    assert [m["role"] for m in owner_view["members"]] == ["owner", "member", "member"]
    assert [i["email"] for i in owner_view["invites"]] == ["d@x"]
    member_view = b.get(f"/teams/{team_id}/members").json()
    assert member_view["invites"] == []
    assert [m["is_me"] for m in member_view["members"]] == [False, True, False]

    assert b.delete(f"/teams/{team_id}/members/{c.id}").status_code == 404
    assert b.delete(f"/teams/{team_id}/members/{b.id}").status_code == 200
    assert b.get("/matches", params={"team_id": team_id}).status_code == 404
    assert a.delete(f"/teams/{team_id}/members/{c.id}").status_code == 200
    assert c.get("/matches", params={"team_id": team_id}).status_code == 404


def test_clone_keeps_members_and_delete_removes_them(make_coach):
    a, b = make_coach("a@x"), make_coach("b@x")
    _share(a, b)
    next_season = a.post("/seasons", json={"name": "2027/28"}).json()
    assert a.post(f"/teams/{a.team['id']}/clone", params={"target_season_id": next_season["id"]}).status_code == 200
    [clone] = a.get("/teams", params={"season_id": next_season["id"]}).json()
    assert b.get("/matches", params={"team_id": clone["id"]}).status_code == 200

    assert a.delete(f"/teams/{a.team['id']}").status_code == 200
    assert a.team["id"] not in {t["id"] for t in b.get("/teams/accessible").json()}


def test_calendar_covers_own_and_shared_teams(make_coach):
    a, b = make_coach("a@x"), make_coach("b@x")
    a.match("2026-09-05")
    a.session("2026-09-01")
    b.event("2026-09-20")
    a.match("2026-12-01")
    assert b.get("/me/calendar", params={"start": "2026-09-01", "end": "2026-09-30"}).json()[0]["kind"] == "event"
    _share(a, b)
    items = b.get("/me/calendar", params={"start": "2026-09-01", "end": "2026-09-30"}).json()
    assert [(i["kind"], i["team_id"]) for i in items] == [
        ("training", a.team["id"]), ("match", a.team["id"]), ("event", b.team["id"]),
    ]
    assert b.get("/me/calendar", params={"start": "2026-09-30", "end": "2026-09-01"}).status_code == 400


def test_custom_formations_follow_the_team_owner(make_coach):
    a, b, c = make_coach("a@x"), make_coach("b@x"), make_coach("c@x")
    a.post("/custom_formations", json={"name": "3-4-3 Raute", "positions": "[]"})
    b.post("/custom_formations", json={"name": "B's own", "positions": "[]"})
    _share(a, b)
    team_id = a.team["id"]
    assert [f["name"] for f in b.get("/custom_formations", params={"team_id": team_id}).json()] == ["3-4-3 Raute"]
    assert [f["name"] for f in b.get("/custom_formations").json()] == ["B's own"]
    assert [f["name"] for f in a.get("/custom_formations", params={"team_id": team_id}).json()] == ["3-4-3 Raute"]
    assert c.get("/custom_formations", params={"team_id": team_id}).status_code == 404
    assert b.get("/match/suggested-formation", params={"team_id": team_id}).status_code == 200
    assert c.get("/match/suggested-formation", params={"team_id": team_id}).status_code == 404


def test_an_unverified_account_cannot_take_an_invite(make_coach, db):
    a, b = make_coach("a@x"), make_coach("b@x")
    invite = a.post(f"/teams/{a.team['id']}/invites", json={"email": "b@x"}).json()
    db.query(models.User).filter_by(email="b@x").update({"is_verified": False})
    db.commit()
    assert b.get("/invites").json() == []
    assert b.post(f"/invites/{invite['id']}/accept").status_code == 404


def test_invites_show_the_inviter_address_and_are_capped(make_coach):
    a, b = make_coach("a@x"), make_coach("b@x")
    a.post(f"/teams/{a.team['id']}/invites", json={"email": "b@x"})
    [shown] = b.get("/invites").json()
    assert shown["invited_by_email"] == "a@x"
    codes = [a.post(f"/teams/{a.team['id']}/invites", json={"email": f"p{i}@x"}).status_code for i in range(20)]
    assert codes[-1] == 429 and codes[:19] == [200] * 19


def test_members_do_not_see_each_others_addresses(make_coach):
    a, b, c = (make_coach(e) for e in ("a@x", "b@x", "c@x"))
    _share(a, b)
    _share(a, c)
    seen = {m["user_id"]: m["email"] for m in b.get(f"/teams/{a.team['id']}/members").json()["members"]}
    assert seen == {a.id: "a@x", b.id: "b@x", c.id: None}
    owner_view = {m["user_id"]: m["email"] for m in a.get(f"/teams/{a.team['id']}/members").json()["members"]}
    assert owner_view[c.id] == "c@x"
