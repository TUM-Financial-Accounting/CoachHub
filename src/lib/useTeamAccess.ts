import { useTeam } from '../contexts/TeamContext';
import type { TeamArea } from '../types/models';

// The head coach may do everything; a co-coach only edits the areas opened to them. The server enforces the same.
export function useTeamAccess() {
  const { activeTeam } = useTeam();
  const isShared = !!activeTeam && !activeTeam.isOwner;
  const permissions: TeamArea[] = isShared ? activeTeam.permissions ?? [] : [];
  return {
    isOwner: !isShared,
    isShared,
    ownerName: activeTeam?.ownerName,
    permissions,
    can: (area: TeamArea) => !isShared || permissions.includes(area),
  };
}
