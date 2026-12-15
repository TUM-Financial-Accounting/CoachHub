import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Mail, UserMinus, Users, X, LogOut } from 'lucide-react';
import { Modal } from './ui/Modal';
import { Button } from './ui/Button';
import { Input } from './ui/Input';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { SharingService } from '../services';
import { TeamArea, TeamMember, TeamMembers } from '../types/models';
import { useTeam } from '../contexts/TeamContext';
import { useSeason } from '../contexts/SeasonContext';
import { useTeamAccess } from '../lib/useTeamAccess';
import { TEAM_AREAS } from '../lib/domain';
import { rememberMembers } from './LastEdited';

export default function TeamMembersModal({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { activeTeam, refreshTeams } = useTeam();
  const { leaveGuestSeason } = useSeason();
  const { isOwner } = useTeamAccess();
  const [data, setData] = useState<TeamMembers>({ members: [], invites: [] });
  const [email, setEmail] = useState('');
  const [sending, setSending] = useState(false);
  const [removing, setRemoving] = useState<TeamMember | null>(null);
  const [leaving, setLeaving] = useState(false);
  const teamId = activeTeam?.id;

  const load = async () => {
    if (!teamId) return;
    try {
      const loaded = await SharingService.getMembers(teamId);
      setData(loaded);
      rememberMembers(teamId, loaded.members);
    } catch {
      toast.error(t('sharing.loadFailed'));
    }
  };

  useEffect(() => { if (isOpen) load(); }, [isOpen, teamId]);

  const invite = async () => {
    if (!teamId || !email.trim()) return;
    setSending(true);
    try {
      await SharingService.invite(teamId, email.trim());
      toast.success(t('sharing.invited', { email: email.trim() }));
      setEmail('');
      load();
    } catch (e) {
      const msg = e instanceof Error ? e.message : '';
      toast.error(msg.includes('Already a member') ? t('sharing.alreadyMember')
        : msg.includes('Already invited') ? t('sharing.alreadyInvited')
        : msg.includes('own this team') ? t('sharing.cannotInviteSelf')
        : t('sharing.inviteFailed'));
    } finally {
      setSending(false);
    }
  };

  const cancelInvite = async (id: string) => {
    try {
      await SharingService.cancelInvite(id);
      load();
    } catch {
      toast.error(t('sharing.actionFailed'));
    }
  };

  const remove = async (member: TeamMember) => {
    if (!teamId) return;
    try {
      await SharingService.removeMember(teamId, member.userId);
      toast.success(t('sharing.removed', { name: member.name }));
      load();
    } catch {
      toast.error(t('sharing.actionFailed'));
    }
  };

  const leave = async () => {
    const me = data.members.find(m => m.role === 'member' && m.isMe);
    if (!teamId || !me) return;
    try {
      await SharingService.removeMember(teamId, me.userId);
      toast.success(t('sharing.left', { team: activeTeam?.name }));
      onClose();
      // Back to the coach's own work; the shared season is gone with the team.
      leaveGuestSeason();
      await refreshTeams();
    } catch {
      toast.error(t('sharing.actionFailed'));
    }
  };

  const toggleArea = async (member: TeamMember, area: TeamArea) => {
    if (!teamId) return;
    const next = member.permissions.includes(area) ? member.permissions.filter(a => a !== area) : [...member.permissions, area];
    const apply = (permissions: TeamArea[]) => setData(prev => ({
      ...prev,
      members: prev.members.map(m => m.userId === member.userId ? { ...m, permissions } : m),
    }));
    apply(next);
    try {
      await SharingService.setPermissions(teamId, member.userId, next);
    } catch {
      apply(member.permissions);
      toast.error(t('sharing.actionFailed'));
    }
  };

  const formatDay = (iso: string) => new Date(iso).toLocaleDateString(i18n.language, { day: '2-digit', month: '2-digit', year: 'numeric' });

  return (
    <>
      <Modal
        isOpen={isOpen}
        onClose={onClose}
        title={t('sharing.membersTitle', { team: activeTeam?.name })}
        icon={<Users size={20} />}
        footer={
          <div className="flex gap-3 w-full">
            {!isOwner && (
              <Button variant="danger" icon={<LogOut size={16} />} onClick={() => setLeaving(true)} className="flex-1">{t('sharing.leaveTeam')}</Button>
            )}
            <Button variant="ghost" onClick={onClose} className="flex-1">{t('common.close')}</Button>
          </div>
        }
      >
        <div className="space-y-6">
          <ul className="divide-y divide-border rounded-xl border border-border">
            {data.members.map(m => (
              <li key={m.userId} className="px-4 py-3 space-y-2">
                <div className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-foreground truncate">{m.name}</p>
                  {m.email && <p className="text-xs text-muted truncate">{m.email}</p>}
                </div>
                <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider border ${m.role === 'owner' ? 'bg-primary/10 text-primary border-primary/20' : 'bg-surface-hover text-muted border-border'}`}>
                  {m.role === 'owner' ? t('sharing.roleOwner') : t('sharing.roleMember')}
                </span>
                {isOwner && m.role === 'member' && (
                  <button onClick={() => setRemoving(m)} title={t('sharing.removeMember')} className="p-2 rounded-lg text-muted/60 hover:text-rose-500 hover:bg-rose-500/10 transition-colors">
                    <UserMinus size={16} />
                  </button>
                )}
                </div>
                {m.role === 'member' && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[10px] font-bold text-muted uppercase tracking-widest mr-1">{t('sharing.mayEdit')}</span>
                    {TEAM_AREAS.map(area => {
                      const on = m.permissions.includes(area);
                      return (
                        <button
                          key={area}
                          type="button"
                          aria-pressed={on}
                          disabled={!isOwner}
                          onClick={() => toggleArea(m, area)}
                          className={`px-2 py-1 rounded-lg text-[11px] font-semibold border transition-colors disabled:cursor-default ${on ? 'bg-primary text-white border-primary' : 'border-border text-muted enabled:hover:text-foreground enabled:hover:bg-surface-hover'}`}
                        >
                          {t(`sharing.areas.${area}`)}
                        </button>
                      );
                    })}
                  </div>
                )}
              </li>
            ))}
          </ul>

          {isOwner && (
            <div className="space-y-3">
              <p className="text-[11px] font-bold text-muted uppercase tracking-widest ml-1">{t('sharing.inviteTitle')}</p>
              <div className="flex items-end gap-2">
                <div className="flex-1">
                  <Input
                    required
                    label={t('sharing.emailPlaceholder')}
                    type="email"
                    icon={<Mail size={16} />}
                    placeholder={t('sharing.emailPlaceholder')}
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') invite(); }}
                  />
                </div>
                <Button onClick={invite} isLoading={sending} disabled={!email.trim()}>{t('sharing.inviteBtn')}</Button>
              </div>
              <p className="text-xs text-muted ml-1">{t('sharing.inviteHint')}</p>
              {data.invites.length > 0 && (
                <ul className="space-y-2">
                  {data.invites.map(i => (
                    <li key={i.id} className="flex items-center gap-3 px-4 py-2.5 rounded-xl bg-surface-hover border border-border">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm text-foreground truncate">{i.email}</p>
                        <p className="text-[11px] text-muted">{t('sharing.pendingUntil', { date: formatDay(i.expiresAt) })}</p>
                      </div>
                      <button onClick={() => cancelInvite(i.id)} title={t('sharing.cancelInvite')} className="p-1.5 rounded-lg text-muted/60 hover:text-rose-500 hover:bg-rose-500/10 transition-colors">
                        <X size={15} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </Modal>

      <ConfirmDialog
        isOpen={!!removing}
        title={t('sharing.removeMember')}
        message={t('sharing.removeConfirm', { name: removing?.name })}
        confirmLabel={t('sharing.removeMember')}
        onConfirm={() => { if (removing) remove(removing); setRemoving(null); }}
        onCancel={() => setRemoving(null)}
      />
      <ConfirmDialog
        isOpen={leaving}
        title={t('sharing.leaveTeam')}
        message={t('sharing.leaveConfirm', { team: activeTeam?.name })}
        confirmLabel={t('sharing.leaveTeam')}
        onConfirm={() => { setLeaving(false); leave(); }}
        onCancel={() => setLeaving(false)}
      />
    </>
  );
}

