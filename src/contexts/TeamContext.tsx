import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import { SharingService, TeamService } from '../services';
import { Team } from '../types/models';
import { useSeason } from './SeasonContext';
import { bootPrefetch } from '../lib/bootPrefetch';
import { STORAGE_KEYS } from '../lib/storageKeys';
import { onSessionClear, sessionEpoch } from '../lib/session';

interface TeamContextProps {
  // The coach's own teams in the active season.
  teams: Team[];
  // Own teams of every season plus the teams shared with the coach.
  accessibleTeams: Team[];
  activeTeam: Team | null;
  setActiveTeamId: (id: string) => void;
  // Switches to a team and to its season.
  selectTeam: (team: Team) => void;
  refreshTeams: () => Promise<void>;
  loading: boolean;
}

const TeamContext = createContext<TeamContextProps>({
  teams: [],
  accessibleTeams: [],
  activeTeam: null,
  setActiveTeamId: () => {},
  selectTeam: () => {},
  refreshTeams: async () => {},
  loading: true
});

export const useTeam = () => useContext(TeamContext);

// Module-level cache keyed by season id. Survives provider re-mounts so
// switching back to a previously-loaded season is instant within a session.
// Hydrated from localStorage so it also survives a full reload.
const teamCache = new Map<string, Team[]>();
const NO_SEASON_KEY = '__no_season__';
const TEAMS_CACHE_KEY = STORAGE_KEYS.teamsCache;

(function hydrateTeamCache() {
  try {
    const raw = localStorage.getItem(TEAMS_CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, Team[]>;
    for (const [key, value] of Object.entries(parsed)) {
      if (Array.isArray(value)) teamCache.set(key, value);
    }
  } catch {
    // ignore corrupt cache
  }
})();

onSessionClear(() => teamCache.clear());

function readAccessibleTeams(): Team[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEYS.accessibleTeamsCache) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function persistTeamCache() {
  try {
    const obj: Record<string, Team[]> = {};
    teamCache.forEach((value, key) => { obj[key] = value; });
    localStorage.setItem(TEAMS_CACHE_KEY, JSON.stringify(obj));
  } catch {
    // storage full, ignore
  }
}

export const TeamProvider: React.FC<{ children: React.ReactNode, isAuthenticated: boolean }> = ({ children, isAuthenticated }) => {
  const { seasons, activeSeason, showSeason, leaveGuestSeason, loading: seasonsLoading } = useSeason();
  // Seed from the persisted cache if we can — this is what makes the team
  // list show up immediately on reload instead of waiting for /teams.
  const initialSeasonKey = (typeof localStorage !== 'undefined' && localStorage.getItem(STORAGE_KEYS.activeSeasonId)) || NO_SEASON_KEY;
  const initialTeams = teamCache.get(initialSeasonKey) ?? [];
  const [teams, setTeams] = useState<Team[]>(initialTeams);
  const [activeTeamIdState, setActiveTeamIdState] = useState<string | null>(() => localStorage.getItem(STORAGE_KEYS.activeTeamId));
  const [loading, setLoading] = useState(initialTeams.length === 0);
  const [accessibleTeams, setAccessibleTeams] = useState<Team[]>(readAccessibleTeams);
  const accessibleRef = useRef(accessibleTeams);
  accessibleRef.current = accessibleTeams;
  // The cached list may still hold a team the coach was removed from; shared teams open only once it is confirmed.
  const [accessibleFresh, setAccessibleFresh] = useState(false);

  // Track the in-flight request so a fast season switch doesn't overwrite
  // the newest result with a stale one.
  const requestIdRef = useRef(0);

  const setActiveTeamId = (id: string) => {
    setActiveTeamIdState(id);
    localStorage.setItem(STORAGE_KEYS.activeTeamId, id);
  };

  const applyTeams = (data: Team[], seasonId?: string) => {
    setTeams(data);
    // A shared team is never in `data`; it stays selected while its season is open.
    const isOpenSharedTeam = (id: string | null) =>
      !!id && accessibleRef.current.some(t => t.id === id && !t.isOwner && t.seasonId === seasonId);
    if (data.length > 0) {
      // Use the latest setActiveTeamIdState read via the functional setter to
      // avoid stale closure on rapid season switches.
      setActiveTeamIdState(prev => {
        if (prev && (data.find(t => t.id === prev) || isOpenSharedTeam(prev))) return prev;
        const next = data[0].id;
        localStorage.setItem(STORAGE_KEYS.activeTeamId, next);
        return next;
      });
    } else {
      setActiveTeamIdState(prev => {
        if (isOpenSharedTeam(prev)) return prev;
        localStorage.removeItem(STORAGE_KEYS.activeTeamId);
        return null;
      });
    }
  };

  const refreshAccessible = async () => {
    try {
      const epoch = sessionEpoch();
      const data = await SharingService.getAccessibleTeams();
      if (epoch !== sessionEpoch()) return accessibleRef.current;
      accessibleRef.current = data;
      setAccessibleTeams(data);
      try { localStorage.setItem(STORAGE_KEYS.accessibleTeamsCache, JSON.stringify(data)); } catch {}
      return data;
    } catch (e) {
      console.error("Failed to load shared teams", e);
      return accessibleRef.current;
    } finally {
      setAccessibleFresh(true);
    }
  };

  const selectTeam = (team: Team) => {
    setActiveTeamId(team.id);
    if (team.seasonId && team.seasonId !== activeSeason?.id) {
      showSeason({ id: team.seasonId, name: team.seasonName || '' });
    }
  };

  const refreshTeams = async () => {
    if (!isAuthenticated) return;
    const seasonKey = activeSeason?.id ?? NO_SEASON_KEY;
    const myRequest = ++requestIdRef.current;
    const epoch = sessionEpoch();

    // Stale-while-revalidate: show cached data instantly if we have it,
    // then re-fetch in the background to refresh.
    const cached = teamCache.get(seasonKey);
    if (cached) {
      applyTeams(cached, activeSeason?.id);
      setLoading(false);
    } else {
      setLoading(true);
    }

    try {
      // First refresh after boot: pick up the prefetched in-flight request
      // if it was fired with the same season we want.
      const prefetched = bootPrefetch.takeTeams(activeSeason?.id);
      const [data, accessible] = await Promise.all([
        prefetched ?? TeamService.getAll(activeSeason?.id),
        refreshAccessible(),
      ]);
      // Drop the response if a newer request has started, or the account logged out, since we kicked off.
      if (myRequest !== requestIdRef.current || epoch !== sessionEpoch()) return;
      // A guest season outlives its shared team only until we notice the team is gone (left or removed).
      const isGuest = !!activeSeason && !seasons.some(s => s.id === activeSeason.id);
      if (isGuest && !accessible.some(t => t.seasonId === activeSeason.id)) leaveGuestSeason();
      teamCache.set(seasonKey, data);
      persistTeamCache();
      applyTeams(data, activeSeason?.id);
    } catch (e) {
      console.error("Failed to load teams", e);
    } finally {
      if (myRequest === requestIdRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    if (!isAuthenticated) return;
    // Wait for seasons to load before kicking off a team fetch. Otherwise
    // we fire a useless /teams (no season filter) while seasons hydrate, then
    // immediately re-fetch once the real season arrives — a wasted round-trip
    // on every boot.
    if (seasonsLoading) return;
    refreshTeams();
  }, [isAuthenticated, activeSeason, seasonsLoading]);

  // A head coach may change rights or remove the coach meanwhile; coming back to the tab picks that up.
  const refreshRef = useRef(refreshTeams);
  refreshRef.current = refreshTeams;
  useEffect(() => {
    if (!isAuthenticated) return;
    const onVisible = () => { if (document.visibilityState === 'visible') refreshRef.current(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [isAuthenticated]);

  // The accessible list also covers an own team of another season right after selectTeam, before /teams answers.
  const fromAccessible = teams.some(t => t.id === activeTeamIdState)
    ? undefined
    : accessibleTeams.find(t => t.id === activeTeamIdState && t.seasonId === activeSeason?.id);
  const waitingForShared = !!fromAccessible && !fromAccessible.isOwner && !accessibleFresh;
  const resolved = teams.find(t => t.id === activeTeamIdState)
    || (waitingForShared ? undefined : fromAccessible)
    || null;
  // Same content, same object: a background refresh must not make pages that depend on activeTeam reload.
  const stableTeam = useRef<Team | null>(resolved);
  if (JSON.stringify(stableTeam.current) !== JSON.stringify(resolved)) stableTeam.current = resolved;
  const activeTeam = stableTeam.current;

  return (
    <TeamContext.Provider value={{ teams, accessibleTeams, activeTeam, setActiveTeamId, selectTeam, refreshTeams, loading: loading || waitingForShared }}>
        {children}
    </TeamContext.Provider>
  );
}
