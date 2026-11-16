"""
Team libraries.

Every team has its own exercises, basics, principles and tactics. A row with
team_id NULL is the coach's personal library; a row with a team_id belongs to
that team. A personal item is copied into a team when it is first used there,
and the copy is independent from then on. copied_from_id only stops the same
item being copied into the same place twice.

Exercises link basics, principles and tactics by name, so copying an exercise
also copies the linked items it names that the target does not have yet.
"""
from sqlalchemy.orm import Session

import models

LIBRARY_MODELS = {
    "exercise": models.Exercise,
    "basic": models.Basic,
    "principle": models.Principle,
    "tactic": models.Tactic,
}
_LINKS = (("linked_basics", models.Basic), ("linked_principles", models.Principle), ("linked_tactics", models.Tactic))
_OWN_FIELDS = {"id", "coach_id", "team_id", "copied_from_id", "updated_by", "updated_at"}


def split_csv(value) -> list[str]:
    return [x.strip() for x in (value or "").split(",") if x.strip()]


def _copy_row(db: Session, source, coach_id: str, team_id) -> object:
    model = type(source)
    values = {c.name: getattr(source, c.name) for c in model.__table__.columns if c.name not in _OWN_FIELDS}
    row = model(**values, coach_id=coach_id, team_id=team_id, copied_from_id=source.id)
    db.add(row)
    db.flush()
    return row


def _scope(db: Session, model, coach_id: str, team_id):
    query = db.query(model).filter(model.team_id == team_id)
    # The personal library is one coach's; a team library is shared by the team.
    return query.filter(model.coach_id == coach_id) if team_id is None else query


def _copy_into(db: Session, source, coach_id: str, team_id, created: list) -> object:
    model = type(source)
    existing = _scope(db, model, coach_id, team_id).filter(model.copied_from_id == source.id).first()
    if existing:
        return existing
    row = _copy_row(db, source, coach_id, team_id)
    created.append(row)
    if model is models.Exercise:
        _copy_links(db, source, coach_id, team_id, created)
    return row


def _copy_links(db: Session, exercise, coach_id: str, team_id, created: list) -> None:
    """Brings along the linked items the exercise names, from the library it came from."""
    for field, model in _LINKS:
        for name in split_csv(getattr(exercise, field)):
            if _scope(db, model, coach_id, team_id).filter(model.name == name).first():
                continue
            linked = _scope(db, model, exercise.coach_id, exercise.team_id).filter(model.name == name).first()
            if linked:
                created.append(_copy_row(db, linked, coach_id, team_id))


def copy_to_team(db: Session, team: models.Team, sources: list) -> list:
    """Copies personal items into the team. Returns the team rows for `sources`, plus linked rows made on the way."""
    created: list = []
    rows = [_copy_into(db, s, team.coach_id, team.id, created) for s in sources]
    return rows + [r for r in created if r not in rows]


def copy_to_personal(db: Session, user_id: str, sources: list) -> list:
    created: list = []
    rows = [_copy_into(db, s, user_id, None, created) for s in sources]
    return rows + [r for r in created if r not in rows]


def team_exercise_ids(db: Session, team: models.Team, csv: str, user_id: str) -> str:
    """Rewrites a session's exercise list so it only points into the team library.

    Only the caller's own personal exercises are copied in, so a co-coach cannot pull
    the head coach's personal items into the team by id. Ids the team already owns,
    and ids nobody can resolve, are left as they are.
    """
    ids = split_csv(csv)
    if not ids:
        return csv
    rows = {r.id: r for r in db.query(models.Exercise).filter(models.Exercise.id.in_(ids)).all()}
    out = []
    for exercise_id in ids:
        row = rows.get(exercise_id)
        if row is not None and row.team_id is None and row.coach_id == user_id:
            exercise_id = copy_to_team(db, team, [row])[0].id
        out.append(exercise_id)
    return ",".join(out)


def clone_team_library(db: Session, source: models.Team, target: models.Team) -> None:
    for model in LIBRARY_MODELS.values():
        for row in db.query(model).filter(model.team_id == source.id).all():
            _copy_row(db, row, target.coach_id, target.id)


def delete_team_library(db: Session, team: models.Team) -> None:
    for model in LIBRARY_MODELS.values():
        db.query(model).filter(model.team_id == team.id).delete(synchronize_session=False)


def migrate_team_libraries(db: Session) -> int:
    """Moves sessions and series that still point at personal exercises onto team copies. Safe to rerun."""
    changed = 0
    teams = {t.id: t for t in db.query(models.Team).all()}
    for model in (models.TrainingSession, models.TrainingSeries):
        for row in db.query(model).filter(model.team_id.isnot(None), model.selected_exercises.isnot(None)).all():
            team = teams.get(row.team_id)
            if team is None:
                continue
            new = team_exercise_ids(db, team, row.selected_exercises, team.coach_id)
            if new != row.selected_exercises:
                row.selected_exercises = new
                changed += 1
    db.commit()
    return changed
