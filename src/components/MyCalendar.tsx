import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { toast } from 'sonner';
import WeekCalendar, { CalendarItem as WeekItem } from './WeekCalendar';
import { SharingService } from '../services';
import { CalendarItem, Team } from '../types/models';
import { Page } from '../types/ui';
import { useTeam } from '../contexts/TeamContext';
import { useSettings } from '../contexts/SettingsContext';
import { weekStartOf } from '../lib/settings';
import { toISODate } from '../lib/dates';
import { STORAGE_KEYS } from '../lib/storageKeys';

const TEAM_COLORS = ['#06b6d4', '#f43f5e', '#8b5cf6', '#f59e0b', '#10b981', '#3b82f6', '#ec4899', '#84cc16'];
const NO_TEAM_COLOR = '#64748b';

const readHidden = (): string[] => {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEYS.calendarHiddenTeams) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

// Every training, match and event of the coach's own and shared teams, one colour per team.
export default function MyCalendar({ onNavigate }: { onNavigate: (page: Page) => void }) {
  const { t, i18n } = useTranslation();
  const { accessibleTeams, selectTeam } = useTeam();
  const { settings } = useSettings();
  const [weekStart, setWeekStart] = useState<Date>(() => weekStartOf(new Date(), settings.weekStartsOn));
  const [items, setItems] = useState<CalendarItem[]>([]);
  const [hidden, setHidden] = useState<string[]>(readHidden);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEYS.calendarHiddenTeams, JSON.stringify(hidden)); } catch { /* private mode */ }
  }, [hidden]);

  useEffect(() => {
    setWeekStart(prev => weekStartOf(prev, settings.weekStartsOn));
  }, [settings.weekStartsOn]);

  useEffect(() => {
    const end = new Date(weekStart);
    end.setDate(weekStart.getDate() + 6);
    let cancelled = false;
    SharingService.getCalendar(toISODate(weekStart), toISODate(end))
      .then(data => { if (!cancelled) setItems(data); })
      .catch(() => { if (!cancelled) toast.error(t('myCalendar.loadFailed')); });
    return () => { cancelled = true; };
  }, [weekStart, t]);

  // Stable colours: own teams first, then shared ones, in the order the server lists them.
  const teams = useMemo(() => [...accessibleTeams].sort((a, b) => Number(b.isOwner) - Number(a.isOwner)), [accessibleTeams]);
  const colorOf = (teamId?: string) => {
    const idx = teams.findIndex(team => team.id === teamId);
    return idx < 0 ? NO_TEAM_COLOR : TEAM_COLORS[idx % TEAM_COLORS.length];
  };
  const teamLabel = (team: Team) => team.seasonName ? `${team.name} · ${team.seasonName}` : team.name;

  const weekItems: WeekItem[] = items
    .filter(item => !item.teamId || !hidden.includes(item.teamId))
    .map(item => {
      const team = teams.find(x => x.id === item.teamId);
      const title = item.kind === 'match' ? t('myCalendar.matchTitle', { opponent: item.title }) : item.title || t(`myCalendar.kind.${item.kind}`);
      return {
        id: item.id,
        kind: item.kind,
        title,
        date: item.date,
        startTime: item.startTime,
        endTime: item.endTime || item.startTime,
        subtitle: team ? team.name : t('myCalendar.noTeam'),
        allDay: !item.startTime,
        color: colorOf(item.teamId),
      };
    });

  const openItem = (week: WeekItem) => {
    const item = items.find(i => i.id === week.id && i.kind === week.kind);
    const team = teams.find(x => x.id === item?.teamId);
    if (team) selectTeam(team);
    onNavigate(week.kind === 'training' ? 'session-planner' : week.kind === 'match' ? 'match' : 'calendar');
  };

  const shiftWeek = (delta: number) => setWeekStart(prev => {
    const next = new Date(prev);
    next.setDate(prev.getDate() + delta * 7);
    return next;
  });

  const weekLabel = useMemo(() => {
    const end = new Date(weekStart);
    end.setDate(weekStart.getDate() + 6);
    const sameMonth = weekStart.getMonth() === end.getMonth();
    const startStr = weekStart.toLocaleDateString(i18n.language, { day: 'numeric', month: sameMonth ? undefined : 'short' });
    const endStr = end.toLocaleDateString(i18n.language, { day: 'numeric', month: 'short', year: 'numeric' });
    return `${startStr} – ${endStr}`;
  }, [weekStart, i18n.language]);

  const toggle = (teamId: string) => setHidden(prev => prev.includes(teamId) ? prev.filter(id => id !== teamId) : [...prev, teamId]);

  return (
    <div className="h-full w-full flex flex-col p-4 sm:p-6 lg:p-8 max-w-[1600px] mx-auto gap-5 overflow-hidden">
      <div className="flex items-center gap-3 flex-shrink-0">
        <div className="w-1 h-10 rounded-full bg-violet-500 flex-shrink-0" />
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">{t('myCalendar.title')}</h1>
          <p className="text-sm text-muted mt-0.5">{t('myCalendar.subtitle')}</p>
        </div>
      </div>

      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 flex-shrink-0">
        <div className="flex items-center gap-2">
          <button onClick={() => shiftWeek(-1)} className="p-2 rounded-lg border border-border text-muted hover:text-foreground hover:bg-surface-hover transition-colors" aria-label={t('calendar.previousWeek')}>
            <ChevronLeft size={16} />
          </button>
          <button onClick={() => setWeekStart(weekStartOf(new Date(), settings.weekStartsOn))} className="px-3 py-1.5 rounded-lg border border-border text-sm font-semibold text-foreground hover:bg-surface-hover transition-colors">
            {t('calendar.today')}
          </button>
          <button onClick={() => shiftWeek(1)} className="p-2 rounded-lg border border-border text-muted hover:text-foreground hover:bg-surface-hover transition-colors" aria-label={t('calendar.nextWeek')}>
            <ChevronRight size={16} />
          </button>
          <span className="ml-2 text-sm font-bold text-foreground">{weekLabel}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {teams.map(team => {
            const off = hidden.includes(team.id);
            return (
              <button
                key={team.id}
                type="button"
                aria-pressed={!off}
                onClick={() => toggle(team.id)}
                title={team.isOwner ? undefined : t('sharing.ownerHint', { name: team.ownerName })}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-semibold transition-colors ${off ? 'border-border text-muted/60 line-through' : 'border-border text-foreground hover:bg-surface-hover'}`}
              >
                <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: off ? 'transparent' : colorOf(team.id), border: `2px solid ${colorOf(team.id)}` }} />
                {teamLabel(team)}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex-1 min-h-0">
        <WeekCalendar
          weekStart={weekStart}
          items={weekItems}
          startHour={settings.dayStartHour}
          endHour={settings.dayEndHour}
          onItemClick={openItem}
        />
      </div>
    </div>
  );
}
