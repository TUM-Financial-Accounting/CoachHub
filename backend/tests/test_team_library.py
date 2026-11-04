import models
import team_library


def _exercise(coach, name="Rondo", team_id=None, **extra):
    body = {"name": name, "intensity": "Low", "description": "d", **extra}
    res = coach.post("/exercises", params={"team_id": team_id} if team_id else None, json=body)
    assert res.status_code == 200, res.text
    return res.json()


def _session(coach, exercises, **extra):
    body = {"date": "2026-09-01", "start_time": "17:00", "end_time": "18:30", "focus": "f", "intensity": "Low",
            "selected_players": "", "selected_exercises": ",".join(exercises), **coach.scoped(extra)}
    res = coach.post("/training_sessions", json=body)
    assert res.status_code == 200, res.text
    return res.json()


def test_personal_and_team_libraries_are_listed_apart(make_coach):
    a = make_coach("a@x")
    personal = _exercise(a, "Personal")
    team = _exercise(a, "Team only", team_id=a.team["id"])
    assert team["team_id"] == a.team["id"] and personal["team_id"] is None
    assert [e["name"] for e in a.get("/exercises").json()] == ["Personal"]
    assert [e["name"] for e in a.get("/exercises", params={"team_id": a.team["id"]}).json()] == ["Team only"]


def test_another_coach_cannot_read_or_write_a_team_library(make_coach):
    a, b = make_coach("a@x"), make_coach("b@x")
    assert b.get("/exercises", params={"team_id": a.team["id"]}).status_code == 404
    assert b.post("/basics", params={"team_id": a.team["id"]}, json={"name": "x", "description": "y"}).status_code == 404
    mine = _exercise(b, "B's drill")
    assert b.post(f"/teams/{a.team['id']}/library/import", json={"exercise_ids": [mine["id"]]}).status_code == 404
    assert a.post(f"/teams/{a.team['id']}/library/import", json={"exercise_ids": [mine["id"]]}).status_code == 404


def test_import_copies_linked_items_once_and_stays_independent(make_coach):
    a = make_coach("a@x")
    a.post("/basics", json={"name": "Passing", "description": "p"})
    a.post("/tactics", json={"name": "High press", "formation": "4-3-3", "description": "t"})
    drill = _exercise(a, linked_basics="Passing", linked_tactics="High press,Unknown")
    url = f"/teams/{a.team['id']}/library/import"

    first = a.post(url, json={"exercise_ids": [drill["id"]]}).json()
    copy = first["exercises"][0]
    assert (copy["copied_from_id"], copy["team_id"], copy["linked_tactics"]) == (drill["id"], a.team["id"], "High press,Unknown")
    assert [b["name"] for b in first["basics"]] == ["Passing"] and [t["name"] for t in first["tactics"]] == ["High press"]

    again = a.post(url, json={"exercise_ids": [drill["id"]]}).json()
    assert again["exercises"][0]["id"] == copy["id"] and again["basics"] == []
    assert len(a.get("/exercises", params={"team_id": a.team["id"]}).json()) == 1

    a.put(f"/exercises/{drill['id']}", json={**drill, "name": "Rondo v2"})
    assert a.get("/exercises", params={"team_id": a.team["id"]}).json()[0]["name"] == "Rondo"


def test_training_sessions_and_series_only_point_into_the_team_library(make_coach):
    a = make_coach("a@x")
    personal = _exercise(a, "Rondo")
    team_only = _exercise(a, "Team drill", team_id=a.team["id"])

    session = _session(a, [personal["id"], team_only["id"], "gone"])
    ids = session["selected_exercises"].split(",")
    copy = a.get("/exercises", params={"team_id": a.team["id"]}).json()
    copy_id = next(e["id"] for e in copy if e["copied_from_id"] == personal["id"])
    assert ids == [copy_id, team_only["id"], "gone"]

    updated = a.put(f"/training_sessions/{session['id']}", json={**session, "selected_exercises": personal["id"]}).json()
    assert updated["selected_exercises"] == copy_id

    series = a.post("/training_series", json={**a.scoped(), "frequency": "weekly", "weekdays": [1], "series_start_date": "2026-09-01",
                                               "occurrences": 2, "start_time": "17:00", "end_time": "18:00", "focus": "f",
                                               "intensity": "Low", "selected_players": "", "selected_exercises": personal["id"]})
    assert series.status_code == 200, series.text
    sessions = a.get("/training_sessions", params=a.scoped()).json()
    assert {s["selected_exercises"] for s in sessions if s["series_id"]} == {copy_id}


def test_cloning_a_team_copies_its_library_and_deleting_removes_it(make_coach, db):
    a = make_coach("a@x")
    _exercise(a, "Team drill", team_id=a.team["id"])
    a.post("/principles", params={"team_id": a.team["id"]}, json={"name": "Compact", "game_phase": "In Possession", "description": "c"})
    next_season = a.post("/seasons", json={"name": "2027/28"}).json()
    assert a.post(f"/teams/{a.team['id']}/clone", params={"target_season_id": next_season["id"]}).status_code == 200
    # The clone route answers {} (known open bug), so find the new team by its season.
    clone = a.get("/teams", params={"season_id": next_season["id"]}).json()[0]

    assert [e["name"] for e in a.get("/exercises", params={"team_id": clone["id"]}).json()] == ["Team drill"]
    assert [p["name"] for p in a.get("/principles", params={"team_id": clone["id"]}).json()] == ["Compact"]

    assert a.delete(f"/teams/{a.team['id']}").status_code == 200
    db.expire_all()
    assert db.query(models.Exercise).filter(models.Exercise.team_id == a.team["id"]).count() == 0
    assert len(a.get("/exercises", params={"team_id": clone["id"]}).json()) == 1


def test_existing_sessions_are_moved_onto_team_copies_once(make_coach, db):
    a = make_coach("a@x")
    personal = _exercise(a, "Rondo")
    session_id = _session(a, [])["id"]
    db.get(models.TrainingSession, session_id).selected_exercises = personal["id"]
    db.commit()

    assert team_library.migrate_team_libraries(db) == 1
    assert team_library.migrate_team_libraries(db) == 0
    db.expire_all()
    moved = db.get(models.TrainingSession, session_id).selected_exercises
    assert db.get(models.Exercise, moved).team_id == a.team["id"]


def test_playbook_and_copy_to_personal(make_coach):
    a, b = make_coach("a@x"), make_coach("b@x")
    _exercise(a, "Personal")
    team_drill = _exercise(a, "Team drill", team_id=a.team["id"])
    assert [e["name"] for e in a.get("/playbook/export").json()["exercises"]] == ["Personal"]

    assert b.post("/library/copy-to-personal", json={"exercise_ids": [team_drill["id"]]}).status_code == 404
    copied = a.post("/library/copy-to-personal", json={"exercise_ids": [team_drill["id"]]}).json()["exercises"][0]
    assert copied["team_id"] is None and copied["copied_from_id"] == team_drill["id"]
    assert sorted(e["name"] for e in a.get("/exercises").json()) == ["Personal", "Team drill"]


def test_suggested_formation_reads_the_session_teams_tactic(make_coach):
    a = make_coach("a@x")
    a.post("/tactics", json={"name": "Press", "formation": "3-5-2", "description": "personal"})
    drill = _exercise(a, linked_tactics="Press")
    from datetime import date
    _session(a, [drill["id"]], date=date.today().isoformat())
    team_tactic = next(t for t in a.get("/tactics", params={"team_id": a.team["id"]}).json() if t["name"] == "Press")
    a.put(f"/tactics/{team_tactic['id']}", json={**team_tactic, "formation": "4-4-2"})
    assert a.get("/match/suggested-formation", params={"team_id": a.team["id"]}).json()["formation"] == "4-4-2"
