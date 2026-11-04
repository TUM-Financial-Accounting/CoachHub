import { useEffect, useState } from 'react';
import { useTeam } from '../contexts/TeamContext';
import { STORAGE_KEYS } from './storageKeys';

export type LibraryScope = 'team' | 'personal';

const readScope = (): LibraryScope => {
  try {
    return localStorage.getItem(STORAGE_KEYS.libraryScope) === 'personal' ? 'personal' : 'team';
  } catch {
    return 'team';
  }
};

/**
 * Which library the library pages show: the active team's own, or the coach's personal one.
 * Without an active team only the personal library exists. The choice is shared by all library pages.
 */
export function useLibraryScope() {
  const { activeTeam } = useTeam();
  const [chosen, setChosen] = useState<LibraryScope>(readScope);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEYS.libraryScope, chosen); } catch { /* private mode */ }
  }, [chosen]);

  const scope: LibraryScope = activeTeam ? chosen : 'personal';
  return {
    scope,
    setScope: setChosen,
    team: activeTeam,
    // undefined = the personal library, which is what the services expect
    teamId: scope === 'team' ? activeTeam?.id : undefined,
  };
}
