// src/lib/data-mappers.ts
import { Player, TrainingSession, Basic, Principle, Tactic, Exercise, Match, MatchDetails, MatchRating, SelectorItem, CalendarEvent, Feedback, AdminFeedbackItem, AdminUser, AdminStats, GoogleStatus, GoogleSyncResult, Season, Team, TeamArea, LastEdit, TeamMembers, ReceivedInvite, CalendarItem, Vision, TopPerformer, SuggestedFormation, MatchSubstitution, TrainingAttendance } from '../types/models';
import { DEFAULT_INTENSITY, TEAM_AREAS } from './domain';
import { joinCsv, splitCsv } from './csv';
import { DEFAULT_FORMATION } from './formations';
import { DEFAULT_MATCH_MINUTES } from './minutes';
import { isUploadedMediaUrl } from './media';

/**
 * Maps a raw player object from the snake_case API response
 * to the camelCase Player model used in the frontend.
 * @param p - The raw player object from the API (any type).
 * @returns A clean, camelCase Player object.
 */
const mapAreas = (value: any): TeamArea[] => Array.isArray(value) ? TEAM_AREAS.filter(a => value.includes(a)) : [];

const mapLastEdit = (r: any): LastEdit => ({
  updatedBy: r.updated_by || undefined,
  updatedAt: r.updated_at || undefined,
});

export const mapPlayerFromApi = (p: any): Player => ({
  id: p.id,
  ...mapLastEdit(p),
  firstName: p.first_name || '',
  lastName: p.last_name || '',
  dateOfBirth: p.date_of_birth || '',
  position: p.position || 'Unknown',
  jerseyNumber: p.jersey_number || 0,
  status: p.status || 'Unknown',
  playerPhone: p.player_phone || '',
  height: p.height || 0,
  weight: p.weight || 0,
  clothingSize: p.clothing_size || '',
  strongFoot: p.strong_foot || '',
  motherName: p.mother_name || '',
  motherPhone: p.mother_phone || '',
  fatherName: p.father_name || '',
  fatherPhone: p.father_phone || '',
  imageUrl: p.image_url || '',
  imagePositionX: p.image_position_x ?? undefined,
  imagePositionY: p.image_position_y ?? undefined,
  attendance: p.attendance || 0,
  performance: p.performance || 0,
  isTrial: !!p.is_trial,
  homeClub: p.home_club || '',
  trialRating: p.trial_rating || 0,
  trialNotes: p.trial_notes || '',
  teams: p.teams || [],
});

/**
 * Maps a raw training session object from the snake_case API response
 * to the camelCase TrainingSession model used in the frontend.
 * @param s - The raw session object from the API (any type).
 * @returns A clean, camelCase TrainingSession object.
 */
export const mapSessionFromApi = (s: any): TrainingSession => ({
  id: s.id,
  ...mapLastEdit(s),
  date: s.date || '',
  startTime: s.start_time || '',
  endTime: s.end_time || '',
  focus: s.focus || '',
  intensity: s.intensity || DEFAULT_INTENSITY,
  selectedPlayers: s.selected_players || '',
  selectedExercises: s.selected_exercises || '',
  seriesId: s.series_id || null,
  isModified: !!s.is_modified,
});

/**
 * Maps a raw basic library item from the snake_case API response.
 * @param b - The raw basic object from the API.
 * @returns A clean Basic object.
 */
export const mapBasicFromApi = (b: any): Basic => ({
  id: b.id,
  ...mapLastEdit(b),
  teamId: b.team_id ?? null,
  copiedFromId: b.copied_from_id ?? null,
  name: b.name || '',
  description: b.description || '',
  diagramUrl: b.diagram_url || '',
  isCustom: b.is_custom !== undefined ? b.is_custom : true,
});

/**
 * Maps a raw principle library item from the snake_case API response.
 * @param p - The raw principle object from the API.
 * @returns A clean Principle object.
 */
export const mapPrincipleFromApi = (p: any): Principle => ({
  id: p.id,
  ...mapLastEdit(p),
  teamId: p.team_id ?? null,
  copiedFromId: p.copied_from_id ?? null,
  name: p.name || '',
  gamePhase: p.game_phase || '',
  description: p.description || '',
  coachingNotes: p.coaching_notes || '',
  implementationTips: p.implementation_tips || '',
  mediaUrl: p.media_url || '',
  isCustom: p.is_custom !== undefined ? p.is_custom : true,
});

/**
 * Maps a raw tactic library item from the snake_case API response.
 * @param t - The raw tactic object from the API.
 * @returns A clean Tactic object.
 */
export const mapTacticFromApi = (t: any): Tactic => ({
  id: t.id,
  ...mapLastEdit(t),
  teamId: t.team_id ?? null,
  copiedFromId: t.copied_from_id ?? null,
  name: t.name || '',
  formation: t.formation || '',
  description: t.description || '',
  suggestedDrills: t.suggested_drills || '',
  isCustom: t.is_custom !== undefined ? t.is_custom : true,
});

/**
 * Maps a raw exercise library item from the snake_case API response.
 * @param e - The raw exercise object from the API.
 * @returns A clean Exercise object.
 */
export const mapExerciseFromApi = (e: any): Exercise => ({
  id: e.id,
  ...mapLastEdit(e),
  teamId: e.team_id ?? null,
  copiedFromId: e.copied_from_id ?? null,
  name: e.name || '',
  category: e.category || '',
  intensity: e.intensity || DEFAULT_INTENSITY,
  description: e.description || '',
  setup: e.setup || '',
  variations: e.variations || '',
  coachingPoints: e.coaching_points || '',
  goalkeepers: e.goalkeepers || 0,
  equipment: splitCsv(e.equipment),
  linkedBasics: splitCsv(e.linked_basics),
  linkedPrinciples: splitCsv(e.linked_principles),
  linkedTactics: splitCsv(e.linked_tactics),
  mediaUrl: e.media_url || '',
  drawing: e.drawing || '',
  isCustom: e.is_custom !== undefined ? e.is_custom : true,
});

/**
 * Maps a raw match object from the snake_case API response.
 * @param m - The raw match object from the API.
 * @returns A clean Match object.
 */
export const mapMatchFromApi = (m: any): Match => ({
  id: m.id,
  opponent: m.opponent || '',
  date: m.date || '',
  time: m.time || '',
  location: m.location || '',
  formation: m.formation || DEFAULT_FORMATION,
});

/**
 * Maps a raw match details object from the snake_case API response.
 * @param m - The raw match details object from the API.
 * @returns A clean MatchDetails object.
 */
export const mapMatchDetailsFromApi = (m: any): MatchDetails => ({
  id: m.id,
  ...mapLastEdit(m),
  opponent: m.opponent || '',
  date: m.date || '',
  time: m.time || '',
  location: m.location || '',
  formation: m.formation || DEFAULT_FORMATION,
  lineup: m.lineup,
  // Keep unrecorded scores as undefined — coercing to 0 made every
  // unrecorded past match look like a played 0–0 draw in the statistics.
  goalsFor: m.goals_for ?? undefined,
  goalsAgainst: m.goals_against ?? undefined,
  notes: m.notes || '',
  bench: splitCsv(m.bench),
  duration: m.duration || DEFAULT_MATCH_MINUTES,
  locked: !!m.locked,
});

/**
 * Maps a raw match event from the snake_case API response.
 */
export const mapMatchEventFromApi = (e: any): any => ({
  id: e.id,
  matchId: e.match_id,
  playerId: e.player_id,
  eventType: e.event_type,
  minute: e.minute,
});

export const mapMatchRatingFromApi = (r: any): MatchRating => ({
  matchId: r.match_id || '',
  playerId: r.player_id || '',
  rating: Number(r.rating) || 0,
});

/**
 * Maps a clean Player model back to the snake_case format
 * expected by the API.
 * @param p - The Player object.
 * @returns A snake_case object for the API.
 */
export const mapPlayerToApi = (p: Player) => ({
  first_name: p.firstName,
  last_name: p.lastName,
  date_of_birth: p.dateOfBirth,
  position: p.position,
  jersey_number: p.jerseyNumber,
  status: p.status,
  player_phone: p.playerPhone,
  height: p.height,
  weight: p.weight,
  clothing_size: p.clothingSize,
  strong_foot: p.strongFoot,
  mother_name: p.motherName,
  mother_phone: p.motherPhone,
  father_name: p.fatherName,
  father_phone: p.fatherPhone,
  image_url: p.imageUrl,
  image_position_x: p.imagePositionX,
  image_position_y: p.imagePositionY,
  attendance: p.attendance,
  is_trial: p.isTrial,
  home_club: p.homeClub,
  trial_rating: p.trialRating,
  trial_notes: p.trialNotes,
});

/**
 * Maps a clean TrainingSession model back to the snake_case format.
 */
export const mapSessionToApi = (s: TrainingSession) => ({
  date: s.date,
  start_time: s.startTime,
  end_time: s.endTime,
  focus: s.focus,
  intensity: s.intensity,
  selected_players: s.selectedPlayers,
  selected_exercises: s.selectedExercises,
});

/**
 * Maps a clean Basic model back to the snake_case format.
 */
export const mapBasicToApi = (b: Basic) => ({
  name: b.name,
  description: b.description,
  diagram_url: b.diagramUrl,
});

/**
 * Maps a clean Principle model back to the snake_case format.
 */
export const mapPrincipleToApi = (p: Principle) => ({
  name: p.name,
  game_phase: p.gamePhase,
  description: p.description,
  coaching_notes: p.coachingNotes,
  implementation_tips: p.implementationTips,
  media_url: p.mediaUrl,
});

/**
 * Maps a clean Tactic model back to the snake_case format. `id` is forwarded
 * if present so the backend can honor a client-minted UUID.
 */
export const mapTacticToApi = (t: Tactic) => {
  const out: any = {
    name: t.name,
    formation: t.formation,
    description: t.description,
    suggested_drills: t.suggestedDrills,
  };
  if (t.id) out.id = t.id;
  return out;
};

/**
 * Maps a clean Match model back to the snake_case format.
 */
export const mapMatchToApi = (m: Match) => ({
  opponent: m.opponent,
  date: m.date,
  time: m.time,
  location: m.location,
  formation: m.formation,
});

/**
 * Maps a clean MatchDetails model back to the snake_case format.
 */
export const mapMatchDetailsToApi = (m: MatchDetails) => ({
  opponent: m.opponent,
  date: m.date,
  time: m.time,
  location: m.location,
  formation: m.formation,
  lineup: m.lineup,
  goals_for: m.goalsFor,
  goals_against: m.goalsAgainst,
  notes: m.notes,
  bench: m.bench ? joinCsv(m.bench) : null,
  duration: m.duration,
});

export const mapSubstitutionFromApi = (s: any): MatchSubstitution => ({
  id: s.id,
  matchId: s.match_id || '',
  playerInId: s.player_in_id || '',
  playerOutId: s.player_out_id || null,
  minute: Number(s.minute) || 0,
});

export const mapSubstitutionToApi = (s: Pick<MatchSubstitution, 'playerInId' | 'playerOutId' | 'minute'>) => ({
  player_in_id: s.playerInId,
  player_out_id: s.playerOutId || null,
  minute: s.minute,
});

export const mapAttendanceFromApi = (a: any): TrainingAttendance => ({
  sessionId: a.session_id || '',
  playerId: a.player_id || '',
  status: a.status === 'absent' ? 'absent' : 'present',
  reason: a.reason || null,
});

export const mapAttendanceToApi = (a: Pick<TrainingAttendance, 'playerId' | 'status' | 'reason'>) => ({
  player_id: a.playerId,
  status: a.status,
  reason: a.status === 'absent' ? a.reason : null,
});

/**
 * Maps a raw calendar event from the snake_case API response.
 */
export const mapEventFromApi = (e: any): CalendarEvent => ({
  id: e.id,
  ...mapLastEdit(e),
  title: e.title || '',
  description: e.description || '',
  location: e.location || '',
  date: e.date || '',
  startTime: e.start_time || '',
  endTime: e.end_time || '',
  seriesId: e.series_id || null,
});

/**
 * Maps a clean CalendarEvent back to the snake_case format expected by the API.
 */
export const mapEventToApi = (e: CalendarEvent) => ({
  title: e.title,
  description: e.description,
  location: e.location,
  date: e.date,
  start_time: e.startTime,
  end_time: e.endTime,
});

/**
 * Maps a raw object to a SelectorItem.
 * @param item - Any object with id and name (or similar fields).
 * @returns A clean SelectorItem object.
 */
export const mapSelectorItemFromApi = (item: any): SelectorItem => ({
  id: item.id,
  name: item.name || '',
});

/**
 * Maps a clean Exercise model back to the snake_case format.
 */
export const mapExerciseToApi = (e: Exercise) => ({
  name: e.name,
  category: e.category,
  intensity: e.intensity,
  description: e.description,
  setup: e.setup,
  variations: e.variations,
  coaching_points: e.coachingPoints,
  goalkeepers: e.goalkeepers,
  equipment: joinCsv(e.equipment),
  linked_basics: joinCsv(e.linkedBasics),
  linked_principles: joinCsv(e.linkedPrinciples),
  linked_tactics: joinCsv(e.linkedTactics),
  media_url: e.mediaUrl,
  drawing: e.drawing || null,
});

export const mapGoogleStatusFromApi = (s: any): GoogleStatus => ({
  configured: !!s.configured,
  connected: !!s.connected,
  googleEmail: s.google_email || '',
  calendarId: s.calendar_id || '',
  timeZone: s.time_zone || '',
  pushEnabled: !!s.push_enabled,
  lastSyncedAt: s.last_synced_at || '',
  lastError: s.last_error || '',
});

export const mapGoogleSyncResultFromApi = (s: any): GoogleSyncResult => ({
  pulled: s.pulled || 0,
  pushed: s.pushed || 0,
  removed: s.removed || 0,
});

export const mapSeasonFromApi = (s: any): Season => ({
  id: s.id,
  name: s.name || '',
});

export const mapTeamFromApi = (t: any): Team => ({
  id: t.id,
  name: t.name || '',
  formation: t.formation || DEFAULT_FORMATION,
  seasonId: t.season_id || undefined,
  isOwner: t.is_owner !== false,
  ownerName: t.owner_name || undefined,
  seasonName: t.season_name || undefined,
  // A team from /teams has no permissions field and is always the caller's own.
  permissions: t.is_owner === false ? mapAreas(t.permissions) : [...TEAM_AREAS],
});

export const mapTeamMembersFromApi = (m: any): TeamMembers => ({
  members: (m.members || []).map((u: any) => ({
    userId: u.user_id, name: u.name || u.email || '', email: u.email || '', role: u.role === 'owner' ? 'owner' : 'member', isMe: !!u.is_me, permissions: mapAreas(u.permissions),
  })),
  invites: (m.invites || []).map((i: any) => ({ id: i.id, email: i.email || '', expiresAt: i.expires_at || '' })),
});

export const mapReceivedInviteFromApi = (i: any): ReceivedInvite => ({
  id: i.id,
  teamId: i.team_id,
  teamName: i.team_name || '',
  seasonName: i.season_name || '',
  invitedBy: i.invited_by || '',
  invitedByEmail: i.invited_by_email || '',
  expiresAt: i.expires_at || '',
});

export const mapCalendarItemFromApi = (c: any): CalendarItem => ({
  kind: c.kind === 'match' || c.kind === 'event' ? c.kind : 'training',
  id: c.id,
  teamId: c.team_id || undefined,
  date: c.date || '',
  startTime: c.start_time || '',
  endTime: c.end_time || '',
  title: c.title || '',
  location: c.location || '',
});

export const mapTeamToApi = (t: Pick<Team, 'name'> & Partial<Team>) => ({
  name: t.name,
  formation: t.formation || DEFAULT_FORMATION,
  season_id: t.seasonId || null,
});

export const mapFeedbackFromApi = (f: any): Feedback => ({
  id: f.id,
  type: f.type || 'question',
  title: f.title || '',
  description: f.description || '',
  screenshotUrls: (f.screenshot_urls || []).filter(isUploadedMediaUrl),
  status: f.status || 'new',
  createdAt: f.created_at || '',
});

export const mapFeedbackToApi = (f: Pick<Feedback, 'type' | 'title' | 'description' | 'screenshotUrls'>) => ({
  type: f.type,
  title: f.title,
  description: f.description,
  screenshot_urls: f.screenshotUrls.length > 0 ? f.screenshotUrls : null,
});

export const mapVisionFromApi = (v: any): Vision => ({
  id: v.id,
  title: v.title || '',
  filename: v.filename || '',
  uploadedAt: v.uploaded_at || '',
});

export const mapTopPerformerFromApi = (p: any): TopPerformer => ({
  playerId: p.player_id,
  firstName: p.first_name || '',
  lastName: p.last_name || '',
  imageUrl: p.image_url || '',
  imagePositionX: p.image_position_x ?? undefined,
  imagePositionY: p.image_position_y ?? undefined,
  goals: p.goals || 0,
  assists: p.assists || 0,
});

// Responses without `kind` come from a backend that predates it; treat them as the default.
export const mapSuggestedFormationFromApi = (s: any): SuggestedFormation => ({
  formation: s.formation || DEFAULT_FORMATION,
  source: s.kind === 'training'
    ? { kind: 'training', sessionDate: s.session_date || '', exerciseName: s.exercise_name || '' }
    : { kind: 'default' },
});

export const mapAdminFeedbackFromApi = (f: any): AdminFeedbackItem => ({
  ...mapFeedbackFromApi(f),
  coachEmail: f.coach_email || '',
  coachName: f.coach_name || '',
});

export const mapAdminUserFromApi = (u: any): AdminUser => ({
  id: u.id,
  email: u.email || '',
  fullName: u.full_name || '',
  role: u.role || 'coach',
  isVerified: !!u.is_verified,
  createdAt: u.created_at || '',
  teamCount: u.team_count || 0,
  feedbackCount: u.feedback_count || 0,
});

export const mapAdminStatsFromApi = (s: any): AdminStats => ({
  users: s.users || 0,
  teams: s.teams || 0,
  players: s.players || 0,
  trainingSessions: s.training_sessions || 0,
  matches: s.matches || 0,
  feedbackTotal: s.feedback_total || 0,
  feedbackNew: s.feedback_new || 0,
  feedbackInProgress: s.feedback_in_progress || 0,
  feedbackResolved: s.feedback_resolved || 0,
});
