import React, { createContext, useContext, useState, useEffect } from 'react';
import { SeasonService } from '../services/season-service';
import { bootPrefetch } from '../lib/bootPrefetch';
import { STORAGE_KEYS } from '../lib/storageKeys';
import type { Season } from '../types/models';

export type { Season };

interface SeasonContextProps {
  seasons: Season[];
  activeSeason: Season | null;
  setActiveSeasonId: (id: string) => void;
  // Opens any season, also one that is not the coach's own (the season of a shared team).
  showSeason: (season: Season) => void;
  // Back to the coach's own seasons once no shared team needs the guest season.
  leaveGuestSeason: () => void;
  refreshSeasons: () => Promise<void>;
  loading: boolean;
}

const SeasonContext = createContext<SeasonContextProps>({
  seasons: [],
  activeSeason: null,
  setActiveSeasonId: () => {},
  showSeason: () => {},
  leaveGuestSeason: () => {},
  refreshSeasons: async () => {},
  loading: true
});

export const useSeason = () => useContext(SeasonContext);

const SEASONS_CACHE_KEY = STORAGE_KEYS.seasonsCache;

function readSeasonsCache(): Season[] | null {
  try {
    const raw = localStorage.getItem(SEASONS_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function readGuestSeason(): Season | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.guestSeason);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export const SeasonProvider: React.FC<{ children: React.ReactNode, isAuthenticated: boolean }> = ({ children, isAuthenticated }) => {
  // Seed from localStorage so the season switcher and downstream consumers
  // render with real data on the very first paint after a reload.
  const cached = readSeasonsCache();
  const [seasons, setSeasons] = useState<Season[]>(cached ?? []);
  const [activeSeasonIdState, setActiveSeasonIdState] = useState<string | null>(() => localStorage.getItem(STORAGE_KEYS.activeSeasonId));
  const [loading, setLoading] = useState(!cached); // already have data → not loading
  const [guestSeason, setGuestSeason] = useState<Season | null>(readGuestSeason);

  const refreshSeasons = async () => {
    if (!isAuthenticated) return;
    // Only show a spinner if we have nothing to render yet.
    if (seasons.length === 0) setLoading(true);
    try {
      const prefetched = bootPrefetch.takeSeasons();
      const data = prefetched ? await prefetched : await SeasonService.getAll();
      setSeasons(data);
      try { localStorage.setItem(SEASONS_CACHE_KEY, JSON.stringify(data)); } catch {}
      if (data.length > 0) {
        const isGuest = !!activeSeasonIdState && guestSeason?.id === activeSeasonIdState;
        if (!isGuest && (!activeSeasonIdState || !data.find((s: Season) => s.id === activeSeasonIdState))) {
          setActiveSeasonId(data[0].id);
        }
      } else if (guestSeason?.id !== activeSeasonIdState) {
         setActiveSeasonIdState(null);
         localStorage.removeItem(STORAGE_KEYS.activeSeasonId);
      }
    } catch (e) {
       console.error("Failed to load seasons", e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    refreshSeasons();
  }, [isAuthenticated]);

  const setActiveSeasonId = (id: string) => {
    setActiveSeasonIdState(id);
    localStorage.setItem(STORAGE_KEYS.activeSeasonId, id);
  }

  const showSeason = (season: Season) => {
    if (!seasons.some(s => s.id === season.id)) {
      setGuestSeason(season);
      try { localStorage.setItem(STORAGE_KEYS.guestSeason, JSON.stringify(season)); } catch {}
    }
    setActiveSeasonId(season.id);
  }

  const leaveGuestSeason = () => {
    if (!guestSeason) return;
    setGuestSeason(null);
    try { localStorage.removeItem(STORAGE_KEYS.guestSeason); } catch {}
    if (activeSeasonIdState !== guestSeason.id) return;
    if (seasons.length > 0) {
      setActiveSeasonId(seasons[0].id);
    } else {
      setActiveSeasonIdState(null);
      localStorage.removeItem(STORAGE_KEYS.activeSeasonId);
    }
  }

  const activeSeason = seasons.find(s => s.id === activeSeasonIdState)
    || (guestSeason && guestSeason.id === activeSeasonIdState ? guestSeason : null);

  return (
    <SeasonContext.Provider value={{ seasons, activeSeason, setActiveSeasonId, showSeason, leaveGuestSeason, refreshSeasons, loading }}>
        {children}
    </SeasonContext.Provider>
  );
}
