import { EventService, ExerciseService, MatchService, PlayerService, TrainingService } from '../../services';
import { STORAGE_KEYS } from '../storageKeys';
import { todayISO } from '../dates';
import { buildSeasonReport, isPlayed, type SeasonReport } from './build';

function storedCoachName(): string {
  try {
    const user = JSON.parse(localStorage.getItem(STORAGE_KEYS.user) || '{}');
    return typeof user?.full_name === 'string' ? user.full_name : '';
  } catch {
    return '';
  }
}

export async function loadSeasonReport(team: { id: string; name: string; isOwner?: boolean; ownerName?: string }, season: { id: string; name: string }): Promise<SeasonReport> {
  const today = todayISO();
  const [players, matches, sessions, exercises, calendarEvents, ratings, substitutions, attendance] = await Promise.all([
    PlayerService.getAll(team.id, season.id),
    MatchService.getAll(team.id, season.id),
    TrainingService.getAll(team.id, season.id),
    ExerciseService.getAll(team.id),
    EventService.getAll(team.id, season.id),
    MatchService.getSeasonRatings(team.id, season.id),
    MatchService.getSeasonSubstitutions(team.id, season.id),
    TrainingService.getSeasonAttendance(team.id, season.id),
  ]);
  const played = matches.filter(m => isPlayed(m, today));
  const eventLists = await Promise.all(played.map(m => MatchService.getEvents(m.id)));

  return buildSeasonReport({
    teamName: team.name,
    seasonName: season.name,
    // A shared team's report names its head coach, not the co-coach printing it.
    coachName: team.isOwner === false ? team.ownerName ?? '' : storedCoachName(),
    today,
    players,
    matches,
    matchEvents: Object.fromEntries(played.map((m, i) => [m.id, eventLists[i]])),
    ratings,
    substitutions,
    attendance,
    sessions,
    exercises,
    calendarEvents,
  });
}
