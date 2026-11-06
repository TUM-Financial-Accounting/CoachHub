import { apiClient } from './api-client';
import { CustomFormation, PositionSlot } from '../types/models';

export const FormationService = {
  // With a team: the formations of that team's owner (differs from the caller's for a shared team)
  getAll: async (teamId?: string): Promise<CustomFormation[]> => {
    const params = new URLSearchParams();
    if (teamId) params.append('team_id', teamId);
    const query = params.toString();
    return apiClient.get<CustomFormation[]>(`/custom_formations${query ? `?${query}` : ''}`);
  },

  create: async (name: string, positions: PositionSlot[]): Promise<CustomFormation> => {
    return apiClient.post<CustomFormation>('/custom_formations', {
      name,
      positions: JSON.stringify(positions)
    });
  },

  delete: async (id: string): Promise<void> => {
    await apiClient.delete(`/custom_formations/${id}`);
  }
};
