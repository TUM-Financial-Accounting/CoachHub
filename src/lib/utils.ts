import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";
import { STORAGE_KEYS } from './storageKeys';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function getStoredUserEmail(): string {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEYS.user) || '{}');
    return typeof parsed?.email === 'string' ? parsed.email.trim().toLowerCase() : '';
  } catch {
    return '';
  }
}

export function getStoredUserRole(): string {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.user);
    if (!raw) return 'coach';
    const parsed = JSON.parse(raw);
    return typeof parsed?.role === 'string' ? parsed.role : 'coach';
  } catch {
    return 'coach';
  }
}
