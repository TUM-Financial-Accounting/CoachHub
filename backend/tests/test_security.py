import json
import uuid

import models

UPLOAD = "/static/uploads/00000000-0000-4000-8000-000000000001.png"


def test_player_cannot_be_attached_to_another_coachs_team(make_coach, db):
    a, b = make_coach("a@x"), make_coach("b@x")
    body = {"id": str(uuid.uuid4()), "first_name": "X", "last_name": "Y", "date_of_birth": "2011-01-01",
            "position": "Forward", "jersey_number": 1, "status": "Active", "team_id": a.team["id"], "season_id": a.season["id"]}
    assert b.post("/players", json=body).status_code == 404
    assert db.query(models.TeamPlayer).filter_by(team_id=a.team["id"]).count() == 0


def test_teams_only_go_into_own_seasons(make_coach):
    a, b = make_coach("a@x"), make_coach("b@x")
    assert b.post("/teams", json={"name": "Spy", "season_id": a.season["id"]}).status_code == 404
    assert b.post(f"/teams/{b.team['id']}/clone", params={"target_season_id": a.season["id"]}).status_code == 404
    assert b.post("/matches", json={"opponent": "x", "date": "2026-09-01", "time": "10:00", "location": "",
                                    "team_id": b.team["id"], "season_id": a.season["id"]}).status_code == 404


def test_media_must_be_an_upload(make_coach):
    a = make_coach("a@x")
    for url in ("https://evil.example/x.png", "javascript:alert(1)", "data:image/svg+xml;base64,PHN2Zz4=",
                "/static/uploads/../main.py", f"{UPLOAD}?x=1"):
        assert a.post("/basics", json={"name": "B", "description": "d", "diagram_url": url}).status_code == 400, url
    for url in (UPLOAD, f"https://api.coachhub.app{UPLOAD}", "data:image/png;base64,iVBORw0K", ""):
        assert a.post("/basics", json={"name": "B", "description": "d", "diagram_url": url}).status_code == 200, url
    assert a.post("/basics", json={"name": "B" * 20001, "description": "d"}).status_code == 400


def test_feedback_screenshots_must_be_uploads(make_coach):
    a = make_coach("a@x")
    body = {"type": "bug", "title": "t", "description": "d"}
    assert a.post("/feedback", json={**body, "screenshot_urls": ["javascript:alert(1)"]}).status_code == 400
    assert a.post("/feedback", json={**body, "screenshot_urls": ["https://evil.example/a.png"]}).status_code == 400
    assert a.post("/feedback", json={**body, "screenshot_urls": [UPLOAD] * 11}).status_code == 400
    assert a.post("/feedback", json={**body, "screenshot_urls": [UPLOAD]}).status_code == 200


def test_lineup_keeps_display_fields_of_own_players_only(make_coach):
    a, b = make_coach("a@x"), make_coach("b@x")
    mine = a.player()
    theirs = b.player()
    lineup = json.dumps([
        {"slotId": "gk", "player": {**{k: v for k, v in mine.items()}, "id": mine["id"], "firstName": "Lena",
                                    "motherPhone": "0171", "fatherName": "Papa", "imageUrl": "https://evil.example/a.png"}},
        {"slotId": "st", "player": {"id": theirs["id"], "firstName": "Spy"}},
        "junk",
    ])
    match = a.match(lineup=lineup)
    [slot] = json.loads(match["lineup"])
    assert slot["slotId"] == "gk"
    assert slot["player"]["firstName"] == "Lena" and slot["player"]["imageUrl"] == ""
    assert "motherPhone" not in slot["player"] and "fatherName" not in slot["player"]
    assert a.post("/matches", json={"opponent": "x", "date": "2026-09-01", "time": "10:00", "location": "",
                                    **a.scoped(), "lineup": "{not json"}).status_code == 400


def test_session_players_are_limited_to_the_owners_squad(make_coach):
    a, b = make_coach("a@x"), make_coach("b@x")
    mine, theirs = a.player(), b.player()
    body = {"date": "2026-09-01", "start_time": "17:00", "end_time": "18:30", "focus": "x", "intensity": "Low",
            "selected_players": f"{mine['id']},{theirs['id']},nope", "selected_exercises": "", **a.scoped()}
    assert a.post("/training_sessions", json=body).json()["selected_players"] == mine["id"]


def test_contacts_are_hidden_from_co_coaches_without_squad_rights(make_coach):
    from tests.test_team_sharing import _share
    a, b = make_coach("a@x"), make_coach("b@x")
    player = a.player()
    a.put(f"/players/{player['id']}", json={**player, "mother_phone": "0171 123", "player_phone": "0160"})
    _share(a, b)
    [seen] = b.get("/players", params={"team_id": a.team["id"]}).json()
    assert seen["mother_phone"] == "" and seen["player_phone"] == "" and seen["first_name"] == "Lena"
    a.put(f"/teams/{a.team['id']}/members/{b.id}", json={"permissions": ["kader"]})
    [seen] = b.get("/players", params={"team_id": a.team["id"]}).json()
    assert seen["mother_phone"] == "0171 123"


def test_legacy_media_stays_editable(make_coach, db):
    a = make_coach("a@x")
    basic = a.post("/basics", json={"name": "B", "description": "d"}).json()
    db.query(models.Basic).filter_by(id=basic["id"]).update({"diagram_url": "https://old.example/a.png"})
    db.commit()
    body = {"name": "B2", "description": "d", "diagram_url": "https://old.example/a.png"}
    assert a.put(f"/basics/{basic['id']}", json=body).status_code == 200
    assert a.put(f"/basics/{basic['id']}", json={**body, "diagram_url": "https://new.example/b.png"}).status_code == 400
    assert a.post("/basics", json={"name": "V", "description": "d", "diagram_url": "data:video/mp4;base64,AAAA"}).status_code == 200


def test_saving_an_old_lineup_keeps_players_deleted_since(make_coach, db):
    a = make_coach("a@x")
    gone = a.player(last_name="Gone")
    lineup = json.dumps([{"slotId": "gk", "player": {"id": gone["id"], "firstName": "Lena"}}])
    match = a.match(lineup=lineup)
    db.query(models.TeamPlayer).filter_by(player_id=gone["id"]).delete()
    db.query(models.Player).filter_by(id=gone["id"]).delete()
    db.commit()
    body = {"opponent": "SV Nord", "date": "2026-09-05", "time": "11:00", "location": "Home", **a.scoped(), "lineup": lineup}
    saved = a.put(f"/matches/{match['id']}", json=body).json()
    assert [s["player"]["id"] for s in json.loads(saved["lineup"])] == [gone["id"]]
