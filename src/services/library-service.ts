// src/services/library-service.ts
import { Basic, Exercise, Principle, Tactic } from '../types/models';
import { 
  mapBasicFromApi, mapBasicToApi, 
  mapPrincipleFromApi, mapPrincipleToApi, 
  mapTacticFromApi, mapTacticToApi, mapExerciseFromApi
} from '../lib/data-mappers';
import { apiClient } from './api-client';

/** `?team_id=` for a team library; nothing for the caller's personal one. */
export const teamQuery = (teamId?: string) => (teamId ? `?${new URLSearchParams({ team_id: teamId })}` : '');

export type LibraryKind = 'exercise' | 'basic' | 'principle' | 'tactic';

export interface LibraryBundle { exercises: Exercise[]; basics: Basic[]; principles: Principle[]; tactics: Tactic[] }

export type LibrarySelection = Partial<Record<LibraryKind, string[]>>;

const selectionToApi = (sel: LibrarySelection) => ({
  exercise_ids: sel.exercise ?? [], basic_ids: sel.basic ?? [], principle_ids: sel.principle ?? [], tactic_ids: sel.tactic ?? [],
});

const bundleFromApi = (data: any): LibraryBundle => ({
  exercises: (data.exercises ?? []).map(mapExerciseFromApi),
  basics: (data.basics ?? []).map(mapBasicFromApi),
  principles: (data.principles ?? []).map(mapPrincipleFromApi),
  tactics: (data.tactics ?? []).map(mapTacticFromApi),
});

/**
 * Service for interacting with library-related API endpoints (basics, principles, tactics).
 */
export const LibraryService = {
  // --- BASICS ---
  async getBasics(teamId?: string): Promise<Basic[]> {
    const data = await apiClient.get<any[]>(`/basics${teamQuery(teamId)}`);
    return data.map(mapBasicFromApi);
  },
  async createBasic(basic: Omit<Basic, 'id' | 'isCustom'>, teamId?: string): Promise<Basic> {
    const payload = mapBasicToApi(basic as Basic);
    const data = await apiClient.post<any>(`/basics${teamQuery(teamId)}`, payload);
    return mapBasicFromApi(data);
  },
  async updateBasic(id: string, basic: Basic): Promise<Basic> {
    const payload = mapBasicToApi(basic);
    const data = await apiClient.put<any>(`/basics/${id}`, payload);
    return mapBasicFromApi(data);
  },
  async deleteBasic(id: string): Promise<void> {
    await apiClient.delete(`/basics/${id}`);
  },

  // --- PRINCIPLES ---
  async getPrinciples(teamId?: string): Promise<Principle[]> {
    const data = await apiClient.get<any[]>(`/principles${teamQuery(teamId)}`);
    return data.map(mapPrincipleFromApi);
  },
  async createPrinciple(principle: Omit<Principle, 'id' | 'isCustom'>, teamId?: string): Promise<Principle> {
    const payload = mapPrincipleToApi(principle as Principle);
    const data = await apiClient.post<any>(`/principles${teamQuery(teamId)}`, payload);
    return mapPrincipleFromApi(data);
  },
  async updatePrinciple(id: string, principle: Principle): Promise<Principle> {
    const payload = mapPrincipleToApi(principle);
    const data = await apiClient.put<any>(`/principles/${id}`, payload);
    return mapPrincipleFromApi(data);
  },
  async deletePrinciple(id: string): Promise<void> {
    await apiClient.delete(`/principles/${id}`);
  },

  // --- TACTICS ---
  async getTactics(teamId?: string): Promise<Tactic[]> {
    const data = await apiClient.get<any[]>(`/tactics${teamQuery(teamId)}`);
    return data.map(mapTacticFromApi);
  },
  async createTactic(tactic: Omit<Tactic, 'isCustom'>, teamId?: string): Promise<Tactic> {
    // Accepts an optional `id`; the backend will honor it. Enables optimistic
    // UI with no row-key flicker after the server responds.
    const payload = mapTacticToApi(tactic as Tactic);
    const data = await apiClient.post<any>(`/tactics${teamQuery(teamId)}`, payload);
    return mapTacticFromApi(data);
  },
  async updateTactic(id: string, tactic: Tactic): Promise<Tactic> {
    const payload = mapTacticToApi(tactic);
    const data = await apiClient.put<any>(`/tactics/${id}`, payload);
    return mapTacticFromApi(data);
  },
  async deleteTactic(id: string): Promise<void> {
    await apiClient.delete(`/tactics/${id}`);
  },

  // --- TEAM LIBRARY ---
  /** Copies personal items into the team; returns the team copies (and any linked items brought along). */
  async importToTeam(teamId: string, selection: LibrarySelection): Promise<LibraryBundle> {
    const data = await apiClient.post<any>(`/teams/${teamId}/library/import`, selectionToApi(selection));
    return bundleFromApi(data);
  },
  /** Copies team items into the caller's personal library. */
  async copyToPersonal(selection: LibrarySelection): Promise<LibraryBundle> {
    const data = await apiClient.post<any>('/library/copy-to-personal', selectionToApi(selection));
    return bundleFromApi(data);
  }
};
