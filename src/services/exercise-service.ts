// src/services/exercise-service.ts
import { Exercise } from '../types/models';
import { mapExerciseFromApi, mapExerciseToApi } from '../lib/data-mappers';
import { apiClient } from './api-client';
import { teamQuery } from './library-service';

/**
 * Service for interacting with exercise-related API endpoints.
 */
export const ExerciseService = {
  /**
   * Fetches the team's exercise library, or the caller's personal one without a team.
   */
  async getAll(teamId?: string): Promise<Exercise[]> {
    const data = await apiClient.get<any[]>(`/exercises${teamQuery(teamId)}`);
    return data.map(mapExerciseFromApi);
  },

  /**
   * Creates a new exercise.
   */
  async create(exercise: Exercise, teamId?: string): Promise<Exercise> {
    const payload = mapExerciseToApi(exercise);
    const data = await apiClient.post<any>(`/exercises${teamQuery(teamId)}`, payload);
    return mapExerciseFromApi(data);
  },

  /**
   * Updates an existing exercise by ID.
   */
  async update(id: string, exercise: Exercise): Promise<Exercise> {
    const payload = mapExerciseToApi(exercise);
    const data = await apiClient.put<any>(`/exercises/${id}`, payload);
    return mapExerciseFromApi(data);
  },

  /**
   * Deletes an exercise by ID.
   */
  async delete(id: string): Promise<void> {
    await apiClient.delete(`/exercises/${id}`);
  }
};
