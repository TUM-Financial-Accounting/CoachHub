import { SESSION_KEYS } from './storageKeys';
import { saveLastSelection } from './lastSelection';
import { clearAdminUnlock } from './adminUnlock';

const clearHandlers = new Set<() => void>();
let epoch = 0;

// In-memory caches of account data register here, so a logout empties them as well as localStorage.
export function onSessionClear(handler: () => void): void {
  clearHandlers.add(handler);
}

// Changes on every clear: a response that started under an older value belongs to the previous account.
export function sessionEpoch(): number {
  return epoch;
}

export function clearSession(): void {
  // Must run first: it reads the user and selection keys cleared below.
  saveLastSelection();
  epoch++;
  try {
    SESSION_KEYS.forEach(key => localStorage.removeItem(key));
  } catch {
    // Storage denied; there is nothing left to clear.
  }
  clearHandlers.forEach(fn => fn());
  clearAdminUnlock();
}
