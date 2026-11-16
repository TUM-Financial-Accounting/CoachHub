import database
import models


def _share(owner, member, permissions=()):
    invite = owner.post(f"/teams/{owner.team['id']}/invites", json={"email": member.email}).json()
    assert member.post(f"/invites/{invite['id']}/accept").status_code == 200
    if permissions:
        res = owner.put(f"/teams/{owner.team['id']}/members/{member.id}", json={"permissions": list(permissions)})
        assert res.status_code == 200, res.text


def _row(model, row_id):
    session = database.SessionLocal()
    try:
        return session.get(model, row_id)
    finally:
        session.close()


def test_only_the_head_coach_sets_known_areas(make_coach):
    a, b, c = make_coach("a@x"), make_coach("b@x"), make_coach("c@x")
    _share(a, b)
    _share(a, c)
    url = f"/teams/{a.team['id']}/members/{b.id}"
    assert a.put(url, json={"permissions": ["matches", "training", "matches"]}).json()["permissions"] == ["training", "matches"]
    assert a.put(url, json={"permissions": ["admin"]}).status_code == 400
    assert b.put(url, json={"permissions": ["kader"]}).status_code == 404
    assert c.put(url, json={"permissions": ["kader"]}).status_code == 404
    assert a.put(f"/teams/{a.team['id']}/members/{a.id}", json={"permissions": []}).status_code == 404

    members = {m["email"]: m["permissions"] for m in b.get(f"/teams/{a.team['id']}/members").json()["members"]}
    assert members == {"a@x": ["kader", "training", "matches", "events", "library"], "b@x": ["training", "matches"], "c@x": []}
    shared = next(t for t in b.get("/teams/accessible").json() if t["id"] == a.team["id"])
    assert shared["permissions"] == ["training", "matches"]


def test_events_area(make_coach):
    a, b = make_coach("a@x"), make_coach("b@x")
    _share(a, b, ["training"])
    body = {"title": "Elternabend", "date": "2026-09-20", "start_time": "19:00", "end_time": "20:00", **a.scoped()}
    assert b.post("/events", json=body).status_code == 404
    a.put(f"/teams/{a.team['id']}/members/{b.id}", json={"permissions": ["events"]})
    assert b.post("/events", json={**body, "season_id": b.season["id"]}).status_code == 404

    event = b.post("/events", json=body).json()
    stored = _row(models.Event, event["id"])
    assert (stored.coach_id, stored.updated_by) == (a.id, b.id)
    assert b.put(f"/events/{event['id']}", json={**body, "title": "Elternabend neu"}).status_code == 200
    assert [e["title"] for e in a.get("/events", params={"team_id": a.team["id"]}).json()] == ["Elternabend neu"]

    series = b.post("/event_series", json={"title": "Physio", "start_time": "1", "end_time": "2", "weekdays": [2],
                                           "series_start_date": "2026-09-07", "occurrences": 2, **a.scoped()})
    assert series.status_code == 200, series.text
    assert len(a.get("/events", params={"team_id": a.team["id"]}).json()) == 3
    assert b.delete(f"/events/{event['id']}").status_code == 200

    a.put(f"/teams/{a.team['id']}/members/{b.id}", json={"permissions": []})
    other = a.event()
    assert b.put(f"/events/{other['id']}", json={**body, "title": "x"}).status_code == 404
    assert b.delete(f"/events/{other['id']}").status_code == 404


def test_training_area(make_coach):
    a, b = make_coach("a@x"), make_coach("b@x")
    owner_player = a.player()
    own_player = b.player("Fremd", 4)
    session = a.session()
    _share(a, b, ["matches"])
    assert b.put(f"/training_sessions/{session['id']}/attendance", json={"records": []}).status_code == 404
    a.put(f"/teams/{a.team['id']}/members/{b.id}", json={"permissions": ["training"]})

    body = {"date": "2026-09-03", "start_time": "17:00", "end_time": "18:30", "focus": "Umschalten", "intensity": "High",
            "selected_players": "", "selected_exercises": "", **a.scoped()}
    created = b.post("/training_sessions", json=body)
    assert created.status_code == 200, created.text
    assert _row(models.TrainingSession, created.json()["id"]).updated_by == b.id
    assert b.put(f"/training_sessions/{session['id']}", json={**body, "focus": "Pressing hoch"}).status_code == 200

    record = {"player_id": owner_player["id"], "status": "present"}
    assert b.put(f"/training_sessions/{session['id']}/attendance", json={"records": [record]}).status_code == 200
    stranger = {"player_id": own_player["id"], "status": "present"}
    assert b.put(f"/training_sessions/{session['id']}/attendance", json={"records": [stranger]}).status_code == 404

    series = b.post("/training_series", json={"weekdays": [0], "series_start_date": "2026-09-07", "occurrences": 2,
                                               "start_time": "1", "end_time": "2", "focus": "X", "intensity": "Low",
                                               "selected_players": "", "selected_exercises": "", **a.scoped()})
    assert series.status_code == 200, series.text
    assert _row(models.TrainingSeries, series.json()["series"]["id"]).coach_id == a.id
    assert b.delete(f"/training_series/{series.json()['series']['id']}").status_code == 200
    assert b.delete(f"/training_sessions/{created.json()['id']}").status_code == 200


def test_matches_area(make_coach):
    a, b = make_coach("a@x"), make_coach("b@x")
    p1, p2 = a.player("Kraft", 9), a.player("Brandt", 6)
    stranger = b.player("Fremd", 4)
    match = a.match()
    _share(a, b, ["training"])
    assert b.put(f"/matches/{match['id']}/stats", json={"goals_for": 1, "goals_against": 0}).status_code == 404
    a.put(f"/teams/{a.team['id']}/members/{b.id}", json={"permissions": ["matches"]})

    created = b.post("/matches", json={"opponent": "TSV", "date": "2026-09-12", "time": "10:00", "location": "Away", **a.scoped()})
    assert created.status_code == 200, created.text
    assert created.json()["updated_by"] == b.id
    mid = match["id"]
    assert b.put(f"/matches/{mid}", json={**match, "opponent": "SV Nord II"}).status_code == 200
    assert b.put(f"/matches/{mid}/stats", json={"goals_for": 2, "goals_against": 1}).status_code == 200
    goal = b.post(f"/matches/{mid}/events", json={"player_id": p1["id"], "event_type": "Goal", "minute": 10})
    assert goal.status_code == 200
    assert b.post(f"/matches/{mid}/events", json={"player_id": stranger["id"], "event_type": "Goal", "minute": 11}).status_code == 404
    assert b.put(f"/matches/{mid}/ratings/{p1['id']}", json={"rating": 8}).status_code == 200
    assert b.put(f"/matches/{mid}/ratings/{stranger['id']}", json={"rating": 8}).status_code == 404
    sub = b.post(f"/matches/{mid}/substitutions", json={"player_in_id": p2["id"], "player_out_id": p1["id"], "minute": 60})
    assert sub.status_code == 200
    assert b.post(f"/matches/{mid}/substitutions", json={"player_in_id": stranger["id"], "player_out_id": p1["id"], "minute": 61}).status_code == 404
    assert b.delete(f"/match_substitutions/{sub.json()['id']}").status_code == 200
    assert b.delete(f"/match_events/{goal.json()['id']}").status_code == 200
    assert b.delete(f"/matches/{mid}/ratings/{p1['id']}").status_code == 200
    assert b.put(f"/matches/{mid}/lock", json={"locked": True}).json()["locked"] is True
    assert b.put(f"/matches/{mid}/stats", json={"goals_for": 3, "goals_against": 1}).status_code == 409
    assert b.put(f"/matches/{mid}/lock", json={"locked": False}).status_code == 200
    assert _row(models.Match, mid).updated_by == b.id
    assert b.delete(f"/matches/{created.json()['id']}").status_code == 200


def test_kader_area(make_coach):
    a, b = make_coach("a@x"), make_coach("b@x")
    in_team = a.player("Kraft", 9)
    elsewhere = a.post("/players", json={"first_name": "Nur", "last_name": "Pool", "date_of_birth": "2011-01-01",
                                         "position": "Forward", "jersey_number": 3, "status": "Active"}).json()
    _share(a, b, ["training"])
    profile = {k: v for k, v in in_team.items() if k not in ("team_id", "season_id")}
    assert b.put(f"/players/{in_team['id']}", json={**profile, "clothing_size": "S"}).status_code == 404
    a.put(f"/teams/{a.team['id']}/members/{b.id}", json={"permissions": ["kader"]})

    assert b.put(f"/players/{in_team['id']}", json={**profile, "clothing_size": "S"}).status_code == 200
    stored = _row(models.Player, in_team["id"])
    assert (stored.clothing_size, stored.updated_by) == ("S", b.id)
    assert b.put(f"/players/{elsewhere['id']}", json={**profile, "id": elsewhere["id"]}).status_code == 404
    assert b.put(f"/players/{in_team['id']}/performance", json={"performance": 7, "team_id": a.team["id"]}).status_code == 200

    new = b.post("/players", json={**profile, "id": "p-new", "first_name": "Neu", "jersey_number": 22, **a.scoped()})
    assert new.status_code == 200, new.text
    assert _row(models.Player, "p-new").coach_id == a.id
    assert "p-new" in {p["id"] for p in a.get("/players", params=a.scoped()).json()}
    assert b.post("/players", json={**profile, "id": "p-bad", **a.scoped({"season_id": b.season["id"]})}).status_code == 404

    assert b.delete(f"/players/{in_team['id']}").status_code == 404
    assert b.delete(f"/players/{in_team['id']}/teams/{a.team['id']}", params={"season_id": b.season["id"]}).status_code == 404
    assert b.delete(f"/players/{in_team['id']}/teams/{a.team['id']}", params={"season_id": a.season["id"]}).status_code == 200
    assert in_team["id"] not in {p["id"] for p in a.get("/players", params=a.scoped()).json()}
    assert _row(models.Player, in_team["id"]) is not None


def test_library_area(make_coach):
    a, b = make_coach("a@x"), make_coach("b@x")
    team_id = a.team["id"]
    personal = a.post("/exercises", json={"name": "A privat", "intensity": "Low", "description": "d"}).json()
    team_item = a.post("/exercises", params={"team_id": team_id}, json={"name": "Rondo", "intensity": "Low", "description": "d"}).json()
    mine = b.post("/exercises", json={"name": "B privat", "intensity": "Low", "description": "d"}).json()
    _share(a, b, ["events"])
    assert b.post("/basics", params={"team_id": team_id}, json={"name": "x", "description": "y"}).status_code == 404
    a.put(f"/teams/{team_id}/members/{b.id}", json={"permissions": ["library"]})

    created = b.post("/basics", params={"team_id": team_id}, json={"name": "Passen", "description": "y"})
    assert created.status_code == 200 and _row(models.Basic, created.json()["id"]).coach_id == a.id
    edit = {"name": "Rondo 5v2", "intensity": "Low", "description": "d"}
    updated = b.put(f"/exercises/{team_item['id']}", json=edit)
    assert updated.status_code == 200 and updated.json()["updated_by"] == b.id
    assert b.put(f"/exercises/{personal['id']}", json=edit).status_code == 404
    assert b.delete(f"/exercises/{personal['id']}").status_code == 404

    imported = b.post(f"/teams/{team_id}/library/import", json={"exercise_ids": [mine["id"]]})
    assert imported.status_code == 200
    assert imported.json()["exercises"][0]["team_id"] == team_id
    assert b.post(f"/teams/{team_id}/library/import", json={"exercise_ids": [personal["id"]]}).status_code == 404
    assert b.delete(f"/basics/{created.json()['id']}").status_code == 200


def test_member_sessions_never_copy_the_head_coachs_personal_drills(make_coach):
    a, b = make_coach("a@x"), make_coach("b@x")
    secret = a.post("/exercises", json={"name": "Geheim", "intensity": "Low", "description": "d"}).json()
    mine = b.post("/exercises", json={"name": "Meins", "intensity": "Low", "description": "d"}).json()
    _share(a, b, ["training"])
    body = {"date": "2026-09-03", "start_time": "17:00", "end_time": "18:30", "focus": "f", "intensity": "Low",
            "selected_players": "", "selected_exercises": f"{secret['id']},{mine['id']}", **a.scoped()}
    # Picking a drill in the planner imports it right away; training rights cover drills, nothing else.
    basic = b.post("/basics", json={"name": "Mein Basic", "description": "d"}).json()
    assert b.post(f"/teams/{a.team['id']}/library/import", json={"basic_ids": [basic["id"]]}).status_code == 404
    assert b.post(f"/teams/{a.team['id']}/library/import", json={"exercise_ids": [mine["id"]], "basic_ids": [basic["id"]]}).status_code == 404
    assert b.post(f"/teams/{a.team['id']}/library/import", json={"exercise_ids": [secret["id"]]}).status_code == 404
    assert b.post(f"/teams/{a.team['id']}/library/import", json={"exercise_ids": [mine["id"]]}).status_code == 200
    stored = b.post("/training_sessions", json=body).json()["selected_exercises"].split(",")
    assert stored[0] == secret["id"]
    copy = _row(models.Exercise, stored[1])
    assert (copy.team_id, copy.coach_id, copy.copied_from_id) == (a.team["id"], a.id, mine["id"])
    names = [e["name"] for e in b.get("/exercises", params={"team_id": a.team["id"]}).json()]
    assert names == ["Meins"]


def test_rights_follow_the_clone_and_stop_at_other_teams(make_coach):
    a, b, c = make_coach("a@x"), make_coach("b@x"), make_coach("c@x")
    _share(a, b, ["matches"])
    other_team = a.post("/teams", json={"name": "U17", "season_id": a.season["id"]}).json()
    other_match = a.post("/matches", json={"opponent": "X", "date": "2026-09-01", "time": "1", "location": "",
                                           "team_id": other_team["id"], "season_id": a.season["id"]}).json()
    assert b.put(f"/matches/{other_match['id']}/stats", json={"goals_for": 1, "goals_against": 0}).status_code == 404

    nxt = a.post("/seasons", json={"name": "2027/28"}).json()
    a.post(f"/teams/{a.team['id']}/clone", params={"target_season_id": nxt["id"]})
    clone = next(t for t in b.get("/teams/accessible").json() if t["season_id"] == nxt["id"])
    assert clone["permissions"] == ["matches"]

    # Someone outside the team gets nothing, whatever the member was given.
    match = a.match()
    assert c.put(f"/matches/{match['id']}/stats", json={"goals_for": 1, "goals_against": 0}).status_code == 404
    assert c.post("/events", json={"title": "x", "date": "2026-09-01", "start_time": "1", "end_time": "2", **a.scoped()}).status_code == 404
