from dotenv import load_dotenv
load_dotenv()

from datetime import date, datetime, timedelta
from typing import Optional
from urllib.parse import urlsplit
from fastapi import FastAPI, Depends, HTTPException, UploadFile, File, Response, Request, BackgroundTasks
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import RedirectResponse
from sqlalchemy import func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload
import models, schemas, database, security, email_service, google_calendar, recurrence, team_library, http_guard
from constants import DEFAULT_FORMATION, DEFAULT_MATCH_MINUTES, DEFAULT_SEASON_ID, EVENT_ASSIST, EVENT_GOAL, FEEDBACK_STATUS_NEW, FEEDBACK_STATUS_RESOLVED, INVITE_PENDING, INVITE_VALID_DAYS, ROLE_COACH, TEAM_AREAS
import json, uuid, os, re, secrets, logging, sys
import rate_limit

# stdout, so Railway doesn't flag every line as an error.
logging.basicConfig(level=logging.INFO, stream=sys.stdout, format="%(levelname)s %(name)s: %(message)s")
logger = logging.getLogger("coachhub")
security_log = logging.getLogger("coachhub.security")

models.Base.metadata.create_all(bind=database.engine)

# --- Lightweight column backfill ---
# create_all() only creates missing *tables* — it never adds new columns to a
# table that already exists. This project has no migration tool (no Alembic),
# so newly-introduced nullable columns are added here instead. Postgres'
# "ADD COLUMN IF NOT EXISTS" makes this safe to run on every startup, and a
# failure must never take the API down.
# Tables that record their last writer (updated_by / updated_at).
EDITED_TABLES = ("players", "training_sessions", "matches", "events", "exercises", "basics", "principles", "tactics")

def _ensure_columns():
    from sqlalchemy import text
    statements = [
        "ALTER TABLE exercises ADD COLUMN IF NOT EXISTS category VARCHAR",
        "ALTER TABLE players ADD COLUMN IF NOT EXISTS is_trial BOOLEAN DEFAULT FALSE",
        "ALTER TABLE players ADD COLUMN IF NOT EXISTS home_club VARCHAR",
        "ALTER TABLE players ADD COLUMN IF NOT EXISTS trial_rating INTEGER DEFAULT 0",
        "ALTER TABLE players ADD COLUMN IF NOT EXISTS trial_notes TEXT",
        "ALTER TABLE players ADD COLUMN IF NOT EXISTS image_position_x INTEGER",
        "ALTER TABLE players ADD COLUMN IF NOT EXISTS image_position_y INTEGER",
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS role VARCHAR NOT NULL DEFAULT 'coach'",
        "ALTER TABLE exercises ADD COLUMN IF NOT EXISTS drawing TEXT",
        "ALTER TABLE training_series ADD COLUMN IF NOT EXISTS frequency VARCHAR DEFAULT 'weekly'",
        "ALTER TABLE training_series ADD COLUMN IF NOT EXISTS weekdays VARCHAR",
        "ALTER TABLE events ADD COLUMN IF NOT EXISTS series_id VARCHAR REFERENCES event_series(id)",
        "ALTER TABLE matches ADD COLUMN IF NOT EXISTS bench TEXT",
        "ALTER TABLE matches ADD COLUMN IF NOT EXISTS duration INTEGER DEFAULT 90",
        "ALTER TABLE matches ADD COLUMN IF NOT EXISTS locked BOOLEAN NOT NULL DEFAULT FALSE",
        *(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS team_id VARCHAR REFERENCES teams(id)" for table in ("exercises", "basics", "principles", "tactics")),
        *(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS copied_from_id VARCHAR" for table in ("exercises", "basics", "principles", "tactics")),
        "ALTER TABLE team_members ADD COLUMN IF NOT EXISTS permissions VARCHAR NOT NULL DEFAULT ''",
        *(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS updated_by VARCHAR" for table in EDITED_TABLES),
        *(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP" for table in EDITED_TABLES),
    ]
    try:
        with database.engine.begin() as conn:
            for stmt in statements:
                conn.execute(text(stmt))
    except Exception as exc:  # pragma: no cover - best-effort startup migration
        logger.warning("[startup] column backfill skipped: %s", exc)

_ensure_columns()


def _migrate_team_libraries():
    # Sessions saved before team libraries point at personal exercises; this rerun is a no-op once they are moved.
    db = database.SessionLocal()
    try:
        moved = team_library.migrate_team_libraries(db)
        if moved:
            logger.info("[startup] moved %s training sessions/series onto team libraries", moved)
    except Exception as exc:  # pragma: no cover - best-effort startup migration
        db.rollback()
        logger.warning("[startup] team library migration skipped: %s", exc)
    finally:
        db.close()

_migrate_team_libraries()

# Resolve the uploads directory. Defaults to ./static/uploads but can be
# pointed at a mounted persistent volume via the UPLOAD_DIR env var. This
# matters in production: the container filesystem on Railway (and similar
# hosts) is ephemeral, so without a volume every redeploy/restart wipes the
# uploads folder — which is why uploaded player images vanish after a while.
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(BASE_DIR, "static")
UPLOAD_DIR = os.environ.get("UPLOAD_DIR") or os.path.join(STATIC_DIR, "uploads")
os.makedirs(STATIC_DIR, exist_ok=True)
os.makedirs(UPLOAD_DIR, exist_ok=True)

# The interactive docs map every route, admin ones included: on only for local work or when asked for.
_docs = os.environ.get("ENABLE_API_DOCS", "").lower() in ("1", "true", "yes") or not os.environ.get("FRONTEND_URL", "http://").strip().startswith("https")
app = FastAPI(
    docs_url="/docs" if _docs else None,
    redoc_url="/redoc" if _docs else None,
    openapi_url="/openapi.json" if _docs else None,
)

# Allow Railway frontend URL via env variable, plus localhost for dev
frontend_url = os.environ.get("FRONTEND_URL", "http://localhost:5173").strip().rstrip("/")
if not frontend_url.startswith("http"):
    frontend_url = "https://" + frontend_url

origins = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:5174",
    "http://127.0.0.1:5174",
    frontend_url
]

# Exact origins only: a pattern such as *.railway.app would trust every site anyone can host there.
origins += [o.strip().rstrip("/") for o in os.environ.get("EXTRA_CORS_ORIGINS", "").split(",") if o.strip()]

MAX_UPLOAD_BYTES = 100 * http_guard.MB
# Added before CORS so CORS stays the outer layer and its headers reach the 403/413 answers too.
app.add_middleware(
    http_guard.RequestGuard,
    allowed_origins=origins,
    frontend_origins=origins,
    body_limit=int(os.environ.get("MAX_BODY_BYTES") or 2 * http_guard.MB),
    # Multipart framing adds a little on top of the file itself.
    upload_limit=MAX_UPLOAD_BYTES + http_guard.MB,
    upload_prefix="/static/uploads/",
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Serve uploaded media. The uploads mount is registered first (and explicitly)
# so it keeps serving files even when UPLOAD_DIR points outside the source tree
# at a mounted volume; the broader /static mount handles anything else.
app.mount("/static/uploads", StaticFiles(directory=UPLOAD_DIR), name="uploads")
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

# --- AUTH HELPER (Reading from Cookie) ---
def _bearer_token(request: Request) -> Optional[str]:
    auth_header = request.headers.get("Authorization") or ""
    return auth_header[7:].strip() or None if auth_header.startswith("Bearer ") else None

def get_current_user(request: Request, db: Session = Depends(database.get_db)):
    # The header wins over the cookie, so a cookie planted by another site cannot switch the account.
    token = _bearer_token(request) or request.cookies.get("access_token")
    if not token:
        raise HTTPException(status_code=401, detail="Not authenticated")

    payload = security.decode_session_token(token)
    if not payload:
        raise HTTPException(status_code=401, detail="Invalid or expired token")
        
    email: str = payload.get("sub")
    user = db.query(models.User).filter(models.User.email == email).first()
    if user is None:
        raise HTTPException(status_code=401, detail="User not found")
    return user

# 404, not 403, so the API never confirms the admin area exists.
SUPERUSER_ROLE = "superuser"

def require_superuser(current_user: models.User = Depends(get_current_user)) -> models.User:
    if current_user.role != SUPERUSER_ROLE:
        raise HTTPException(status_code=404, detail="Not found")
    return current_user

def require_admin_unlocked(request: Request, current_user: models.User = Depends(require_superuser)) -> models.User:
    # 403 leaks nothing here: only a confirmed superuser can get this far.
    token = request.headers.get("X-Admin-Token")
    if not token or not security.decode_admin_token(token, current_user.email):
        raise HTTPException(status_code=403, detail="Admin unlock required")
    return current_user

# --- OWNERSHIP HELPERS ---
# Sessions, matches and match events have no coach_id of their own — they are
# scoped through the team they belong to. These helpers keep every endpoint
# from reading or mutating another coach's data.

def owned_team_ids(db: Session, user: models.User) -> list[str]:
    rows = db.query(models.Team.id).filter(models.Team.coach_id == user.id).all()
    return [row[0] for row in rows]

def require_owned_team(db: Session, user: models.User, team_id: Optional[str]) -> models.Team:
    team = None
    if team_id:
        team = db.query(models.Team).filter(models.Team.id == team_id, models.Team.coach_id == user.id).first()
    if not team:
        raise HTTPException(status_code=404, detail="Team not found")
    return team

def readable_team_ids(db: Session, user: models.User) -> list[str]:
    # Owned teams plus teams shared with this coach. Only for reads — writes stay owner-only.
    member_rows = db.query(models.TeamMember.team_id).filter(models.TeamMember.user_id == user.id).all()
    return owned_team_ids(db, user) + [row[0] for row in member_rows]

def require_readable_team(db: Session, user: models.User, team_id: Optional[str]) -> models.Team:
    team = None
    if team_id and team_id in readable_team_ids(db, user):
        team = db.query(models.Team).filter(models.Team.id == team_id).first()
    if not team:
        raise HTTPException(status_code=404, detail="Team not found")
    return team

def member_permissions(member: Optional[models.TeamMember]) -> list[str]:
    return [a for a in team_library.split_csv(member.permissions if member else "") if a in TEAM_AREAS]

def writable_team_ids(db: Session, user: models.User, area: str) -> list[str]:
    # Owned teams plus the shared teams whose head coach opened `area` to this coach.
    rows = db.query(models.TeamMember).filter(models.TeamMember.user_id == user.id).all()
    return owned_team_ids(db, user) + [m.team_id for m in rows if area in member_permissions(m)]

def require_team_access(db: Session, user: models.User, team_id: Optional[str], area: str) -> models.Team:
    team = None
    if team_id and team_id in writable_team_ids(db, user, area):
        team = db.get(models.Team, team_id)
    if not team:
        raise HTTPException(status_code=404, detail="Team not found")
    return team

def team_owner(db: Session, team_id: Optional[str]) -> Optional[models.User]:
    team = db.get(models.Team, team_id) if team_id else None
    return db.get(models.User, team.coach_id) if team and team.coach_id else None

def require_owned_season(db: Session, coach_id: str, season_id: Optional[str]) -> None:
    """A season id from the client must be one of the coach's own (or the legacy shared default)."""
    if season_id in (None, DEFAULT_SEASON_ID):
        return
    if not db.query(models.Season.id).filter(models.Season.id == season_id, models.Season.coach_id == coach_id).first():
        raise HTTPException(status_code=404, detail="Season not found")

def require_member_season(db: Session, team: models.Team, season_id: Optional[str], user: models.User) -> None:
    """A co-coach writes only into the shared team's own season; the head coach only into their own seasons."""
    if team.coach_id != user.id:
        if season_id not in (None, team.season_id):
            raise HTTPException(status_code=404, detail="Season not found")
        return
    require_owned_season(db, user.id, season_id)

def own_player_ids(db: Session, owner_id: Optional[str], csv: Optional[str]) -> str:
    """The comma list with every id that is not one of the owner's players dropped."""
    ids = [i for i in team_library.split_csv(csv) if i][:200]
    if not ids:
        return ""
    owned = {row[0] for row in db.query(models.Player.id).filter(models.Player.id.in_(ids), models.Player.coach_id == owner_id).all()}
    return ",".join(i for i in ids if i in owned)

def touch(row, user: models.User) -> None:
    row.updated_by = user.id
    row.updated_at = models.utcnow()

def parse_iso_date(value: str) -> date:
    try:
        return datetime.strptime(value, "%Y-%m-%d").date()
    except (ValueError, TypeError):
        raise HTTPException(status_code=400, detail="Invalid date, expected YYYY-MM-DD")

def expand_series(frequency: str, weekdays: list[int], start_value: str, end_value: Optional[str], count: Optional[int] = None) -> tuple:
    """Validate a recurrence pattern ending on a date or after `count`
    occurrences; returns (start, end, weekdays, dates)."""
    start = parse_iso_date(start_value)
    if count is not None:
        if not (1 <= count <= recurrence.MAX_OCCURRENCES):
            raise HTTPException(status_code=400, detail=f"occurrences must be 1..{recurrence.MAX_OCCURRENCES}")
        # Far enough out for 200 monthly occurrences; trimmed to the real last date below.
        end = start.replace(year=start.year + 25, day=min(start.day, 28))
    elif end_value:
        end = parse_iso_date(end_value)
    else:
        raise HTTPException(status_code=400, detail="series_end_date or occurrences is required")
    if end < start:
        raise HTTPException(status_code=400, detail="series_end_date is before series_start_date")
    if frequency not in recurrence.FREQUENCIES:
        raise HTTPException(status_code=400, detail="frequency must be weekly, biweekly or monthly")
    if not weekdays or any(not (0 <= d <= 6) for d in weekdays):
        raise HTTPException(status_code=400, detail="weekdays must be a non-empty list of 0..6 (Mon..Sun)")
    days = sorted(set(weekdays))
    dates = recurrence.expand(start, end, frequency, days)
    if count is not None:
        dates = dates[:count]
    if not dates:
        raise HTTPException(status_code=400, detail="The pattern produces no dates in this range")
    return start, (dates[-1] if count is not None else end), days, dates

def delete_team_cascade(db: Session, team: models.Team):
    """Remove a team and everything that references it. The FK constraints on
    matches, sessions and series would otherwise abort the delete."""
    # ORM-level delete so the Match.events cascade also removes match events.
    for match in db.query(models.Match).filter(models.Match.team_id == team.id).all():
        db.delete(match)
    # No Match->Team relationship orders these deletes; flush before the team goes.
    db.flush()
    # Sessions before series — sessions hold the FK to training_series.
    db.query(models.TrainingSession).filter(models.TrainingSession.team_id == team.id).delete()
    db.query(models.TrainingSeries).filter(models.TrainingSeries.team_id == team.id).delete()
    db.query(models.Event).filter(models.Event.team_id == team.id).delete()
    db.query(models.EventSeries).filter(models.EventSeries.team_id == team.id).delete()
    team_library.delete_team_library(db, team)
    db.query(models.TeamMember).filter(models.TeamMember.team_id == team.id).delete()
    db.query(models.TeamInvite).filter(models.TeamInvite.team_id == team.id).delete()
    db.delete(team)  # player_assignments are removed via the relationship cascade


# ==========================
#     INPUT LIMITS
# ==========================
MEDIA_FIELDS = {"media_url", "diagram_url", "image_url"}
_UPLOAD_PATH_RE = re.compile(r"^/static/uploads/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpe?g|png|gif|webp|mp4|webm|ogg|ogv|mov|m4v|mkv|pdf)$")
# Inline files from before uploads existed. SVG stays out: it can carry script.
_DATA_IMAGE_RE = re.compile(r"^data:(image/(png|jpe?g|gif|webp)|video/(mp4|webm|ogg|quicktime|x-matroska)|application/pdf);base64,[A-Za-z0-9+/=\s]+$")
MAX_TEXT = 20_000
# Drawings are JSON shape lists, legacy media can be an inline image, a lineup carries a whole team.
MAX_LONG = {"drawing": 1_000_000, "lineup": 200_000}
MAX_SCREENSHOTS = 10


def is_media_url(value: Optional[str]) -> bool:
    """Media points at a file uploaded here (or an inline image from before uploads existed), never elsewhere."""
    if not value:
        return True
    if _DATA_IMAGE_RE.match(value):
        return True
    parts = urlsplit(value.strip())
    if parts.query or parts.fragment or not _UPLOAD_PATH_RE.match(parts.path):
        return False
    return (parts.scheme, bool(parts.netloc)) in (("", False), ("http", True), ("https", True))


def check_input(item, stored=None) -> None:
    """Length limits on free text and the media rule, for any create/update body.

    A value equal to what the row already holds passes, so legacy rows stay editable."""
    for field, value in item:
        if stored is not None and value == getattr(stored, field, object()):
            continue
        if isinstance(value, str):
            if field in MEDIA_FIELDS:
                if not is_media_url(value):
                    raise HTTPException(status_code=400, detail=f"{field} must be a file uploaded to CoachHub")
            elif len(value) > MAX_LONG.get(field, MAX_TEXT):
                raise HTTPException(status_code=400, detail=f"{field} is too long")
        elif field == "screenshot_urls" and value is not None:
            if len(value) > MAX_SCREENSHOTS or not all(isinstance(u, str) and u and is_media_url(u) and not u.startswith("data:") for u in value):
                raise HTTPException(status_code=400, detail="screenshot_urls must be up to 10 files uploaded to CoachHub")

# A lineup is a display snapshot: who stands where. Contact and health details stay on the player.
LINEUP_PLAYER_FIELDS = (
    "id", "firstName", "lastName", "position", "jerseyNumber", "status", "isTrial",
    "imageUrl", "imagePositionX", "imagePositionY", "positionSlot", "isStarter",
)


def _lineup_ids(raw: Optional[str]) -> set:
    try:
        slots = json.loads(raw or "[]")
    except ValueError:
        return set()
    if not isinstance(slots, list):
        return set()
    return {s["player"].get("id") for s in slots if isinstance(s, dict) and isinstance(s.get("player"), dict)}


def clean_lineup(db: Session, owner_id: Optional[str], raw: Optional[str], keep_ids: Optional[set] = None) -> Optional[str]:
    """Keeps only display fields of the owner's own players (and of `keep_ids`, players the stored lineup already had)."""
    if not raw:
        return raw
    try:
        slots = json.loads(raw)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid lineup")
    if not isinstance(slots, list) or len(slots) > 60:
        raise HTTPException(status_code=400, detail="Invalid lineup")
    ids = {s["player"].get("id") for s in slots if isinstance(s, dict) and isinstance(s.get("player"), dict)}
    ids = {i for i in ids if isinstance(i, str)}
    owned = {row[0] for row in db.query(models.Player.id).filter(models.Player.id.in_(ids), models.Player.coach_id == owner_id).all()} if ids else set()
    owned |= (keep_ids or set()) & ids
    cleaned = []
    for slot in slots:
        player = slot.get("player") if isinstance(slot, dict) else None
        if not isinstance(player, dict) or player.get("id") not in owned:
            continue
        kept = {k: player[k] for k in LINEUP_PLAYER_FIELDS if isinstance(player.get(k), (str, int, float, bool))}
        if not is_media_url(kept.get("imageUrl")):
            kept["imageUrl"] = ""
        kept = {k: v[:500] if isinstance(v, str) and k != "imageUrl" else v for k, v in kept.items()}
        cleaned.append({"slotId": str(slot.get("slotId") or "")[:60], "player": kept})
    return json.dumps(cleaned)


def _scrub_stored_lineups():
    # Lineups saved before clean_lineup carried whole player records, parent contacts included.
    db = database.SessionLocal()
    try:
        changed = 0
        rows = db.query(models.Match, models.Team.coach_id).join(models.Team, models.Match.team_id == models.Team.id).filter(models.Match.lineup.isnot(None)).all()
        for match, coach_id in rows:
            try:
                # Only fields go: players deleted since keep their place in the old lineup.
                cleaned = clean_lineup(db, coach_id, match.lineup, keep_ids=_lineup_ids(match.lineup))
            except HTTPException:
                cleaned = None
            if cleaned != match.lineup:
                match.lineup = cleaned
                changed += 1
        db.commit()
        if changed:
            logger.info("[startup] cleaned %d stored lineups", changed)
    except Exception as exc:  # pragma: no cover - best-effort startup migration
        db.rollback()
        logger.warning("[startup] lineup cleanup skipped: %s", exc)
    finally:
        db.close()

_scrub_stored_lineups()


# --- PUBLIC AUTH ROUTES ---

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
MIN_PASSWORD_LENGTH = 8
# Spent on unknown emails so a failed login takes as long whether or not the account exists.
_DUMMY_HASH = security.get_password_hash(secrets.token_urlsafe(16))


def normalize_email(email: str) -> str:
    return (email or "").strip().lower()


def _users_by_email(db: Session, email: str):
    return db.query(models.User).filter(func.lower(models.User.email) == normalize_email(email)).all()


def _verification_required() -> bool:
    # Opt-in: with a test sender (e.g. onboarding@resend.dev) mail never reaches new coaches,
    # and enforcing verification would lock every new account out.
    enabled = os.environ.get("REQUIRE_EMAIL_VERIFICATION", "").strip().lower() in ("1", "true", "yes")
    return enabled and bool(email_service.config.RESEND_API_KEY or email_service.config.SMTP_HOST)


def _client_ip(request: Request) -> str:
    # Behind Railway's proxy every request comes from the proxy; the proxy appends the real
    # client as the last X-Forwarded-For entry, which the client itself cannot overwrite.
    forwarded = [part.strip() for part in request.headers.get("x-forwarded-for", "").split(",") if part.strip()]
    if forwarded:
        return forwarded[-1]
    return request.client.host if request.client else "unknown"


def _limit(key: str, limit: int, window_seconds: int):
    if not rate_limit.hit(key, limit, window_seconds):
        security_log.warning("rate limit hit: %s", key)
        raise HTTPException(status_code=429, detail="Too many attempts. Please wait a few minutes and try again.")


def _check_password(password: str):
    if len(password or "") < MIN_PASSWORD_LENGTH:
        raise HTTPException(status_code=400, detail=f"Password must be at least {MIN_PASSWORD_LENGTH} characters")


@app.post("/register", response_model=schemas.User)
def register(user: schemas.UserCreate, request: Request, db: Session = Depends(database.get_db)):
    _limit(f"register:{_client_ip(request)}", 10, 3600)
    email = normalize_email(user.email)
    if not EMAIL_RE.match(email):
        raise HTTPException(status_code=400, detail="Please enter a valid email address")
    _check_password(user.password)

    # With verification on, the answer can stay the same for taken addresses,
    # so sign-up cannot be used to find out who has an account.
    verify = _verification_required()
    if _users_by_email(db, email):
        if verify:
            security_log.info("register: address already in use")
            return schemas.User(id=str(uuid.uuid4()), email=email, full_name=user.full_name, is_verified=False)
        raise HTTPException(status_code=400, detail="Email already registered")

    token = secrets.token_urlsafe(32)
    new_user = models.User(
        email=email,
        password=security.get_password_hash(user.password),
        full_name=user.full_name,
        is_verified=not verify,
        verification_token=security.hash_token(token) if verify else None,
        verification_token_expires=datetime.utcnow() + timedelta(hours=24) if verify else None,
    )
    db.add(new_user)
    db.commit()
    db.refresh(new_user)
    if verify:
        email_service.send_verification_email(new_user.email, token)
    security_log.info("register: new account %s", new_user.id)
    return new_user

@app.post("/login")
def login(user: schemas.UserLogin, request: Request, response: Response, db: Session = Depends(database.get_db)):
    email = normalize_email(user.email)
    ip = _client_ip(request)
    _limit(f"login:ip:{ip}", 30, 300)
    # Per address and client, so guessing from one place stops without locking the owner out everywhere.
    _limit(f"login:email:{email}:{ip}", 10, 900)
    _limit(f"login:email:{email}", 100, 3600)

    # Accounts created before emails were normalised may differ only in case; the password decides.
    db_user = next((u for u in _users_by_email(db, email) if security.verify_password(user.password, u.password)), None)
    if not db_user:
        security.verify_password(user.password, _DUMMY_HASH)
        security_log.warning("login failed from %s", _client_ip(request))
        raise HTTPException(status_code=401, detail="Invalid email or password")

    if not db_user.is_verified:
        raise HTTPException(status_code=403, detail="Please verify your email address before logging in. Check your inbox.")

    access_token = security.create_access_token(
        data={"sub": db_user.email}, expires_delta=timedelta(minutes=security.ACCESS_TOKEN_EXPIRE_MINUTES)
    )
    is_cross_origin = frontend_url.startswith("https://")
    response.set_cookie(
        key="access_token",
        value=access_token,
        httponly=True,
        max_age=security.ACCESS_TOKEN_EXPIRE_MINUTES * 60,
        expires=security.ACCESS_TOKEN_EXPIRE_MINUTES * 60,
        samesite="none" if is_cross_origin else "lax",
        secure=is_cross_origin,
    )
    security_log.info("login: user %s", db_user.id)
    return {
        "message": "Login successful",
        "access_token": access_token,
        "user": {
            "email": db_user.email,
            "full_name": db_user.full_name,
            "role": db_user.role or ROLE_COACH
        }
    }

@app.post("/logout")
def logout(request: Request, response: Response):
    # Both may be set and may differ; neither should keep working after a logout.
    for token in {_bearer_token(request), request.cookies.get("access_token")}:
        if token:
            security.blacklist_token(token)
    is_cross_origin = frontend_url.startswith("https://")
    response.delete_cookie("access_token", samesite="none" if is_cross_origin else "lax", secure=is_cross_origin, httponly=True)
    return {"message": "Logged out"}

@app.post("/forgot-password")
def forgot_password(request: schemas.ForgotPasswordRequest, http_request: Request, db: Session = Depends(database.get_db)):
    """Generates a password reset token and sends an email."""
    email = normalize_email(request.email)
    _limit(f"forgot:ip:{_client_ip(http_request)}", 10, 3600)
    _limit(f"forgot:email:{email}", 3, 3600)

    # Same response whether or not the account exists, so this endpoint
    # can't be used to probe which email addresses are registered.
    for user in _users_by_email(db, email):
        token = secrets.token_urlsafe(32)
        user.reset_token = security.hash_token(token)
        user.reset_token_expires = datetime.utcnow() + timedelta(hours=1)
        db.commit()
        email_service.send_reset_password_email(user.email, token)
        security_log.info("password reset requested for user %s", user.id)

    return {"message": "If an account exists for this email, a reset link has been sent."}

@app.post("/reset-password")
def reset_password(request: schemas.ResetPasswordRequest, http_request: Request, db: Session = Depends(database.get_db)):
    """Resets the password using a valid token."""
    _limit(f"reset:ip:{_client_ip(http_request)}", 20, 3600)
    user = db.query(models.User).filter(models.User.reset_token == security.hash_token(request.token)).first()
    if not user:
        raise HTTPException(status_code=400, detail="Invalid or expired reset token")
    if not user.reset_token_expires or user.reset_token_expires < datetime.utcnow():
        raise HTTPException(status_code=400, detail="Reset token has expired")
    _check_password(request.new_password)

    user.password = security.get_password_hash(request.new_password)
    user.reset_token = None
    user.reset_token_expires = None
    # The link proves control of the mailbox, which is what verification asks for.
    user.is_verified = True
    db.commit()
    security_log.info("password reset completed for user %s", user.id)
    return {"message": "Password has been successfully reset."}

@app.post("/verify-email")
def verify_email(request: schemas.VerifyEmailRequest, http_request: Request, db: Session = Depends(database.get_db)):
    """Verifies a user's email using the token."""
    _limit(f"verify:ip:{_client_ip(http_request)}", 20, 3600)
    user = db.query(models.User).filter(models.User.verification_token == security.hash_token(request.token)).first()
    if not user:
        raise HTTPException(status_code=400, detail="Invalid or expired verification token")
    if not user.verification_token_expires or user.verification_token_expires < datetime.utcnow():
        raise HTTPException(status_code=400, detail="Verification token has expired")

    user.is_verified = True
    user.verification_token = None
    user.verification_token_expires = None
    db.commit()
    return {"message": "Email verified successfully. You can now log in."}

@app.get("/me")
def get_me(current_user: models.User = Depends(get_current_user)):
    """Return the current user's profile based on the JWT cookie."""
    return {
        "email": current_user.email,
        "full_name": current_user.full_name,
        "role": current_user.role or ROLE_COACH
    }

# Mirrors what the frontend offers (images, videos, PDF). Anything else —
# especially .html/.svg which the static mount would serve executable —
# is rejected.
ALLOWED_UPLOAD_EXTENSIONS = {
    ".jpg", ".jpeg", ".png", ".gif", ".webp",
    ".mp4", ".webm", ".ogg", ".ogv", ".mov", ".m4v", ".mkv",
    ".pdf",
}

UPLOAD_NAME_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.[a-z0-9]{2,4})$")


def _iso_media(head: bytes) -> bool:
    return head[4:8] in (b"ftyp", b"moov", b"mdat", b"wide", b"free", b"skip")


# The first bytes must match the extension, so a page or script renamed to .png is refused.
_MAGIC = {
    ".jpg": lambda h: h.startswith(b"\xff\xd8\xff"),
    ".jpeg": lambda h: h.startswith(b"\xff\xd8\xff"),
    ".png": lambda h: h.startswith(b"\x89PNG\r\n\x1a\n"),
    ".gif": lambda h: h[:6] in (b"GIF87a", b"GIF89a"),
    ".webp": lambda h: h[:4] == b"RIFF" and h[8:12] == b"WEBP",
    ".pdf": lambda h: h.startswith(b"%PDF-"),
    ".webm": lambda h: h.startswith(b"\x1a\x45\xdf\xa3"),
    ".mkv": lambda h: h.startswith(b"\x1a\x45\xdf\xa3"),
    ".ogg": lambda h: h.startswith(b"OggS"),
    ".ogv": lambda h: h.startswith(b"OggS"),
    ".mp4": _iso_media,
    ".m4v": _iso_media,
    ".mov": _iso_media,
}


def is_upload_name(name: str) -> bool:
    match = UPLOAD_NAME_RE.match(name or "")
    return bool(match) and match.group(1) in ALLOWED_UPLOAD_EXTENSIONS


def upload_path(name: str) -> Optional[str]:
    """The file's path inside UPLOAD_DIR, or None for anything that is not a name /upload hands out."""
    if not is_upload_name(name):
        return None
    root = os.path.realpath(UPLOAD_DIR)
    path = os.path.realpath(os.path.join(root, name))
    return path if os.path.dirname(path) == root else None


@app.post("/upload")
async def upload_file(file: UploadFile = File(...), current_user: models.User = Depends(get_current_user)):
    """Save an uploaded file to disk and return its public URL path."""
    ext = os.path.splitext(file.filename or "")[1].lower()
    if ext not in ALLOWED_UPLOAD_EXTENSIONS:
        raise HTTPException(status_code=400, detail="Unsupported file type")
    head = await file.read(16)
    if not _MAGIC[ext](head):
        security_log.warning("upload refused: content does not match %s (user %s)", ext, current_user.id)
        raise HTTPException(status_code=400, detail="File content does not match its type")
    filename = f"{uuid.uuid4()}{ext}"
    dest = os.path.join(UPLOAD_DIR, filename)
    size = len(head)
    try:
        with open(dest, "wb") as f:
            f.write(head)
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_UPLOAD_BYTES:
                    raise HTTPException(status_code=413, detail="File too large")
                f.write(chunk)
    except BaseException:
        if os.path.exists(dest):
            os.remove(dest)
        raise
    return {"url": f"/static/uploads/{filename}"}

# ==========================
#         SEASONS
# ==========================
@app.get("/seasons", response_model=list[schemas.Season])
def get_seasons(db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    return db.query(models.Season).filter(models.Season.coach_id == current_user.id).all()

@app.post("/seasons", response_model=schemas.Season)
def create_season(item: schemas.SeasonCreate, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    db_item = models.Season(
        name=item.name,
        coach_id=current_user.id
    )
    db.add(db_item)
    db.commit()
    db.refresh(db_item)
    return db_item

@app.delete("/seasons/{season_id}")
def delete_season(season_id: str, background: BackgroundTasks, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    security_log.info("delete season %s requested by user %s", season_id, current_user.id)
    season = db.query(models.Season).filter(models.Season.id == season_id, models.Season.coach_id == current_user.id).first()
    if not season:
        raise HTTPException(status_code=404, detail="Season not found")

    # Clear everything that references the season — its teams (with their
    # matches/sessions) and any rows linked to the season directly. Without
    # this the FK constraints abort the delete with a 500.
    for team in db.query(models.Team).filter(models.Team.season_id == season_id).all():
        delete_team_cascade(db, team)
    db.query(models.TeamPlayer).filter(models.TeamPlayer.season_id == season_id).delete()
    for match in db.query(models.Match).filter(models.Match.season_id == season_id).all():
        db.delete(match)
    db.query(models.TrainingSession).filter(models.TrainingSession.season_id == season_id).delete()
    db.query(models.TrainingSeries).filter(models.TrainingSeries.season_id == season_id).delete()
    db.query(models.Event).filter(models.Event.season_id == season_id).delete()
    db.query(models.EventSeries).filter(models.EventSeries.season_id == season_id).delete()
    # Teams/matches must be gone before the season; nothing else orders the ORM deletes.
    db.flush()

    db.delete(season)
    db.commit()
    _gcal_resync(background, current_user)
    return {"message": "Season deleted successfully"}

# ==========================
#         FEEDBACK
# ==========================
@app.get("/feedback", response_model=list[schemas.FeedbackRequest])
def get_feedback(db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    return (
        db.query(models.FeedbackRequest)
        .filter(models.FeedbackRequest.coach_id == current_user.id)
        .order_by(models.FeedbackRequest.created_at.desc())
        .all()
    )

@app.post("/feedback", response_model=schemas.FeedbackRequest)
def create_feedback(item: schemas.FeedbackRequestCreate, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    check_input(item)
    if not item.title.strip() or not item.description.strip():
        raise HTTPException(status_code=400, detail="Title and description are required")

    db_item = models.FeedbackRequest(
        coach_id=current_user.id,
        type=item.type,
        title=item.title.strip(),
        description=item.description.strip(),
        screenshot_urls=item.screenshot_urls,
        status=FEEDBACK_STATUS_NEW,
    )
    db.add(db_item)
    db.commit()
    db.refresh(db_item)
    return db_item

# ==========================
#     ADMIN (SUPERUSER)
# ==========================
# The only cross-tenant routes: feedback, account metadata and counts, never coach content (SUPERUSER.md).

# In memory: resets on restart and isn't shared across workers.
ADMIN_UNLOCK_MAX_ATTEMPTS = 5
ADMIN_UNLOCK_LOCKOUT_MINUTES = 5
_admin_unlock_attempts: dict = {}

@app.post("/admin/unlock", response_model=schemas.AdminUnlockResponse)
def admin_unlock(
    item: schemas.AdminUnlockRequest,
    current_user: models.User = Depends(require_superuser),
):
    # Never 401: the frontend treats a 401 as an expired session and logs the coach out.
    if not security.admin_code_configured():
        raise HTTPException(
            status_code=503,
            detail="Admin access code is not configured on the server (ADMIN_ACCESS_CODE)",
        )

    now = datetime.utcnow()
    state = _admin_unlock_attempts.get(current_user.id)
    if state and state.get("until") and state["until"] > now:
        minutes = int((state["until"] - now).total_seconds() // 60) + 1
        raise HTTPException(status_code=429, detail=f"Too many attempts. Try again in {minutes} minute(s).")

    if not security.verify_admin_code(item.code):
        fails = (state.get("fails", 0) + 1) if state else 1
        locked = fails >= ADMIN_UNLOCK_MAX_ATTEMPTS
        _admin_unlock_attempts[current_user.id] = {
            "fails": 0 if locked else fails,
            "until": now + timedelta(minutes=ADMIN_UNLOCK_LOCKOUT_MINUTES) if locked else None,
        }
        security_log.warning("admin unlock failed for user %s (%d)", current_user.id, fails)
        raise HTTPException(status_code=403, detail="Invalid access code")

    _admin_unlock_attempts.pop(current_user.id, None)
    security_log.info("admin unlocked by user %s", current_user.id)
    return schemas.AdminUnlockResponse(
        admin_token=security.create_admin_token(current_user.email),
        expires_in_minutes=security.ADMIN_UNLOCK_EXPIRE_MINUTES,
    )

@app.get("/admin/stats", response_model=schemas.AdminStats)
def admin_get_stats(db: Session = Depends(database.get_db), admin: models.User = Depends(require_admin_unlocked)):
    def count(model) -> int:
        return db.query(func.count(model.id)).scalar() or 0
    status_counts = dict(
        db.query(models.FeedbackRequest.status, func.count(models.FeedbackRequest.id))
        .group_by(models.FeedbackRequest.status)
        .all()
    )
    return schemas.AdminStats(
        users=count(models.User),
        teams=count(models.Team),
        players=count(models.Player),
        training_sessions=count(models.TrainingSession),
        matches=count(models.Match),
        feedback_total=sum(status_counts.values()),
        feedback_new=status_counts.get("new", 0),
        feedback_in_progress=status_counts.get("in_progress", 0),
        feedback_resolved=status_counts.get("resolved", 0),
    )

@app.get("/admin/users", response_model=list[schemas.AdminUserItem])
def admin_get_users(db: Session = Depends(database.get_db), admin: models.User = Depends(require_admin_unlocked)):
    team_counts = dict(
        db.query(models.Team.coach_id, func.count(models.Team.id))
        .group_by(models.Team.coach_id).all()
    )
    feedback_counts = dict(
        db.query(models.FeedbackRequest.coach_id, func.count(models.FeedbackRequest.id))
        .group_by(models.FeedbackRequest.coach_id).all()
    )
    users = db.query(models.User).order_by(models.User.created_at.desc()).all()
    return [
        schemas.AdminUserItem(
            id=u.id,
            email=u.email,
            full_name=u.full_name,
            role=u.role or ROLE_COACH,
            is_verified=bool(u.is_verified),
            created_at=u.created_at,
            team_count=team_counts.get(u.id, 0),
            feedback_count=feedback_counts.get(u.id, 0),
        )
        for u in users
    ]

def _admin_feedback_item(fb: models.FeedbackRequest, email: str, full_name: Optional[str]) -> schemas.AdminFeedbackItem:
    return schemas.AdminFeedbackItem(
        id=fb.id,
        type=fb.type,
        title=fb.title,
        description=fb.description,
        screenshot_urls=fb.screenshot_urls,
        status=fb.status,
        created_at=fb.created_at,
        coach_email=email,
        coach_name=full_name,
    )

@app.get("/admin/feedback", response_model=list[schemas.AdminFeedbackItem])
def admin_get_feedback(db: Session = Depends(database.get_db), admin: models.User = Depends(require_admin_unlocked)):
    rows = (
        db.query(models.FeedbackRequest, models.User.email, models.User.full_name)
        .join(models.User, models.User.id == models.FeedbackRequest.coach_id)
        .order_by(models.FeedbackRequest.created_at.desc())
        .all()
    )
    return [_admin_feedback_item(fb, email, full_name) for fb, email, full_name in rows]

@app.put("/admin/feedback/{feedback_id}/status", response_model=schemas.AdminFeedbackItem)
def admin_update_feedback_status(feedback_id: str, item: schemas.AdminFeedbackStatusUpdate, background: BackgroundTasks, db: Session = Depends(database.get_db), admin: models.User = Depends(require_admin_unlocked)):
    fb = db.query(models.FeedbackRequest).filter(models.FeedbackRequest.id == feedback_id).first()
    if not fb:
        raise HTTPException(status_code=404, detail="Feedback not found")
    newly_resolved = item.status == FEEDBACK_STATUS_RESOLVED and fb.status != FEEDBACK_STATUS_RESOLVED
    fb.status = item.status
    db.commit()
    db.refresh(fb)
    author = db.query(models.User).filter(models.User.id == fb.coach_id).first()
    # Only on the change to resolved, so saving the same status again sends nothing; after the response so the admin never waits on mail.
    if newly_resolved and author:
        background.add_task(email_service.send_feedback_resolved_email, author.email, author.full_name, fb.title)
    return _admin_feedback_item(fb, author.email if author else "", author.full_name if author else None)

# ==========================
#     GOOGLE CALENDAR
# ==========================

def _google_account(db: Session, user: models.User) -> Optional[models.GoogleAccount]:
    return db.query(models.GoogleAccount).filter(models.GoogleAccount.coach_id == user.id).first()

def _google_status(db: Session, user: models.User) -> schemas.GoogleStatus:
    account = _google_account(db, user)
    return schemas.GoogleStatus(
        configured=google_calendar.is_configured(),
        connected=bool(account and account.refresh_token),
        google_email=account.google_email if account else None,
        calendar_id=account.calendar_id if account else None,
        time_zone=account.time_zone if account else None,
        push_enabled=bool(account and account.channel_id),
        last_synced_at=account.last_synced_at if account else None,
        last_error=account.last_error if account else None,
    )

@app.get("/google/status", response_model=schemas.GoogleStatus)
def google_status(db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    return _google_status(db, current_user)

@app.post("/google/auth-url", response_model=schemas.GoogleAuthUrl)
def google_auth_url(item: schemas.GoogleConnectRequest, current_user: models.User = Depends(get_current_user)):
    if not google_calendar.is_configured():
        raise HTTPException(status_code=503, detail="Google Calendar is not configured on the server")
    state = google_calendar.make_state(current_user.email, item.time_zone or "UTC")
    return schemas.GoogleAuthUrl(auth_url=google_calendar.build_auth_url(state))

@app.get("/auth/google/callback")
def google_callback(request: Request, background: BackgroundTasks, db: Session = Depends(database.get_db)):
    # Google redirects the browser here, so the coach comes from the signed state, not the cookie.
    def back(status: str):
        return RedirectResponse(f"{frontend_url}/?google={status}", status_code=302)

    if request.query_params.get("error"):
        return back("denied")
    code = request.query_params.get("code")
    payload = google_calendar.read_state(request.query_params.get("state") or "")
    if not code or not payload:
        return back("failed")

    user = db.query(models.User).filter(models.User.email == payload.get("sub")).first()
    if not user:
        return back("failed")

    try:
        tokens = google_calendar.exchange_code(code)
    except google_calendar.GoogleError:
        return back("failed")

    refresh = tokens.get("refresh_token")
    access = tokens.get("access_token")
    if not access:
        return back("failed")

    account = _google_account(db, user)
    if not account:
        account = models.GoogleAccount(coach_id=user.id)
        db.add(account)
    # Google omits the refresh token on re-consent; keep the stored one.
    if refresh:
        account.refresh_token = google_calendar.encrypt(refresh)
    if not account.refresh_token:
        return back("failed")
    account.access_token = google_calendar.encrypt(access)
    account.token_expires_at = models.utcnow() + timedelta(seconds=int(tokens.get("expires_in", 3600)))
    account.time_zone = payload.get("tz") or "UTC"
    account.google_email = google_calendar.userinfo_email(access) or account.google_email
    account.last_error = None
    db.commit()

    # Don't hold the browser on the redirect for the first sync.
    background.add_task(google_calendar.sync_in_background, user.id)
    return back("connected")

@app.post("/google/sync", response_model=schemas.GoogleSyncResult)
def google_sync(db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    account = _google_account(db, current_user)
    if not account or not account.refresh_token:
        raise HTTPException(status_code=400, detail="Google Calendar is not connected")
    try:
        result = google_calendar.sync(db, account)
    except google_calendar.GoogleError as exc:
        account.last_error = str(exc)[:500]
        db.commit()
        raise HTTPException(status_code=502, detail=str(exc))
    return schemas.GoogleSyncResult(**result)

@app.delete("/google/disconnect", response_model=schemas.GoogleStatus)
def google_disconnect(db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    account = _google_account(db, current_user)
    if account:
        try:
            token = google_calendar.access_token_for(db, account)
            google_calendar.stop_watch(account, token)
        except Exception:
            pass
        refresh = google_calendar.decrypt(account.refresh_token)
        if refresh:
            google_calendar.revoke(refresh)
        db.delete(account)
        db.commit()
    return _google_status(db, current_user)

@app.post("/google/webhook")
def google_webhook(request: Request, background: BackgroundTasks, db: Session = Depends(database.get_db)):
    # The channel token proves the ping belongs to our watch.
    channel_id = request.headers.get("X-Goog-Channel-ID")
    if not channel_id:
        return {"ok": True}
    account = db.query(models.GoogleAccount).filter(models.GoogleAccount.channel_id == channel_id).first()
    if not account or account.channel_token != request.headers.get("X-Goog-Channel-Token"):
        return {"ok": True}
    if request.headers.get("X-Goog-Resource-State") != "sync":
        background.add_task(google_calendar.sync_in_background, account.coach_id)
    return {"ok": True}

def _gcal_push(background: BackgroundTasks, user: models.User, kind: str, item_id: str):
    if google_calendar.is_configured():
        background.add_task(google_calendar.push_item, user.id, kind, item_id)

def _gcal_delete(background: BackgroundTasks, user: models.User, kind: str, item_id: str):
    if google_calendar.is_configured():
        background.add_task(google_calendar.delete_item, user.id, kind, item_id)

def _gcal_resync(background: BackgroundTasks, user: models.User):
    if google_calendar.is_configured():
        background.add_task(google_calendar.sync_in_background, user.id)

# ==========================
#      CALENDAR EVENTS
# ==========================
@app.get("/events", response_model=list[schemas.Event])
def get_events(team_id: Optional[str] = None, season_id: Optional[str] = None, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    if team_id:
        require_readable_team(db, current_user, team_id)
        query = db.query(models.Event).filter(models.Event.team_id == team_id)
    else:
        query = db.query(models.Event).filter(models.Event.coach_id == current_user.id)
    if season_id:
        query = query.filter(models.Event.season_id == season_id)
    return query.all()

@app.post("/events", response_model=schemas.Event)
def create_event(item: schemas.EventCreate, background: BackgroundTasks, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    owner = current_user
    if item.team_id:
        team = require_team_access(db, current_user, item.team_id, "events")
        require_member_season(db, team, item.season_id, current_user)
        owner = team_owner(db, team.id)
    date_obj = parse_iso_date(item.date)
    db_item = models.Event(
        title=item.title,
        description=item.description,
        location=item.location,
        date=date_obj,
        start_time=item.start_time,
        end_time=item.end_time,
        team_id=item.team_id,
        season_id=item.season_id,
        coach_id=owner.id,
    )
    touch(db_item, current_user)
    db.add(db_item)
    db.commit()
    db.refresh(db_item)
    _gcal_push(background, owner, "event", db_item.id)
    return db_item

def _editable_event(db: Session, user: models.User, event_id: str) -> models.Event:
    event = db.query(models.Event).filter(
        models.Event.id == event_id,
        or_(models.Event.coach_id == user.id, models.Event.team_id.in_(writable_team_ids(db, user, "events"))),
    ).first()
    if not event:
        raise HTTPException(status_code=404, detail="Event not found")
    return event

@app.put("/events/{id}", response_model=schemas.Event)
def update_event(
    id: str,
    item: schemas.EventCreate,
    background: BackgroundTasks,
    scope: schemas.SeriesScope = "this",
    db: Session = Depends(database.get_db),
    current_user: models.User = Depends(get_current_user),
):
    db_item = _editable_event(db, current_user, id)
    # Series rows and the Google calendar belong to the event's coach, also when a co-coach edits.
    owner = db.get(models.User, db_item.coach_id) or current_user

    if scope in ("future", "all") and db_item.series_id:
        # Dates stay put — the pattern is what places each occurrence.
        series = db.query(models.EventSeries).filter(
            models.EventSeries.id == db_item.series_id, models.EventSeries.coach_id == db_item.coach_id,
        ).first()
        rows = db.query(models.Event).filter(
            models.Event.series_id == db_item.series_id, models.Event.coach_id == db_item.coach_id,
        )
        if scope == "future":
            rows = rows.filter(models.Event.date >= db_item.date)
        for target in [series, *rows.all()]:
            if target is None:
                continue
            target.title = item.title
            target.description = item.description
            target.location = item.location
            target.start_time = item.start_time
            target.end_time = item.end_time
            if isinstance(target, models.Event):
                touch(target, current_user)
        db.commit()
        db.refresh(db_item)
        _gcal_resync(background, owner)
        return db_item

    db_item.title = item.title
    db_item.description = item.description
    db_item.location = item.location
    db_item.date = parse_iso_date(item.date)
    db_item.start_time = item.start_time
    db_item.end_time = item.end_time
    touch(db_item, current_user)
    db.commit()
    db.refresh(db_item)
    _gcal_push(background, owner, "event", db_item.id)
    return db_item

@app.delete("/events/{id}")
def delete_event(
    id: str,
    background: BackgroundTasks,
    scope: schemas.SeriesScope = "this",
    db: Session = Depends(database.get_db),
    current_user: models.User = Depends(get_current_user),
):
    db_item = _editable_event(db, current_user, id)
    # Series rows and the Google calendar belong to the event's coach, also when a co-coach edits.
    owner = db.get(models.User, db_item.coach_id) or current_user

    if scope in ("future", "all") and db_item.series_id:
        series = db.query(models.EventSeries).filter(
            models.EventSeries.id == db_item.series_id, models.EventSeries.coach_id == db_item.coach_id,
        ).first()
        rows = db.query(models.Event).filter(
            models.Event.series_id == db_item.series_id, models.Event.coach_id == db_item.coach_id,
        )
        if scope == "future":
            rows = rows.filter(models.Event.date >= db_item.date)
        rows.delete(synchronize_session=False)
        if series:
            previous_day = db_item.date - timedelta(days=1)
            if scope == "all" or previous_day < series.series_start_date:
                db.delete(series)
            else:
                series.series_end_date = previous_day
        db.commit()
        _gcal_resync(background, owner)
        return {"message": "Series events deleted"}

    db.delete(db_item)
    db.commit()
    _gcal_delete(background, owner, "event", id)
    return {"message": "Deleted"}

@app.post("/event_series")
def create_event_series(item: schemas.EventSeriesCreate, background: BackgroundTasks, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    owner = current_user
    if item.team_id:
        team = require_team_access(db, current_user, item.team_id, "events")
        require_member_season(db, team, item.season_id, current_user)
        owner = team_owner(db, team.id)
    if item.season_id and not db.query(models.Season).filter(models.Season.id == item.season_id, models.Season.coach_id == owner.id).first():
        raise HTTPException(status_code=404, detail="Season not found")
    start, end, days, dates = expand_series(item.frequency, item.weekdays, item.series_start_date, item.series_end_date, item.occurrences)

    series = models.EventSeries(
        coach_id=owner.id, team_id=item.team_id, season_id=item.season_id,
        frequency=item.frequency, weekdays=",".join(str(d) for d in days),
        series_start_date=start, series_end_date=end,
        title=item.title, description=item.description, location=item.location,
        start_time=item.start_time, end_time=item.end_time,
    )
    db.add(series)
    db.flush()
    for d in dates:
        db.add(models.Event(
            coach_id=owner.id, team_id=item.team_id, season_id=item.season_id,
            title=item.title, description=item.description, location=item.location,
            date=d, start_time=item.start_time, end_time=item.end_time, series_id=series.id,
            updated_by=current_user.id, updated_at=models.utcnow(),
        ))
    db.commit()
    _gcal_resync(background, owner)
    return {"series_id": series.id, "occurrences_created": len(dates)}

# ==========================
#    CUSTOM FORMATIONS
# ==========================
@app.get("/custom_formations", response_model=list[schemas.CustomFormation])
def get_custom_formations(team_id: Optional[str] = None, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    """With ?team_id= the formations of that team's owner, so a co-coach sees the shape a match was saved in."""
    owner_id = require_readable_team(db, current_user, team_id).coach_id if team_id else current_user.id
    return db.query(models.CustomFormation).filter(models.CustomFormation.coach_id == owner_id).all()

@app.post("/custom_formations", response_model=schemas.CustomFormation)
def create_custom_formation(item: schemas.CustomFormationCreate, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    db_item = models.CustomFormation(
        name=item.name,
        positions=item.positions,
        coach_id=current_user.id
    )
    db.add(db_item)
    db.commit()
    db.refresh(db_item)
    return db_item

@app.delete("/custom_formations/{formation_id}")
def delete_custom_formation(formation_id: str, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    formation = db.query(models.CustomFormation).filter(models.CustomFormation.id == formation_id, models.CustomFormation.coach_id == current_user.id).first()
    if not formation:
        raise HTTPException(status_code=404, detail="Custom formation not found")
    db.delete(formation)
    db.commit()
    return {"message": "Custom formation deleted successfully"}

# ==========================
#          TEAMS
# ==========================
@app.get("/teams")
def get_teams(season_id: Optional[str] = None, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    query = db.query(models.Team).filter(models.Team.coach_id == current_user.id)
    if season_id:
        query = query.filter(models.Team.season_id == season_id)
    return query.all()

@app.post("/teams", response_model=schemas.Team)
def create_team(item: schemas.TeamCreate, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    require_owned_season(db, current_user.id, item.season_id)
    db_item = models.Team(
        name=item.name,
        formation=item.formation,
        season_id=item.season_id,
        coach_id=current_user.id
    )
    db.add(db_item)
    db.commit()
    db.refresh(db_item)
    return db_item

@app.put("/teams/{id}", response_model=schemas.Team)
def update_team(id: str, item: schemas.TeamCreate, background: BackgroundTasks, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    db_item = db.query(models.Team).filter(models.Team.id == id, models.Team.coach_id == current_user.id).first()
    if not db_item:
        raise HTTPException(status_code=404, detail="Team not found")

    renamed = db_item.name != item.name
    db_item.name = item.name
    db_item.formation = item.formation
    db.commit()
    db.refresh(db_item)
    # The team name is the title prefix on every one of its events.
    if renamed:
        _gcal_resync(background, current_user)
    return db_item

@app.post("/teams/{id}/clone")
def clone_team(id: str, target_season_id: str, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    source_team = db.query(models.Team).filter(models.Team.id == id, models.Team.coach_id == current_user.id).first()
    if not source_team:
        raise HTTPException(status_code=404, detail="Source team not found")
    require_owned_season(db, current_user.id, target_season_id)

    # Create new team
    new_team = models.Team(
        name=source_team.name,
        formation=source_team.formation,
        season_id=target_season_id,
        coach_id=current_user.id
    )
    db.add(new_team)
    db.commit()
    db.refresh(new_team)
    
    # Copy players
    source_players = db.query(models.TeamPlayer).filter(models.TeamPlayer.team_id == id).all()
    for sp in source_players:
        new_tp = models.TeamPlayer(
            team_id=new_team.id,
            player_id=sp.player_id,
            season_id=target_season_id,
            performance=sp.performance
        )
        db.add(new_tp)
    team_library.clone_team_library(db, source_team, new_team)
    for member in db.query(models.TeamMember).filter(models.TeamMember.team_id == id).all():
        db.add(models.TeamMember(team_id=new_team.id, user_id=member.user_id, permissions=member.permissions))

    db.commit()
    return new_team

@app.delete("/teams/{id}")
def delete_team(id: str, background: BackgroundTasks, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    security_log.info("delete team %s requested by user %s", id, current_user.id)
    db_item = db.query(models.Team).filter(models.Team.id == id, models.Team.coach_id == current_user.id).first()
    if not db_item:
        raise HTTPException(status_code=404, detail="Team not found")

    delete_team_cascade(db, db_item)
    db.commit()
    _gcal_resync(background, current_user)
    return {"message": "Deleted"}

# ==========================
#     TEAM SHARING (members & invites)
# ==========================
def _user_label(user: Optional[models.User]) -> Optional[str]:
    return (user.full_name or user.email) if user else None

def _team_summary(db: Session, team: models.Team, user: models.User) -> dict:
    season = db.get(models.Season, team.season_id) if team.season_id else None
    owner = db.get(models.User, team.coach_id) if team.coach_id else None
    return {
        "id": team.id, "name": team.name, "formation": team.formation, "season_id": team.season_id,
        "season_name": season.name if season else None,
        "owner_name": _user_label(owner),
        "is_owner": team.coach_id == user.id,
        # What the caller may edit here: everything on an own team, the opened areas on a shared one.
        "permissions": list(TEAM_AREAS) if team.coach_id == user.id else member_permissions(db.get(models.TeamMember, (team.id, user.id))),
    }

def _open_invites(db: Session):
    return db.query(models.TeamInvite).filter(
        models.TeamInvite.status == INVITE_PENDING,
        models.TeamInvite.expires_at > models.utcnow(),
    )

@app.get("/teams/accessible")
def get_accessible_teams(db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    """Every team the coach can open: their own across all seasons, then the ones shared with them."""
    ids = readable_team_ids(db, current_user)
    teams = db.query(models.Team).filter(models.Team.id.in_(ids)).all() if ids else []
    return [_team_summary(db, t, current_user) for t in teams]

@app.get("/teams/{team_id}/members")
def get_team_members(team_id: str, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    team = require_readable_team(db, current_user, team_id)
    owner = db.get(models.User, team.coach_id)
    rows = (
        db.query(models.TeamMember, models.User)
        .join(models.User, models.TeamMember.user_id == models.User.id)
        .filter(models.TeamMember.team_id == team_id)
        .order_by(models.TeamMember.joined_at)
        .all()
    )
    is_owner = team.coach_id == current_user.id

    def email_for(u: models.User) -> Optional[str]:
        # Members see names only; addresses are for the head coach and the head coach's own address.
        return u.email if is_owner or u.id == current_user.id or u.id == team.coach_id else None

    def name_for(u: models.User) -> str:
        return u.full_name or email_for(u) or (u.email or "").split("@")[0]

    members = [{"user_id": owner.id, "name": name_for(owner), "email": email_for(owner), "role": "owner",
                "is_me": owner.id == current_user.id, "permissions": list(TEAM_AREAS)}] if owner else []
    members += [{"user_id": u.id, "name": name_for(u), "email": email_for(u), "role": "member",
                 "is_me": u.id == current_user.id, "permissions": member_permissions(m)} for m, u in rows]
    invites = []
    # Pending invites are the owner's business; members only see who is in the team.
    if team.coach_id == current_user.id:
        invites = [
            {"id": i.id, "email": i.email, "expires_at": i.expires_at.isoformat()}
            for i in _open_invites(db).filter(models.TeamInvite.team_id == team_id).order_by(models.TeamInvite.created_at)
        ]
    return {"members": members, "invites": invites}

@app.post("/teams/{team_id}/invites")
def invite_to_team(team_id: str, item: schemas.TeamInviteCreate, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    team = require_owned_team(db, current_user, team_id)
    email = item.email.strip().lower()
    if "@" not in email or len(email) > 254:
        raise HTTPException(status_code=400, detail="Invalid email")
    if email == (current_user.email or "").lower():
        raise HTTPException(status_code=400, detail="You already own this team")
    invitee = db.query(models.User).filter(func.lower(models.User.email) == email).first()
    if invitee and db.get(models.TeamMember, (team.id, invitee.id)):
        raise HTTPException(status_code=409, detail="Already a member")
    if _open_invites(db).filter(models.TeamInvite.team_id == team.id, models.TeamInvite.email == email).first():
        raise HTTPException(status_code=409, detail="Already invited")
    now = models.utcnow()
    recent = db.query(models.TeamInvite).filter(
        models.TeamInvite.invited_by == current_user.id, models.TeamInvite.created_at > now - timedelta(days=1),
    ).count()
    if recent >= MAX_INVITES_PER_DAY:
        raise HTTPException(status_code=429, detail="Too many invites today. Please try again tomorrow.")
    invite = models.TeamInvite(
        team_id=team.id, email=email, invited_by=current_user.id,
        created_at=now, expires_at=now + timedelta(days=INVITE_VALID_DAYS),
    )
    db.add(invite)
    db.commit()
    security_log.info("invite: team %s by user %s", team.id, current_user.id)
    return {"id": invite.id, "email": invite.email, "expires_at": invite.expires_at.isoformat()}

@app.delete("/team_invites/{id}")
def cancel_invite(id: str, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    invite = _open_invites(db).filter(
        models.TeamInvite.id == id, models.TeamInvite.team_id.in_(owned_team_ids(db, current_user)),
    ).first()
    if not invite:
        raise HTTPException(status_code=404, detail="Invite not found")
    invite.status = "cancelled"
    db.commit()
    return {"message": "Cancelled"}

MAX_INVITES_PER_DAY = 20

def _my_invite(db: Session, user: models.User, invite_id: Optional[str] = None):
    # An invite goes to a mailbox; only an account that proved it holds that mailbox may take it.
    if not user.is_verified:
        if invite_id is None:
            return []
        raise HTTPException(status_code=404, detail="Invite not found")
    query = _open_invites(db).filter(models.TeamInvite.email == normalize_email(user.email))
    if invite_id is None:
        return query.order_by(models.TeamInvite.created_at).all()
    invite = query.filter(models.TeamInvite.id == invite_id).first()
    if not invite:
        raise HTTPException(status_code=404, detail="Invite not found")
    return invite

@app.get("/invites")
def get_my_invites(db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    result = []
    for invite in _my_invite(db, current_user):
        team = db.get(models.Team, invite.team_id)
        if not team:
            continue
        summary = _team_summary(db, team, current_user)
        inviter = db.get(models.User, invite.invited_by)
        result.append({
            "id": invite.id, "team_id": team.id, "team_name": team.name,
            "season_name": summary["season_name"], "invited_by": _user_label(inviter),
            # The display name is chosen by its owner; the address is what the invitee can trust.
            "invited_by_email": inviter.email if inviter else None,
            "expires_at": invite.expires_at.isoformat(),
        })
    return result

@app.post("/invites/{id}/accept")
def accept_invite(id: str, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    invite = _my_invite(db, current_user, id)
    team = db.get(models.Team, invite.team_id)
    if not team:
        raise HTTPException(status_code=404, detail="Invite not found")
    invite.status = "accepted"
    security_log.info("invite accepted: team %s by user %s", team.id, current_user.id)
    if team.coach_id != current_user.id and not db.get(models.TeamMember, (team.id, current_user.id)):
        db.add(models.TeamMember(team_id=team.id, user_id=current_user.id))
    db.commit()
    return _team_summary(db, team, current_user)

@app.post("/invites/{id}/decline")
def decline_invite(id: str, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    invite = _my_invite(db, current_user, id)
    invite.status = "declined"
    db.commit()
    return {"message": "Declined"}

@app.put("/teams/{team_id}/members/{user_id}")
def set_member_permissions(team_id: str, user_id: str, item: schemas.MemberPermissionsUpdate, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    """The head coach opens areas of the team to a co-coach for editing."""
    require_owned_team(db, current_user, team_id)
    member = db.get(models.TeamMember, (team_id, user_id))
    if not member:
        raise HTTPException(status_code=404, detail="Member not found")
    if any(area not in TEAM_AREAS for area in item.permissions):
        raise HTTPException(status_code=400, detail=f"permissions must be a subset of {', '.join(TEAM_AREAS)}")
    member.permissions = ",".join(a for a in TEAM_AREAS if a in item.permissions)
    db.commit()
    return {"user_id": user_id, "permissions": member_permissions(member)}

@app.delete("/teams/{team_id}/members/{user_id}")
def remove_team_member(team_id: str, user_id: str, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    """The owner removes a member; a member can only remove themselves (leave)."""
    team = require_readable_team(db, current_user, team_id)
    if team.coach_id != current_user.id and user_id != current_user.id:
        raise HTTPException(status_code=404, detail="Member not found")
    member = db.get(models.TeamMember, (team_id, user_id))
    if not member:
        raise HTTPException(status_code=404, detail="Member not found")
    db.delete(member)
    db.commit()
    security_log.info("member %s removed from team %s by user %s", user_id, team_id, current_user.id)
    return {"message": "Removed"}

@app.get("/me/calendar")
def get_my_calendar(start: str, end: str, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    """Trainings, matches and events of every team the coach can see, between two dates (inclusive)."""
    start_date, end_date = parse_iso_date(start), parse_iso_date(end)
    if end_date < start_date or (end_date - start_date).days > 400:
        raise HTTPException(status_code=400, detail="Invalid date range")
    ids = readable_team_ids(db, current_user)
    items = []
    if ids:
        for s in db.query(models.TrainingSession).filter(
            models.TrainingSession.team_id.in_(ids), models.TrainingSession.date >= start_date, models.TrainingSession.date <= end_date,
        ):
            items.append({"kind": "training", "id": s.id, "team_id": s.team_id, "date": s.date.isoformat(),
                          "start_time": s.start_time, "end_time": s.end_time, "title": s.focus, "location": None})
        for m in db.query(models.Match).filter(
            models.Match.team_id.in_(ids), models.Match.date >= start_date, models.Match.date <= end_date,
        ):
            items.append({"kind": "match", "id": m.id, "team_id": m.team_id, "date": m.date.isoformat(),
                          "start_time": m.time, "end_time": None, "title": m.opponent, "location": m.location})
    # Team events of shared teams plus all of the coach's own events, team-less ones included.
    event_filter = models.Event.coach_id == current_user.id
    if ids:
        event_filter = event_filter | models.Event.team_id.in_(ids)
    for e in db.query(models.Event).filter(event_filter, models.Event.date >= start_date, models.Event.date <= end_date):
        items.append({"kind": "event", "id": e.id, "team_id": e.team_id, "date": e.date.isoformat(),
                      "start_time": e.start_time, "end_time": e.end_time, "title": e.title, "location": e.location})
    items.sort(key=lambda i: (i["date"], i["start_time"] or ""))
    return items

# ==========================
#     LIBRARY SCOPE (personal / team)
# ==========================
def _library_rows(db: Session, user: models.User, model, team_id: Optional[str]):
    """?team_id= lists that team's library; without it, the caller's personal one."""
    if team_id:
        require_readable_team(db, user, team_id)
        return db.query(model).filter(model.team_id == team_id).all()
    return db.query(model).filter(model.coach_id == user.id, model.team_id.is_(None)).all()

def _library_owner(db: Session, user: models.User, team_id: Optional[str]) -> dict:
    """Owner columns for a new library row: the team's when ?team_id= is given, else the caller's."""
    if team_id:
        team = require_team_access(db, user, team_id, "library")
        return {"coach_id": team.coach_id, "team_id": team.id}
    return {"coach_id": user.id, "team_id": None}

def _editable_library_row(db: Session, user: models.User, model, item_id: str):
    """The caller's own rows (personal and owned teams) or rows of a team that opened its library to them."""
    row = db.query(model).filter(
        model.id == item_id,
        or_(model.coach_id == user.id, model.team_id.in_(writable_team_ids(db, user, "library"))),
    ).first()
    if not row:
        raise HTTPException(status_code=404, detail="Item not found")
    return row

@app.post("/teams/{team_id}/library/import", response_model=schemas.LibraryBundle)
def import_into_team_library(team_id: str, item: schemas.LibraryImport, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    """Copies items from the caller's personal library into the team (once; a repeat returns the earlier copy)."""
    # Drills alone also come in with training rights: saving a session with them makes the same copy.
    drills_only = bool(item.exercise_ids) and not (item.basic_ids or item.principle_ids or item.tactic_ids)
    if drills_only and team_id in writable_team_ids(db, current_user, "training"):
        team = db.get(models.Team, team_id)
    else:
        team = require_team_access(db, current_user, team_id, "library")
    sources = []
    for model, ids in ((models.Exercise, item.exercise_ids), (models.Basic, item.basic_ids), (models.Principle, item.principle_ids), (models.Tactic, item.tactic_ids)):
        if not ids:
            continue
        rows = db.query(model).filter(model.id.in_(ids), model.coach_id == current_user.id, model.team_id.is_(None)).all()
        if len(rows) != len(set(ids)):
            raise HTTPException(status_code=404, detail="Library item not found")
        sources += rows
    rows = team_library.copy_to_team(db, team, sources)
    db.commit()
    return _bundle(rows)

@app.post("/library/copy-to-personal", response_model=schemas.LibraryBundle)
def copy_team_items_to_personal(item: schemas.LibraryImport, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    """Copies team library items into the caller's personal library."""
    # Reading is enough: the copy lands in the caller's own library.
    teams = readable_team_ids(db, current_user)
    sources = []
    for model, ids in ((models.Exercise, item.exercise_ids), (models.Basic, item.basic_ids), (models.Principle, item.principle_ids), (models.Tactic, item.tactic_ids)):
        if not ids:
            continue
        rows = db.query(model).filter(model.id.in_(ids), model.team_id.in_(teams)).all()
        if len(rows) != len(set(ids)):
            raise HTTPException(status_code=404, detail="Library item not found")
        sources += rows
    rows = team_library.copy_to_personal(db, current_user.id, sources)
    db.commit()
    return _bundle(rows)

def _bundle(rows: list) -> dict:
    kinds = {models.Exercise: "exercises", models.Basic: "basics", models.Principle: "principles", models.Tactic: "tactics"}
    out = {key: [] for key in kinds.values()}
    for row in rows:
        out[kinds[type(row)]].append(row)
    return out

# ==========================
#        EXERCISES
# ==========================
# --- GET ALL EXERCISES ---
@app.get("/exercises")
def get_exercises(team_id: Optional[str] = None, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    return _library_rows(db, current_user, models.Exercise, team_id)

# --- CREATE ---
@app.post("/exercises", response_model=schemas.Exercise)
def create_exercise(item: schemas.ExerciseCreate, team_id: Optional[str] = None, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    check_input(item)
    db_item = models.Exercise(**item.model_dump(), **_library_owner(db, current_user, team_id))
    touch(db_item, current_user)
    db.add(db_item)
    db.commit()
    db.refresh(db_item)
    return db_item

# --- UPDATE ---
@app.put("/exercises/{exercise_id}", response_model=schemas.Exercise)
def update_exercise(exercise_id: str, item: schemas.ExerciseCreate, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    db_ex = _editable_library_row(db, current_user, models.Exercise, exercise_id)
    check_input(item, db_ex)
    
    # Manually update fields to ensure safety
    db_ex.name = item.name
    db_ex.category = item.category
    db_ex.description = item.description
    db_ex.intensity = item.intensity
    db_ex.setup = item.setup
    db_ex.variations = item.variations
    db_ex.coaching_points = item.coaching_points
    db_ex.goalkeepers = item.goalkeepers
    db_ex.equipment = item.equipment
    db_ex.linked_basics = item.linked_basics
    db_ex.linked_principles = item.linked_principles
    db_ex.linked_tactics = item.linked_tactics
    db_ex.media_url = item.media_url
    db_ex.drawing = item.drawing
    touch(db_ex, current_user)

    db.commit()
    db.refresh(db_ex)
    return db_ex

# --- DELETE ---
@app.delete("/exercises/{exercise_id}")
def delete_exercise(exercise_id: str, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    db_ex = _editable_library_row(db, current_user, models.Exercise, exercise_id)
    
    db.delete(db_ex)
    db.commit()
    return {"message": "Deleted"}

# ==========================
#      BASICS LIBRARY
# ==========================
@app.get("/basics")
def get_basics(team_id: Optional[str] = None, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    return _library_rows(db, current_user, models.Basic, team_id)

@app.post("/basics")
def create_basic(item: schemas.BasicCreate, team_id: Optional[str] = None, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    check_input(item)
    db_item = models.Basic(
        name=item.name,
        description=item.description,
        diagram_url=item.diagram_url,
        **_library_owner(db, current_user, team_id),
    )
    touch(db_item, current_user)
    db.add(db_item)
    db.commit()
    db.refresh(db_item)
    return db_item

@app.put("/basics/{id}")
def update_basic(id: str, item: schemas.BasicCreate, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    db_item = _editable_library_row(db, current_user, models.Basic, id)
    check_input(item, db_item)
    
    db_item.name = item.name
    db_item.description = item.description
    db_item.diagram_url = item.diagram_url
    touch(db_item, current_user)
    
    db.commit()
    db.refresh(db_item)
    return db_item

@app.delete("/basics/{id}")
def delete_basic(id: str, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    db_item = _editable_library_row(db, current_user, models.Basic, id)
    db.delete(db_item)
    db.commit()
    return {"message": "Deleted"}


# ==========================
#    PRINCIPLES LIBRARY
# ==========================
@app.get("/principles")
def get_principles(team_id: Optional[str] = None, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    return _library_rows(db, current_user, models.Principle, team_id)

@app.post("/principles")
def create_principle(item: schemas.PrincipleCreate, team_id: Optional[str] = None, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    check_input(item)
    db_item = models.Principle(
        name=item.name, 
        game_phase=item.game_phase, 
        description=item.description,
        coaching_notes=item.coaching_notes,
        implementation_tips=item.implementation_tips,
        media_url=item.media_url,
        **_library_owner(db, current_user, team_id),
    )
    touch(db_item, current_user)
    db.add(db_item)
    db.commit()
    db.refresh(db_item)
    return db_item

@app.put("/principles/{id}")
def update_principle(id: str, item: schemas.PrincipleCreate, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    db_item = _editable_library_row(db, current_user, models.Principle, id)
    check_input(item, db_item)
    
    db_item.name = item.name
    db_item.game_phase = item.game_phase
    db_item.description = item.description
    db_item.coaching_notes = item.coaching_notes
    db_item.implementation_tips = item.implementation_tips
    db_item.media_url = item.media_url
    touch(db_item, current_user)
    
    db.commit()
    db.refresh(db_item) # This ensures we get the updated object back
    return db_item

@app.delete("/principles/{id}")
def delete_principle(id: str, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    db_item = _editable_library_row(db, current_user, models.Principle, id)
    db.delete(db_item)
    db.commit()
    return {"message": "Deleted"}


# ==========================
#     TACTICS LIBRARY
# ==========================
@app.get("/tactics")
def get_tactics(team_id: Optional[str] = None, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    return _library_rows(db, current_user, models.Tactic, team_id)

@app.post("/tactics")
def create_tactic(item: schemas.TacticCreate, team_id: Optional[str] = None, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    check_input(item)
    fields = dict(
        name=item.name,
        formation=item.formation,
        description=item.description,
        diagram_url=item.diagram_url,
        suggested_drills=item.suggested_drills,
        **_library_owner(db, current_user, team_id),
    )
    if item.id:
        fields["id"] = item.id
    db_item = models.Tactic(**fields)
    touch(db_item, current_user)
    db.add(db_item)
    db.commit()
    db.refresh(db_item)
    return db_item

@app.put("/tactics/{id}")
def update_tactic(id: str, item: schemas.TacticCreate, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    db_item = _editable_library_row(db, current_user, models.Tactic, id)
    check_input(item, db_item)

    db_item.name = item.name
    db_item.formation = item.formation
    db_item.description = item.description
    # The tactics UI doesn't send diagram_url, so a None here means "not
    # provided" — keep the stored diagram instead of wiping it.
    if item.diagram_url is not None:
        db_item.diagram_url = item.diagram_url
    db_item.suggested_drills = item.suggested_drills
    touch(db_item, current_user)
    
    db.commit()
    db.refresh(db_item)
    return db_item

@app.delete("/tactics/{id}")
def delete_tactic(id: str, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    db_item = _editable_library_row(db, current_user, models.Tactic, id)
    db.delete(db_item)
    db.commit()
    return {"message": "Deleted"}


# ==========================
#    TRAINING SESSIONS
# ==========================
@app.get("/training_sessions")
def get_sessions(team_id: Optional[str] = None, season_id: Optional[str] = None, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    query = db.query(models.TrainingSession)
    if team_id:
        require_readable_team(db, current_user, team_id)
        query = query.filter(models.TrainingSession.team_id == team_id)
    else:
        query = query.filter(models.TrainingSession.team_id.in_(owned_team_ids(db, current_user)))
    if season_id:
        query = query.filter(models.TrainingSession.season_id == season_id)
    return query.all()

@app.post("/training_sessions")
def create_session(item: schemas.TrainingSessionCreate, background: BackgroundTasks, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    selected_exercises = item.selected_exercises
    owner = current_user
    if item.team_id:
        team = require_team_access(db, current_user, item.team_id, "training")
        require_member_season(db, team, item.season_id, current_user)
        owner = team_owner(db, team.id)
        selected_exercises = team_library.team_exercise_ids(db, team, selected_exercises, current_user.id)
    item.selected_players = own_player_ids(db, owner.id, item.selected_players)
    date_obj = parse_iso_date(item.date)

    db_item = models.TrainingSession(
        date=date_obj,
        start_time=item.start_time,
        end_time=item.end_time,
        focus=item.focus,
        intensity=item.intensity,
        team_id=item.team_id,
        season_id=item.season_id,
        selected_players=item.selected_players,
        selected_exercises=selected_exercises
    )
    touch(db_item, current_user)
    db.add(db_item)
    db.commit()
    db.refresh(db_item)
    _gcal_push(background, owner, "training", db_item.id)
    return db_item

@app.put("/training_sessions/{id}")
def update_session(
    id: str,
    item: schemas.TrainingSessionCreate,
    background: BackgroundTasks,
    scope: schemas.SeriesScope = "this",
    db: Session = Depends(database.get_db),
    current_user: models.User = Depends(get_current_user),
):
    db_item = db.query(models.TrainingSession).filter(
        models.TrainingSession.id == id,
        models.TrainingSession.team_id.in_(writable_team_ids(db, current_user, "training")),
    ).first()
    if not db_item: raise HTTPException(status_code=404, detail="Session not found")
    owner = team_owner(db, db_item.team_id) or current_user
    item.selected_players = own_player_ids(db, owner.id, item.selected_players)

    date_obj = parse_iso_date(item.date)
    if db_item.team_id:
        team = db.get(models.Team, db_item.team_id)
        item.selected_exercises = team_library.team_exercise_ids(db, team, item.selected_exercises, current_user.id)

    if scope in ("future", "all") and db_item.series_id:
        # Propagate the editable fields to every unmodified future occurrence
        # (and to the series template so further "edit future" calls reuse the
        # new values). Date / weekday changes never apply here — the recurrence
        # pattern is what makes them future occurrences in the first place.
        series = db.query(models.TrainingSeries).filter(models.TrainingSeries.id == db_item.series_id).first()
        if series:
            series.start_time = item.start_time
            series.end_time = item.end_time
            series.focus = item.focus
            series.intensity = item.intensity
            series.selected_players = item.selected_players
            series.selected_exercises = item.selected_exercises

        rows = db.query(models.TrainingSession).filter(
            models.TrainingSession.series_id == db_item.series_id,
            models.TrainingSession.is_modified == False,
        )
        if scope == "future":
            rows = rows.filter(models.TrainingSession.date >= db_item.date)
        for row in rows.all():
            row.start_time = item.start_time
            row.end_time = item.end_time
            row.focus = item.focus
            row.intensity = item.intensity
            row.selected_players = item.selected_players
            row.selected_exercises = item.selected_exercises
            touch(row, current_user)
        touch(db_item, current_user)
        db.commit()
        db.refresh(db_item)
        _gcal_resync(background, owner)
        return db_item

    # Default "this only" — full edit on the single row, mark as detached
    # from series-wide propagation if it belongs to one.
    db_item.date = date_obj
    db_item.start_time = item.start_time
    db_item.end_time = item.end_time
    db_item.focus = item.focus
    db_item.intensity = item.intensity
    db_item.selected_players = item.selected_players
    db_item.selected_exercises = item.selected_exercises
    if db_item.series_id:
        db_item.is_modified = True
    touch(db_item, current_user)

    db.commit()
    db.refresh(db_item)
    _gcal_push(background, owner, "training", db_item.id)
    return db_item

@app.delete("/training_sessions/{id}")
def delete_session(
    id: str,
    background: BackgroundTasks,
    scope: schemas.SeriesScope = "this",
    db: Session = Depends(database.get_db),
    current_user: models.User = Depends(get_current_user),
):
    db_item = db.query(models.TrainingSession).filter(
        models.TrainingSession.id == id,
        models.TrainingSession.team_id.in_(writable_team_ids(db, current_user, "training")),
    ).first()
    if not db_item: raise HTTPException(status_code=404)
    owner = team_owner(db, db_item.team_id) or current_user

    if scope in ("future", "all") and db_item.series_id:
        rows = db.query(models.TrainingSession).filter(models.TrainingSession.series_id == db_item.series_id)
        if scope == "future":
            rows = rows.filter(models.TrainingSession.date >= db_item.date)
        series = db.query(models.TrainingSeries).filter(models.TrainingSeries.id == db_item.series_id).first()
        for row in rows.all():
            db.delete(row)
        # Sessions hold the FK to the series.
        db.flush()
        # Trim the series end so a subsequent rematerialise wouldn't recreate
        # the deleted dates. If we deleted from the very first occurrence,
        # drop the series entirely.
        if series:
            previous_day = db_item.date - timedelta(days=1)
            if scope == "all" or previous_day < series.series_start_date:
                db.delete(series)
            else:
                series.series_end_date = previous_day
        db.commit()
        _gcal_resync(background, owner)
        return {"message": "Future occurrences deleted"}

    db.delete(db_item)
    db.commit()
    _gcal_delete(background, owner, "training", id)
    return {"message": "Deleted"}


def _owned_session(db: Session, user: models.User, session_id: str, readable: bool = False) -> models.TrainingSession:
    team_ids = readable_team_ids(db, user) if readable else owned_team_ids(db, user)
    session = db.query(models.TrainingSession).filter(
        models.TrainingSession.id == session_id,
        models.TrainingSession.team_id.in_(team_ids),
    ).first()
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    return session

def _require_owned_players(db: Session, coach_id: str, player_ids: set) -> None:
    owned = db.query(func.count(models.Player.id)).filter(
        models.Player.id.in_(player_ids), models.Player.coach_id == coach_id,
    ).scalar()
    if owned != len(player_ids):
        raise HTTPException(status_code=404, detail="Player not found")

@app.get("/training_sessions/{id}/attendance", response_model=list[schemas.TrainingAttendance])
def get_attendance(id: str, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    _owned_session(db, current_user, id, readable=True)
    return db.query(models.TrainingAttendance).filter(models.TrainingAttendance.session_id == id).all()

@app.put("/training_sessions/{id}/attendance", response_model=list[schemas.TrainingAttendance])
def set_attendance(id: str, item: schemas.AttendanceUpdate, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    """Replaces the session's whole attendance list."""
    session = db.query(models.TrainingSession).filter(
        models.TrainingSession.id == id,
        models.TrainingSession.team_id.in_(writable_team_ids(db, current_user, "training")),
    ).first()
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    player_ids = {r.player_id for r in item.records}
    if len(player_ids) != len(item.records):
        raise HTTPException(status_code=400, detail="Each player can appear only once")
    if player_ids:
        _require_owned_players(db, db.get(models.Team, session.team_id).coach_id, player_ids)

    db.query(models.TrainingAttendance).filter(models.TrainingAttendance.session_id == id).delete()
    for r in item.records:
        db.add(models.TrainingAttendance(
            session_id=id, player_id=r.player_id, status=r.status,
            reason=r.reason if r.status == "absent" else None,
        ))
    touch(session, current_user)
    db.commit()
    return db.query(models.TrainingAttendance).filter(models.TrainingAttendance.session_id == id).all()

@app.get("/stats/attendance", response_model=list[schemas.TrainingAttendance])
def get_season_attendance(team_id: str, season_id: Optional[str] = None, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    require_readable_team(db, current_user, team_id)
    query = (
        db.query(models.TrainingAttendance)
        .join(models.TrainingSession, models.TrainingAttendance.session_id == models.TrainingSession.id)
        .filter(models.TrainingSession.team_id == team_id)
    )
    if season_id:
        query = query.filter(models.TrainingSession.season_id == season_id)
    return query.all()


# ==========================
#  TRAINING SERIES (recurring)
# ==========================

@app.post("/training_series")
def create_training_series(
    item: schemas.TrainingSeriesCreate,
    background: BackgroundTasks,
    db: Session = Depends(database.get_db),
    current_user: models.User = Depends(get_current_user),
):
    owner = current_user
    if item.team_id:
        team = require_team_access(db, current_user, item.team_id, "training")
        require_member_season(db, team, item.season_id, current_user)
        owner = team_owner(db, team.id)
        item.selected_exercises = team_library.team_exercise_ids(db, team, item.selected_exercises, current_user.id)
    item.selected_players = own_player_ids(db, owner.id, item.selected_players)
    weekdays = item.weekdays if item.weekdays else ([item.day_of_week] if item.day_of_week is not None else [])
    start_date, end_date, days, dates = expand_series(item.frequency, weekdays, item.series_start_date, item.series_end_date, item.occurrences)

    series = models.TrainingSeries(
        coach_id=owner.id,
        team_id=item.team_id,
        season_id=item.season_id,
        day_of_week=days[0],
        frequency=item.frequency,
        weekdays=",".join(str(d) for d in days),
        series_start_date=start_date,
        series_end_date=end_date,
        start_time=item.start_time,
        end_time=item.end_time,
        focus=item.focus,
        intensity=item.intensity,
        selected_players=item.selected_players,
        selected_exercises=item.selected_exercises,
    )
    db.add(series)
    db.flush()  # populate series.id without committing yet

    for occurrence in dates:
        db.add(models.TrainingSession(
            team_id=item.team_id,
            season_id=item.season_id,
            date=occurrence,
            start_time=item.start_time,
            end_time=item.end_time,
            focus=item.focus,
            intensity=item.intensity,
            selected_players=item.selected_players,
            selected_exercises=item.selected_exercises,
            series_id=series.id,
            is_modified=False,
            updated_by=current_user.id,
            updated_at=models.utcnow(),
        ))

    db.commit()
    db.refresh(series)
    _gcal_resync(background, owner)
    return {"series": series, "occurrences_created": len(dates)}


@app.delete("/training_series/{id}")
def delete_training_series(
    id: str,
    background: BackgroundTasks,
    db: Session = Depends(database.get_db),
    current_user: models.User = Depends(get_current_user),
):
    series = db.query(models.TrainingSeries).filter(
        models.TrainingSeries.id == id,
        or_(models.TrainingSeries.coach_id == current_user.id,
            models.TrainingSeries.team_id.in_(writable_team_ids(db, current_user, "training"))),
    ).first()
    if not series: raise HTTPException(status_code=404)
    owner = db.get(models.User, series.coach_id) or current_user
    db.query(models.TrainingSession).filter(models.TrainingSession.series_id == id).delete()
    db.delete(series)
    db.commit()
    _gcal_resync(background, owner)
    return {"message": "Series deleted"}

# ==========================
#         VISION
# ==========================
@app.get("/visions", response_model=list[schemas.Vision])
def get_visions(db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    return db.query(models.Vision).filter(models.Vision.coach_id == current_user.id).order_by(models.Vision.uploaded_at.desc()).all()

@app.post("/visions", response_model=schemas.Vision)
def create_vision(vision: schemas.VisionCreate, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    if not is_upload_name(vision.filename):
        raise HTTPException(status_code=400, detail="Invalid file")
    new_vision = models.Vision(**vision.dict(), coach_id=current_user.id)
    db.add(new_vision)
    db.commit()
    db.refresh(new_vision)
    return new_vision

@app.delete("/visions/{id}")
def delete_vision(id: str, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    vision = db.query(models.Vision).filter(models.Vision.id == id, models.Vision.coach_id == current_user.id).first()
    if not vision:
        raise HTTPException(status_code=404, detail="Vision not found")
    
    file_path = upload_path(vision.filename)
    # Another row may point at the same file; it stays until the last one goes.
    shared = db.query(models.Vision).filter(models.Vision.filename == vision.filename, models.Vision.id != vision.id).first()
    db.delete(vision)
    db.commit()
    if file_path and not shared:
        try:
            if os.path.exists(file_path):
                os.remove(file_path)
        except OSError as e:
            logger.warning("Could not delete upload %s: %s", vision.filename, e)
    security_log.info("vision %s deleted by user %s", id, current_user.id)
    return {"message": "Vision deleted"}

# ==========================
#    PLAYBOOK IMPORT/EXPORT
# ==========================
@app.get("/playbook/export", response_model=schemas.PlaybookExport)
def export_playbook(db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    basics = db.query(models.Basic).filter(models.Basic.coach_id == current_user.id, models.Basic.team_id.is_(None)).all()
    principles = db.query(models.Principle).filter(models.Principle.coach_id == current_user.id, models.Principle.team_id.is_(None)).all()
    tactics = db.query(models.Tactic).filter(models.Tactic.coach_id == current_user.id, models.Tactic.team_id.is_(None)).all()
    exercises = db.query(models.Exercise).filter(models.Exercise.coach_id == current_user.id, models.Exercise.team_id.is_(None)).all()
    
    return {
        "basics": basics,
        "principles": principles,
        "tactics": tactics,
        "exercises": exercises
    }

@app.post("/playbook/import")
def import_playbook(data: schemas.PlaybookImport, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    for row in (*data.basics, *data.principles, *data.tactics, *data.exercises):
        check_input(row)
    count = 0
    # Basics
    for b in data.basics:
        exists = db.query(models.Basic).filter(models.Basic.coach_id == current_user.id, models.Basic.team_id.is_(None), models.Basic.name ==  b.name).first()
        if not exists:
            db.add(models.Basic(**b.model_dump(), coach_id=current_user.id))
            count += 1
    # Principles
    for p in data.principles:
        exists = db.query(models.Principle).filter(models.Principle.coach_id == current_user.id, models.Principle.team_id.is_(None), models.Principle.name ==  p.name).first()
        if not exists:
            db.add(models.Principle(**p.model_dump(), coach_id=current_user.id))
            count += 1
    # Tactics
    for t in data.tactics:
        exists = db.query(models.Tactic).filter(models.Tactic.coach_id == current_user.id, models.Tactic.team_id.is_(None), models.Tactic.name ==  t.name).first()
        if not exists:
            # The exported id belongs to the source account's row; reusing it collides.
            db.add(models.Tactic(**t.model_dump(exclude={"id"}), coach_id=current_user.id))
            count += 1
    # Exercises
    for e in data.exercises:
        exists = db.query(models.Exercise).filter(models.Exercise.coach_id == current_user.id, models.Exercise.team_id.is_(None), models.Exercise.name ==  e.name).first()
        if not exists:
            db.add(models.Exercise(**e.model_dump(), coach_id=current_user.id))
            count += 1
    db.commit()
    return {"message": f"Successfully imported {count} items. Duplicately named items were skipped."}

# ==========================
#         PLAYERS
# ==========================
PLAYER_FIELDS = tuple(f for f in schemas.PlayerCreate.model_fields if f not in ("team_id", "season_id"))
CONTACT_FIELDS = ("player_phone", "mother_name", "mother_phone", "father_name", "father_phone")

@app.get("/players")
def get_players(team_id: Optional[str] = None, season_id: Optional[str] = None, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    if team_id:
        team = require_readable_team(db, current_user, team_id)
        # Join with TeamPlayer to get the team-specific performance
        query = db.query(models.Player, models.TeamPlayer.performance.label("team_perf")) \
                  .join(models.TeamPlayer, models.Player.id == models.TeamPlayer.player_id) \
                  .options(joinedload(models.Player.teams)) \
                  .filter(models.Player.coach_id == team.coach_id) \
                  .filter(models.TeamPlayer.team_id == team_id)
        
        if season_id:
            query = query.filter(models.TeamPlayer.season_id == season_id)
            
        results = query.all()
        
        # Copied rather than mutated: the tracked instance must not carry the team rating.
        # A member only learns about this team, not the owner's other teams.
        own = team.coach_id == current_user.id
        # Phone numbers and parents are for whoever manages the squad, not every co-coach who can look.
        hidden = () if team_id in writable_team_ids(db, current_user, "kader") else CONTACT_FIELDS
        return [
            {**{f: ("" if f in hidden else getattr(p, f)) for f in PLAYER_FIELDS}, "performance": team_perf,
             "updated_by": p.updated_by, "updated_at": p.updated_at,
             "teams": p.teams if own else [t for t in p.teams if t.id == team_id]}
            for p, team_perf in results
        ]
    
    return db.query(models.Player).options(joinedload(models.Player.teams)).filter(models.Player.coach_id == current_user.id).all()

@app.put("/players/{id}/performance")
def update_performance(id: str, item: schemas.PerformanceUpdate, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    require_team_access(db, current_user, item.team_id, "kader")

    assignment = db.query(models.TeamPlayer).filter(
        models.TeamPlayer.player_id == id,
        models.TeamPlayer.team_id == item.team_id
    ).first()
    
    if not assignment:
        raise HTTPException(status_code=404, detail="Assignment not found")
        
    assignment.performance = item.performance
    touch(db.get(models.Player, id), current_user)
    db.commit()
    return {"message": "Performance updated"}

@app.post("/players")
def create_player(item: schemas.PlayerCreate, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    check_input(item)
    # Strip empty client-supplied id so SQLAlchemy falls back to the default
    # generator if the frontend didn't pre-mint one.
    data = item.dict(exclude={"team_id", "season_id"})
    if not data.get("id"):
        data.pop("id", None)
    # A co-coach with squad rights adds the player to the head coach's pool and the shared team.
    shared = db.get(models.Team, item.team_id) if item.team_id else None
    if shared is not None and (shared.coach_id == current_user.id or shared.id not in writable_team_ids(db, current_user, "kader")):
        shared = None
    if shared is not None:
        require_member_season(db, shared, item.season_id, current_user)
    db_item = models.Player(**data, coach_id=shared.coach_id if shared else current_user.id)
    touch(db_item, current_user)

    if shared is not None:
        db.add(db_item)
        db.commit()
        db.refresh(db_item)
        db.add(models.TeamPlayer(team_id=shared.id, player_id=db_item.id, season_id=item.season_id or shared.season_id))
        db.commit()
        return db_item

    if item.team_id:
        team = require_owned_team(db, current_user, item.team_id)
        require_owned_season(db, current_user.id, item.season_id)
        if team:
            db.add(db_item)
            db.commit()
            db.refresh(db_item)
            
            assignment = models.TeamPlayer(
                team_id=team.id,
                player_id=db_item.id,
                season_id=item.season_id if item.season_id else "default-season"
            )
            db.add(assignment)
            db.commit()
            return db_item
            
    db.add(db_item)
    db.commit()
    db.refresh(db_item)
    return db_item

def _editable_player(db: Session, user: models.User, player_id: str) -> models.Player:
    """The caller's own player, or one in a shared team where the caller may edit the squad."""
    player = db.get(models.Player, player_id)
    if player is not None and player.coach_id != user.id:
        shared = (
            db.query(models.TeamPlayer)
            .join(models.Team, models.Team.id == models.TeamPlayer.team_id)
            .filter(
                models.TeamPlayer.player_id == player_id,
                models.TeamPlayer.team_id.in_(writable_team_ids(db, user, "kader")),
                models.Team.coach_id == player.coach_id,
            )
            .first()
        )
        if shared is None:
            player = None
    if player is None:
        raise HTTPException(status_code=404, detail="Player not found")
    return player

@app.put("/players/{id}")
def update_player(id: str, item: schemas.PlayerCreate, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    db_item = _editable_player(db, current_user, id)
    check_input(item, db_item)

    # Explicit per-field assignment, matching the pattern used by the other
    # update endpoints. We deliberately do NOT touch `id`, `team_id`, or
    # `season_id` here — those are managed via the URL path and the
    # dedicated team-assignment endpoints. Any new fields added to the
    # schema must be wired in here as well; the previous setattr-loop
    # version silently picked them up, including the optional `id` that
    # exists for client-minted UUIDs on create, which nulled the primary
    # key on every update.
    db_item.first_name = item.first_name
    db_item.last_name = item.last_name
    db_item.date_of_birth = item.date_of_birth
    db_item.position = item.position
    db_item.jersey_number = item.jersey_number
    db_item.status = item.status
    db_item.player_phone = item.player_phone
    image_changed = db_item.image_url != item.image_url
    db_item.image_url = item.image_url
    if image_changed or "image_position_x" in item.model_fields_set:
        db_item.image_position_x = item.image_position_x
    if image_changed or "image_position_y" in item.model_fields_set:
        db_item.image_position_y = item.image_position_y
    db_item.height = item.height
    db_item.weight = item.weight
    db_item.clothing_size = item.clothing_size
    db_item.strong_foot = item.strong_foot
    db_item.mother_name = item.mother_name
    db_item.mother_phone = item.mother_phone
    db_item.father_name = item.father_name
    db_item.father_phone = item.father_phone
    db_item.attendance = item.attendance
    db_item.is_trial = item.is_trial
    db_item.home_club = item.home_club
    db_item.trial_rating = item.trial_rating
    db_item.trial_notes = item.trial_notes
    touch(db_item, current_user)

    db.commit()
    db.refresh(db_item)
    return db_item

@app.delete("/players/{id}")
def delete_player(id: str, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    security_log.info("delete player %s requested by user %s", id, current_user.id)
    db_item = db.query(models.Player).filter(models.Player.id == id, models.Player.coach_id == current_user.id).first()
    if not db_item: raise HTTPException(status_code=404)
    # Match events hold an FK to the player — remove them first or the
    # delete aborts for any player with recorded goals/assists.
    db.query(models.MatchEvent).filter(models.MatchEvent.player_id == id).delete()
    db.query(models.MatchRating).filter(models.MatchRating.player_id == id).delete()
    db.delete(db_item)
    db.commit()
    return {"message": "Deleted"}

@app.post("/players/{player_id}/teams/{team_id}")
def assign_player_to_team(player_id: str, team_id: str, season_id: Optional[str] = None, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    db_player = db.query(models.Player).filter(models.Player.id == player_id, models.Player.coach_id == current_user.id).first()
    if not db_player: raise HTTPException(status_code=404, detail="Player not found")
    
    db_team = db.query(models.Team).filter(models.Team.id == team_id, models.Team.coach_id == current_user.id).first()
    if not db_team: raise HTTPException(status_code=404, detail="Team not found")
    
    target_season = season_id or DEFAULT_SEASON_ID
    
    # Check if assignment already exists for this season
    assignment = db.query(models.TeamPlayer).filter(
        models.TeamPlayer.player_id == player_id,
        models.TeamPlayer.team_id == team_id,
        models.TeamPlayer.season_id == target_season
    ).first()
    
    if not assignment:
        db_player.team_assignments.append(models.TeamPlayer(team_id=team_id, season_id=target_season))
        try:
            db.commit()
        except IntegrityError:
            # A concurrent identical request (double click) inserted the row first.
            db.rollback()

    return {"message": "Assigned"}

@app.delete("/players/{player_id}/teams/{team_id}")
def remove_player_from_team(player_id: str, team_id: str, season_id: Optional[str] = None, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    team = db.get(models.Team, team_id)
    if team is not None and team.coach_id != current_user.id:
        # A co-coach with squad rights takes the head coach's player out of the shared team.
        require_team_access(db, current_user, team_id, "kader")
        require_member_season(db, team, season_id, current_user)
        if not db.query(models.Player).filter(models.Player.id == player_id, models.Player.coach_id == team.coach_id).first():
            raise HTTPException(status_code=404, detail="Player not found")
    else:
        db_player = db.query(models.Player).filter(models.Player.id == player_id, models.Player.coach_id == current_user.id).first()
        if not db_player: raise HTTPException(status_code=404, detail="Player not found")

        db_team = db.query(models.Team).filter(models.Team.id == team_id, models.Team.coach_id == current_user.id).first()
        if not db_team: raise HTTPException(status_code=404, detail="Team not found")
    
    target_season = season_id or DEFAULT_SEASON_ID
    
    # We delete the specific row from team_players (the association table)
    db.query(models.TeamPlayer).filter(
        models.TeamPlayer.player_id == player_id,
        models.TeamPlayer.team_id == team_id,
        models.TeamPlayer.season_id == target_season
    ).delete()
    
    db.commit()
        
    return {"message": "Removed"}


# ==========================
#      MATCH MANAGEMENT
# ==========================
@app.post("/matches", response_model=schemas.Match)
def create_match(item: schemas.MatchCreate, background: BackgroundTasks, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    check_input(item)
    owner = current_user
    if item.team_id:
        team = require_team_access(db, current_user, item.team_id, "matches")
        require_member_season(db, team, item.season_id, current_user)
        owner = team_owner(db, team.id)
    date_obj = parse_iso_date(item.date)

    db_item = models.Match(
        opponent=item.opponent,
        date=date_obj,
        time=item.time,
        location=item.location,
        formation=item.formation,
        lineup=clean_lineup(db, owner.id if owner else None, item.lineup),
        bench=item.bench,
        duration=item.duration or DEFAULT_MATCH_MINUTES,
        team_id=item.team_id,
        season_id=item.season_id
    )
    touch(db_item, current_user)
    db.add(db_item)
    db.commit()
    db.refresh(db_item)
    _gcal_push(background, owner, "match", db_item.id)
    return db_item

@app.get("/matches")
def get_all_matches(team_id: Optional[str] = None, season_id: Optional[str] = None, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    query = db.query(models.Match)
    if team_id:
        require_readable_team(db, current_user, team_id)
        query = query.filter(models.Match.team_id == team_id)
    else:
        query = query.filter(models.Match.team_id.in_(owned_team_ids(db, current_user)))
    if season_id:
        query = query.filter(models.Match.season_id == season_id)
    return query.order_by(models.Match.date.desc()).all()

@app.get("/matches/latest")
def get_latest_match(team_id: Optional[str] = None, season_id: Optional[str] = None, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    today = date.today()

    if team_id:
        require_readable_team(db, current_user, team_id)
        team_filter = [team_id]
    else:
        team_filter = owned_team_ids(db, current_user)

    query = db.query(models.Match).filter(models.Match.date >= today, models.Match.team_id.in_(team_filter))
    if season_id:
        query = query.filter(models.Match.season_id == season_id)

    match = query.order_by(models.Match.date.asc()).first()

    if not match:
        fallback_query = db.query(models.Match).filter(models.Match.team_id.in_(team_filter))
        match = fallback_query.order_by(models.Match.date.desc()).first()

    return match

@app.delete("/matches/{match_id}")
def delete_match(match_id: str, background: BackgroundTasks, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    db_match = db.query(models.Match).filter(models.Match.id == match_id, models.Match.team_id.in_(writable_team_ids(db, current_user, "matches"))).first()
    if not db_match:
        raise HTTPException(status_code=404, detail="Match not found")
    owner = team_owner(db, db_match.team_id) or current_user
    # ORM-level delete so the Match.events cascade also removes recorded
    # goals/assists — a bulk query delete would trip over the FK instead.
    db.delete(db_match)
    db.commit()
    _gcal_delete(background, owner, "match", match_id)
    return {"message": "Deleted"}

@app.put("/matches/{match_id}")
def update_match(match_id: str, item: schemas.MatchCreate, background: BackgroundTasks, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    db_match = db.query(models.Match).filter(models.Match.id == match_id, models.Match.team_id.in_(writable_team_ids(db, current_user, "matches"))).first()
    if not db_match:
        raise HTTPException(status_code=404, detail="Match not found")
    check_input(item, db_match)
    _require_unlocked(db_match)

    date_obj = parse_iso_date(item.date)

    db_match.opponent = item.opponent
    db_match.date = date_obj
    db_match.time = item.time
    db_match.location = item.location
    db_match.formation = item.formation
    owner = team_owner(db, db_match.team_id) or current_user
    db_match.lineup = clean_lineup(db, owner.id, item.lineup, keep_ids=_lineup_ids(db_match.lineup))
    db_match.bench = item.bench
    if item.duration is not None:
        db_match.duration = item.duration
    touch(db_match, current_user)

    db.commit()
    db.refresh(db_match)
    _gcal_push(background, team_owner(db, db_match.team_id) or current_user, "match", db_match.id)
    return db_match

# --- Match stats, events and ratings ---
@app.put("/matches/{id}/stats")
def update_match_stats(id: str, stats: schemas.MatchStatsUpdate, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    db_item = db.query(models.Match).filter(models.Match.id == id, models.Match.team_id.in_(writable_team_ids(db, current_user, "matches"))).first()
    if not db_item: raise HTTPException(status_code=404)
    _require_unlocked(db_item)
    db_item.goals_for = stats.goals_for
    db_item.goals_against = stats.goals_against
    db_item.notes = stats.notes
    touch(db_item, current_user)
    db.commit()
    return db_item

@app.get("/matches/{match_id}/events", response_model=list[schemas.MatchEvent])
def get_match_events(match_id: str, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    db_match = db.query(models.Match).filter(models.Match.id == match_id, models.Match.team_id.in_(readable_team_ids(db, current_user))).first()
    if not db_match: raise HTTPException(status_code=404, detail="Match not found")
    return db.query(models.MatchEvent).filter(models.MatchEvent.match_id == match_id).all()

@app.post("/matches/{match_id}/events", response_model=schemas.MatchEvent)
def create_match_event(match_id: str, event: schemas.MatchEventCreate, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    db_match = db.query(models.Match).filter(models.Match.id == match_id, models.Match.team_id.in_(writable_team_ids(db, current_user, "matches"))).first()
    if not db_match: raise HTTPException(status_code=404, detail="Match not found")
    _require_unlocked(db_match)

    db_player = db.query(models.Player).filter(models.Player.id == event.player_id, models.Player.coach_id == db.get(models.Team, db_match.team_id).coach_id).first()
    if not db_player: raise HTTPException(status_code=404, detail="Player not found")

    db_event = models.MatchEvent(
        **event.model_dump(),
        match_id=match_id
    )
    touch(db_match, current_user)
    db.add(db_event)
    db.commit()
    db.refresh(db_event)
    return db_event

@app.delete("/match_events/{id}")
def delete_match_event(id: str, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    db_event = (
        db.query(models.MatchEvent)
        .join(models.Match, models.MatchEvent.match_id == models.Match.id)
        .filter(models.MatchEvent.id == id, models.Match.team_id.in_(writable_team_ids(db, current_user, "matches")))
        .first()
    )
    if not db_event: raise HTTPException(status_code=404)
    match = db.get(models.Match, db_event.match_id)
    _require_unlocked(match)
    touch(match, current_user)
    db.delete(db_event)
    db.commit()
    return {"message": "Deleted"}

@app.get("/matches/{match_id}/ratings", response_model=list[schemas.MatchRating])
def get_match_ratings(match_id: str, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    db_match = db.query(models.Match).filter(models.Match.id == match_id, models.Match.team_id.in_(readable_team_ids(db, current_user))).first()
    if not db_match: raise HTTPException(status_code=404, detail="Match not found")
    return db.query(models.MatchRating).filter(models.MatchRating.match_id == match_id).all()

@app.put("/matches/{match_id}/ratings/{player_id}", response_model=schemas.MatchRating)
def set_match_rating(match_id: str, player_id: str, item: schemas.MatchRatingUpdate, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    db_match = db.query(models.Match).filter(models.Match.id == match_id, models.Match.team_id.in_(writable_team_ids(db, current_user, "matches"))).first()
    if not db_match: raise HTTPException(status_code=404, detail="Match not found")
    _require_unlocked(db_match)
    db_player = db.query(models.Player).filter(models.Player.id == player_id, models.Player.coach_id == db.get(models.Team, db_match.team_id).coach_id).first()
    if not db_player: raise HTTPException(status_code=404, detail="Player not found")

    db_item = db.query(models.MatchRating).filter(models.MatchRating.match_id == match_id, models.MatchRating.player_id == player_id).first()
    if db_item:
        db_item.rating = item.rating
    else:
        db_item = models.MatchRating(match_id=match_id, player_id=player_id, rating=item.rating)
        db.add(db_item)
    touch(db_match, current_user)
    db.commit()
    db.refresh(db_item)
    return db_item

@app.delete("/matches/{match_id}/ratings/{player_id}")
def delete_match_rating(match_id: str, player_id: str, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    db_item = (
        db.query(models.MatchRating)
        .join(models.Match, models.MatchRating.match_id == models.Match.id)
        .filter(
            models.MatchRating.match_id == match_id,
            models.MatchRating.player_id == player_id,
            models.Match.team_id.in_(writable_team_ids(db, current_user, "matches")),
        )
        .first()
    )
    if not db_item: raise HTTPException(status_code=404)
    match = db.get(models.Match, match_id)
    _require_unlocked(match)
    touch(match, current_user)
    db.delete(db_item)
    db.commit()
    return {"message": "Deleted"}

def _require_unlocked(match: models.Match):
    # 409, not 404: the match is the coach's own, it is just confirmed.
    if match.locked:
        raise HTTPException(status_code=409, detail="Match is confirmed; unlock it to edit")

@app.put("/matches/{match_id}/lock", response_model=schemas.Match)
def set_match_lock(match_id: str, item: schemas.MatchLockUpdate, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    match = _owned_match(db, current_user, match_id, area="matches")
    match.locked = item.locked
    touch(match, current_user)
    db.commit()
    db.refresh(match)
    return match

def _owned_match(db: Session, user: models.User, match_id: str, readable: bool = False, area: Optional[str] = None) -> models.Match:
    team_ids = readable_team_ids(db, user) if readable else writable_team_ids(db, user, area) if area else owned_team_ids(db, user)
    match = db.query(models.Match).filter(models.Match.id == match_id, models.Match.team_id.in_(team_ids)).first()
    if not match:
        raise HTTPException(status_code=404, detail="Match not found")
    return match

@app.get("/matches/{match_id}/substitutions", response_model=list[schemas.MatchSubstitution])
def get_substitutions(match_id: str, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    _owned_match(db, current_user, match_id, readable=True)
    return (
        db.query(models.MatchSubstitution)
        .filter(models.MatchSubstitution.match_id == match_id)
        .order_by(models.MatchSubstitution.minute)
        .all()
    )

@app.post("/matches/{match_id}/substitutions", response_model=schemas.MatchSubstitution)
def add_substitution(match_id: str, item: schemas.MatchSubstitutionCreate, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    match = _owned_match(db, current_user, match_id, area="matches")
    _require_unlocked(match)
    if item.player_in_id == item.player_out_id:
        raise HTTPException(status_code=400, detail="A player cannot replace themselves")
    if item.minute > (match.duration or DEFAULT_MATCH_MINUTES):
        raise HTTPException(status_code=400, detail="Minute is after the end of the match")
    _require_owned_players(db, db.get(models.Team, match.team_id).coach_id, {item.player_in_id} | ({item.player_out_id} if item.player_out_id else set()))
    db_item = models.MatchSubstitution(match_id=match_id, **item.model_dump())
    touch(match, current_user)
    db.add(db_item)
    db.commit()
    db.refresh(db_item)
    return db_item

@app.delete("/match_substitutions/{id}")
def delete_substitution(id: str, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    db_item = (
        db.query(models.MatchSubstitution)
        .join(models.Match, models.MatchSubstitution.match_id == models.Match.id)
        .filter(models.MatchSubstitution.id == id, models.Match.team_id.in_(writable_team_ids(db, current_user, "matches")))
        .first()
    )
    if not db_item: raise HTTPException(status_code=404)
    match = db.get(models.Match, db_item.match_id)
    _require_unlocked(match)
    touch(match, current_user)
    db.delete(db_item)
    db.commit()
    return {"message": "Deleted"}

@app.get("/stats/substitutions", response_model=list[schemas.MatchSubstitution])
def get_season_substitutions(team_id: str, season_id: Optional[str] = None, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    require_readable_team(db, current_user, team_id)
    query = (
        db.query(models.MatchSubstitution)
        .join(models.Match, models.MatchSubstitution.match_id == models.Match.id)
        .filter(models.Match.team_id == team_id)
    )
    if season_id:
        query = query.filter(models.Match.season_id == season_id)
    return query.order_by(models.MatchSubstitution.minute).all()

@app.get("/stats/ratings", response_model=list[schemas.MatchRating])
def get_season_ratings(team_id: str, season_id: Optional[str] = None, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    require_readable_team(db, current_user, team_id)
    query = db.query(models.MatchRating).join(models.Match, models.MatchRating.match_id == models.Match.id).filter(models.Match.team_id == team_id)
    if season_id:
        query = query.filter(models.Match.season_id == season_id)
    return query.all()

@app.get("/stats/top-performers")
def get_top_performers(team_id: str, season_id: Optional[str] = None, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    require_readable_team(db, current_user, team_id)
    query = db.query(models.MatchEvent).join(models.Match).filter(models.Match.team_id == team_id)
    if season_id:
        query = query.filter(models.Match.season_id == season_id)
    
    events = query.all()
    
    stats = {}
    for e in events:
        p_id = e.player_id
        if p_id not in stats:
            stats[p_id] = {"goals": 0, "assists": 0}
        if e.event_type == EVENT_GOAL:
            stats[p_id]["goals"] += 1
        elif e.event_type == EVENT_ASSIST:
            stats[p_id]["assists"] += 1
            
    players = db.query(models.Player).filter(models.Player.id.in_(stats.keys())).all() if stats else []
    result = [
        {
            "player_id": player.id,
            "first_name": player.first_name,
            "last_name": player.last_name,
            "image_url": player.image_url,
            "image_position_x": player.image_position_x,
            "image_position_y": player.image_position_y,
            "goals": stats[player.id]["goals"],
            "assists": stats[player.id]["assists"],
        }
        for player in players
    ]
            
    return sorted(result, key=lambda x: (x["goals"], x["assists"]), reverse=True)

@app.get("/match/suggested-formation")
def get_suggested_formation(team_id: Optional[str] = None, db: Session = Depends(database.get_db), current_user: models.User = Depends(get_current_user)):
    seven_days_ago = datetime.now().date() - timedelta(days=7)

    query = db.query(models.TrainingSession).filter(models.TrainingSession.date >= seven_days_ago)
    if team_id:
        require_readable_team(db, current_user, team_id)
        query = query.filter(models.TrainingSession.team_id == team_id)
    else:
        query = query.filter(models.TrainingSession.team_id.in_(owned_team_ids(db, current_user)))
        
    sessions = query.order_by(models.TrainingSession.date.desc()).all()
    owner_id = db.get(models.Team, team_id).coach_id if team_id else current_user.id

    for session in sessions:
        if not session.selected_exercises:
            continue
            
        exercise_ids = [x.strip() for x in session.selected_exercises.split(',') if x.strip()]

        # Scoped to the team owner — otherwise this could match another
        # coach's identically-named tactic or exercise.
        exercises = db.query(models.Exercise).filter(
            models.Exercise.id.in_(exercise_ids),
            models.Exercise.coach_id == owner_id,
        ).all()

        for exercise in exercises:
            if exercise.linked_tactics:
                tactic_names = [t.strip() for t in exercise.linked_tactics.split(',') if t.strip()]

                tactic = db.query(models.Tactic).filter(
                    models.Tactic.name.in_(tactic_names),
                    models.Tactic.coach_id == exercise.coach_id,
                    models.Tactic.team_id == exercise.team_id,
                ).first()
                
                if tactic and tactic.formation:
                    # `source` is the legacy English sentence, kept for older frontends.
                    return {
                        "formation": tactic.formation,
                        "kind": "training",
                        "session_date": session.date.isoformat(),
                        "exercise_name": exercise.name,
                        "source": f"Based on {session.date} training ({exercise.name})",
                    }

    return {"formation": DEFAULT_FORMATION, "kind": "default", "session_date": None, "exercise_name": None, "source": "Default"}
