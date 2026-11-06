import { useTeam } from '../contexts/TeamContext';

// Stage 2 sharing is view-only: only the team's owner may change its data. The server enforces the same.
export function useTeamAccess() {
  const { activeTeam } = useTeam();
  const isShared = !!activeTeam && !activeTeam.isOwner;
  return { canEdit: !isShared, isShared, ownerName: activeTeam?.ownerName };
}
