import models
import security


def test_admin_feedback_list_and_status_update(make_coach, db):
    coach = make_coach("coach@x")
    assert coach.post("/feedback", json={"type": "bug", "title": "Chart", "description": "Overflow"}).status_code == 200

    admin = make_coach("admin@x")
    user = db.get(models.User, admin.id)
    user.role = "superuser"
    db.commit()
    admin.headers["X-Admin-Token"] = security.create_admin_token("admin@x")

    items = admin.get("/admin/feedback").json()
    assert [(i["title"], i["status"], i["coach_email"], i["coach_name"]) for i in items] == [("Chart", "new", "coach@x", "coach@x")]

    res = admin.put(f"/admin/feedback/{items[0]['id']}/status", json={"status": "resolved"})
    assert res.status_code == 200
    assert (res.json()["status"], res.json()["coach_email"]) == ("resolved", "coach@x")
    assert [i["status"] for i in coach.get("/feedback").json()] == ["resolved"]
    assert admin.put(f"/admin/feedback/{items[0]['id']}/status", json={"status": "done"}).status_code == 422


def test_resolving_feedback_emails_its_author_once(make_coach, db, monkeypatch):
    import main

    sent = []
    monkeypatch.setattr(main.email_service, "send_feedback_resolved_email", lambda *args: sent.append(args))
    coach = make_coach("coach@x")
    coach.post("/feedback", json={"type": "bug", "title": "Scrollen", "description": "Liste scrollt nicht"})
    admin = make_coach("admin@x")
    db.get(models.User, admin.id).role = "superuser"
    db.commit()
    admin.headers["X-Admin-Token"] = security.create_admin_token("admin@x")
    url = f"/admin/feedback/{admin.get('/admin/feedback').json()[0]['id']}/status"

    admin.put(url, json={"status": "in_progress"})
    assert sent == []
    admin.put(url, json={"status": "resolved"})
    admin.put(url, json={"status": "resolved"})
    assert sent == [("coach@x", "coach@x", "Scrollen")]
