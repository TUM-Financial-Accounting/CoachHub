import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Check, Eye, Mail, Pencil, X } from 'lucide-react';
import { SharingService } from '../services';
import { ReceivedInvite } from '../types/models';
import { useTeam } from '../contexts/TeamContext';
import { useTeamAccess } from '../lib/useTeamAccess';
import { TEAM_AREAS } from '../lib/domain';
import { Button } from './ui/Button';

// Team invites waiting for this coach, shown above every page until answered.
export function PendingInvites() {
  const { t } = useTranslation();
  const { refreshTeams, selectTeam } = useTeam();
  const [invites, setInvites] = useState<ReceivedInvite[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    SharingService.getMyInvites().then(setInvites).catch(() => setInvites([]));
  }, []);

  const answer = async (invite: ReceivedInvite, accept: boolean) => {
    setBusy(invite.id);
    try {
      if (accept) {
        const team = await SharingService.acceptInvite(invite.id);
        await refreshTeams();
        selectTeam(team);
        toast.success(t('sharing.accepted', { team: invite.teamName }));
      } else {
        await SharingService.declineInvite(invite.id);
      }
      setInvites(prev => prev.filter(i => i.id !== invite.id));
    } catch {
      toast.error(t('sharing.actionFailed'));
    } finally {
      setBusy(null);
    }
  };

  if (invites.length === 0) return null;
  return (
    <div className="flex-shrink-0 border-b border-border bg-primary/5 px-4 py-3 space-y-2">
      {invites.map(invite => (
        <div key={invite.id} className="flex flex-col sm:flex-row sm:items-center gap-3 max-w-[1600px] mx-auto">
          <Mail size={18} className="text-primary shrink-0 hidden sm:block" />
          <p className="flex-1 text-sm text-foreground">
            {t('sharing.inviteBanner', {
              name: invite.invitedByEmail && invite.invitedByEmail !== invite.invitedBy ? `${invite.invitedBy} (${invite.invitedByEmail})` : invite.invitedBy,
              team: invite.seasonName ? `${invite.teamName} · ${invite.seasonName}` : invite.teamName,
            })}
          </p>
          <div className="flex gap-2">
            <Button variant="ghost" icon={<X size={16} />} disabled={busy === invite.id} onClick={() => answer(invite, false)}>{t('sharing.decline')}</Button>
            <Button icon={<Check size={16} />} isLoading={busy === invite.id} onClick={() => answer(invite, true)}>{t('sharing.accept')}</Button>
          </div>
        </div>
      ))}
    </div>
  );
}

// Tells a Co-Trainer whose team is open and which parts of it they may change.
export function ReadOnlyBanner() {
  const { t } = useTranslation();
  const { isShared, ownerName, permissions } = useTeamAccess();
  if (!isShared) return null;
  return (
    <div className="flex-shrink-0 flex items-center justify-center gap-2 px-4 py-2 border-b border-amber-500/20 bg-amber-500/10 text-amber-600 dark:text-amber-400 text-xs font-semibold text-center">
      {permissions.length > 0 ? <Pencil size={14} className="shrink-0" /> : <Eye size={14} className="shrink-0" />}
      {permissions.length > 0
        ? t('sharing.editBanner', { name: ownerName, areas: TEAM_AREAS.filter(a => permissions.includes(a)).map(a => t(`sharing.areas.${a}`)).join(', ') })
        : t('sharing.readOnlyBanner', { name: ownerName })}
    </div>
  );
}
