import { useEffect, useState } from 'react';
import { useTeam } from '../contexts/TeamContext';
import { STORAGE_KEYS } from './storageKeys';

const readFlag = (): boolean => {
  try {
    return localStorage.getItem(STORAGE_KEYS.libraryShowPersonal) === '1';
  } catch {
    return false;
  }
};

/**
 * Library pages list the active team's library; "show my library" adds the coach's personal items.
 * Without an active team, or on "Meine Bibliothek" (personalOnly), the page is the personal library.
 * The toggle is shared by all library pages.
 */
export function useLibraryScope(personalOnly = false) {
  const { activeTeam } = useTeam();
  const [chosen, setChosen] = useState<boolean>(readFlag);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEYS.libraryShowPersonal, chosen ? '1' : '0'); } catch { /* private mode */ }
  }, [chosen]);

  const team = personalOnly ? null : activeTeam;
  // A shared team's library is view-only unless its head coach opened it; personal items stay out of a read-only one.
  const canEditTeam = (t: typeof activeTeam) => !!t && (t.isOwner || t.permissions.includes('library'));
  const readOnly = !!team && !canEditTeam(team);
  return {
    team,
    // undefined = the personal library, which is what the services expect
    teamId: team?.id,
    readOnly,
    showPersonal: !!team && !readOnly && chosen,
    setShowPersonal: setChosen,
    // On the personal page, items can be added to the team picked in the sidebar
    targetTeam: personalOnly && canEditTeam(activeTeam) ? activeTeam : null,
  };
}
