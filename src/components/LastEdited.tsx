import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { History } from 'lucide-react';
import { SharingService } from '../services';
import { LastEdit, TeamMember } from '../types/models';
import { useTeam } from '../contexts/TeamContext';
import { getStoredUserEmail } from '../lib/utils';
import { onSessionClear } from '../lib/session';

// One members request per team and session; the members dialog refreshes it, a missing writer refetches once.
const membersCache = new Map<string, TeamMember[]>();
const missedWriters = new Map<string, Set<string>>();
const listeners = new Set<() => void>();
onSessionClear(() => { membersCache.clear(); missedWriters.clear(); });

export function rememberMembers(teamId: string, members: TeamMember[]) {
  membersCache.set(teamId, members);
  listeners.forEach(fn => fn());
}

function fetchMembers(teamId: string) {
  SharingService.getMembers(teamId)
    .then(data => rememberMembers(teamId, data.members))
    .catch(() => {});
}

function useTeamMembers(writerId?: string): TeamMember[] {
  const { activeTeam } = useTeam();
  const teamId = activeTeam?.id;
  const [, rerender] = useState(0);
  const members = (teamId && membersCache.get(teamId)) || null;

  useEffect(() => {
    const fn = () => rerender(n => n + 1);
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }, []);

  useEffect(() => {
    if (!teamId) return;
    if (!members) {
      fetchMembers(teamId);
      return;
    }
    // A coach who joined after the cache was filled shows up once we look again; a gone one is not retried.
    if (writerId && !members.some(m => m.userId === writerId)) {
      const missed = missedWriters.get(teamId) ?? new Set<string>();
      if (!missed.has(writerId)) {
        missed.add(writerId);
        missedWriters.set(teamId, missed);
        fetchMembers(teamId);
      }
    }
  }, [teamId, members, writerId]);

  return members ?? [];
}

// The server stores naive UTC.
const parseUtc = (value: string) => new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value}Z`);

// "Zuletzt geändert von …" — only on a team with more than one coach, where it says something.
export function LastEdited({ updatedBy, updatedAt, className = '' }: LastEdit & { className?: string }) {
  const { t, i18n } = useTranslation();
  const members = useTeamMembers(updatedBy);
  if (!updatedBy || members.length < 2) return null;
  const who = members.find(m => m.userId === updatedBy);
  // "you" by the signed-in email, not by the cached is_me flag: the cache may predate this login.
  const name = !who ? t('lastEdit.formerMember') : who.email.toLowerCase() === getStoredUserEmail() ? t('lastEdit.you') : who.name;
  const when = updatedAt
    ? parseUtc(updatedAt).toLocaleString(i18n.language, { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '';
  return (
    <p className={`flex items-center gap-1.5 text-[11px] text-muted ${className}`}>
      <History size={12} className="shrink-0" />
      {when ? t('lastEdit.byAt', { name, when }) : t('lastEdit.by', { name })}
    </p>
  );
}
