// src/services/sharing-service.ts
import { CalendarItem, ReceivedInvite, Team, TeamArea, TeamMembers } from '../types/models';
import { mapCalendarItemFromApi, mapReceivedInviteFromApi, mapTeamFromApi, mapTeamMembersFromApi } from '../lib/data-mappers';
import { apiClient } from './api-client';

export const SharingService = {
  async getAccessibleTeams(): Promise<Team[]> {
    const data = await apiClient.get<any[]>('/teams/accessible');
    return data.map(mapTeamFromApi);
  },
  async getMembers(teamId: string): Promise<TeamMembers> {
    return mapTeamMembersFromApi(await apiClient.get<any>(`/teams/${teamId}/members`));
  },
  async invite(teamId: string, email: string): Promise<void> {
    await apiClient.post(`/teams/${teamId}/invites`, { email });
  },
  async cancelInvite(inviteId: string): Promise<void> {
    await apiClient.delete(`/team_invites/${inviteId}`);
  },
  async setPermissions(teamId: string, userId: string, permissions: TeamArea[]): Promise<void> {
    await apiClient.put(`/teams/${teamId}/members/${userId}`, { permissions });
  },
  async removeMember(teamId: string, userId: string): Promise<void> {
    await apiClient.delete(`/teams/${teamId}/members/${userId}`);
  },
  async getMyInvites(): Promise<ReceivedInvite[]> {
    const data = await apiClient.get<any[]>('/invites');
    return data.map(mapReceivedInviteFromApi);
  },
  async acceptInvite(inviteId: string): Promise<Team> {
    return mapTeamFromApi(await apiClient.post<any>(`/invites/${inviteId}/accept`, {}));
  },
  async declineInvite(inviteId: string): Promise<void> {
    await apiClient.post(`/invites/${inviteId}/decline`, {});
  },
  async getCalendar(start: string, end: string): Promise<CalendarItem[]> {
    const params = new URLSearchParams({ start, end });
    const data = await apiClient.get<any[]>(`/me/calendar?${params}`);
    return data.map(mapCalendarItemFromApi);
  },
};
