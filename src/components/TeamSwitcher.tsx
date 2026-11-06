import { useTeam } from '../contexts/TeamContext';
import { useSeason } from '../contexts/SeasonContext';
import { Team } from '../types/models';
import { Users } from 'lucide-react';
import { Select } from './ui/Select';
import { useTranslation } from 'react-i18next';
import { emitAppEvent } from '../lib/appEvents';

export default function TeamSwitcher({ collapsed }: { collapsed: boolean }) {
  const { teams, accessibleTeams, activeTeam, selectTeam, loading } = useTeam();
  const { activeSeason } = useSeason();
  const { t } = useTranslation();

  if (loading) return <div className="h-10 animate-pulse bg-surface-hover rounded-xl mx-2 my-2"></div>;

  if (collapsed) {
     return (
        <div className="mx-auto my-2 w-10 h-10 rounded-xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400">
           <Users size={18} />
        </div>
     );
  }

  // Before /teams/accessible has answered, fall back to this season's own teams.
  const known: Team[] = accessibleTeams.length > 0
    ? accessibleTeams
    : teams.map(team => ({ ...team, seasonName: activeSeason?.name }));
  const bySeason = (a: Team, b: Team) => (b.seasonName || '').localeCompare(a.seasonName || '') || a.name.localeCompare(b.name);
  const label = (team: Team) => team.seasonName ? `${team.name} · ${team.seasonName}` : team.name;
  const own = known.filter(team => team.isOwner).sort(bySeason);
  const shared = known.filter(team => !team.isOwner).sort(bySeason);
  const options: { label: string; value: string; group?: string; hint?: string }[] = [
    ...own.map(team => ({ label: label(team), value: team.id, group: shared.length ? t('sharing.myTeams') : undefined })),
    ...shared.map(team => ({ label: label(team), value: team.id, group: t('sharing.sharedWithMe'), hint: t('sharing.ownerHint', { name: team.ownerName }) })),
  ];
  // Add a special "Create New Team" option
  options.push({ label: `+ ${t('modals.createTeamBtn')}`, value: 'CREATE_NEW' });

  return (
     <div className="px-3 py-2 border-b border-border">
        <div className="mb-1">
           <span className="text-[10px] font-bold text-muted uppercase tracking-widest leading-none">
              {t('nav.teamSwitcherLabel')}
           </span>
        </div>
        <Select 
           placeholder={known.length === 0 ? t('nav.noTeamsYet') : t('nav.selectTeam')}
           value={activeTeam?.id || ''}
           options={options}
           onChange={(val) => {
              if (String(val) === 'CREATE_NEW') {
                 // Trigger team creation modal
                 emitAppEvent('open-create-team');
              } else {
                 const team = known.find(k => k.id === String(val));
                 if (team) selectTeam(team);
              }
           }}
        />
     </div>
  );
}
