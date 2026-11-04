import { useEffect, useState } from 'react';
import { ExerciseService, LibraryService } from '../services';
import type { LibraryBundle, LibraryKind } from '../services/library-service';

type Item = { id: string; copiedFromId?: string | null };

const loadPersonal = (kind: LibraryKind): Promise<Item[]> => {
  switch (kind) {
    case 'exercise': return ExerciseService.getAll();
    case 'basic': return LibraryService.getBasics();
    case 'principle': return LibraryService.getPrinciples();
    case 'tactic': return LibraryService.getTactics();
  }
};

/**
 * The coach's personal items shown under a team library while "show my library" is on.
 * Items linked to a team item by a copy, in either direction, are left out, so nothing appears twice.
 */
export function usePersonalExtras<T extends Item>(kind: LibraryKind, teamId: string | undefined, show: boolean, teamItems: T[]) {
  const [personal, setPersonal] = useState<T[]>([]);

  useEffect(() => {
    if (!show || !teamId) { setPersonal([]); return; }
    loadPersonal(kind).then(items => setPersonal(items as T[])).catch(() => setPersonal([]));
  }, [kind, teamId, show]);

  const extras = personal.filter(p => !teamItems.some(i => i.copiedFromId === p.id || p.copiedFromId === i.id));
  return {
    extras,
    isPersonal: (id: string) => extras.some(p => p.id === id),
    addToTeam: (id: string): Promise<LibraryBundle> => LibraryService.importToTeam(teamId!, { [kind]: [id] }),
    saved: (item: Partial<T> & { id: string }) => setPersonal(prev => prev.map(p => (p.id === item.id ? { ...p, ...item } : p))),
    deleted: (id: string) => setPersonal(prev => prev.filter(p => p.id !== id)),
  };
}
