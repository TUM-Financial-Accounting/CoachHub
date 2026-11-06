import { useTranslation } from 'react-i18next';
import { Users } from 'lucide-react';

interface Props {
  showPersonal: boolean;
  setShowPersonal: (show: boolean) => void;
  teamName?: string;
  readOnly?: boolean;
}

// Adds the coach's personal items to a team library page. Without a team there is nothing to toggle.
export function LibraryScopeBar({ showPersonal, setShowPersonal, teamName, readOnly }: Props) {
  const { t } = useTranslation();
  if (!teamName) return null;

  return (
    <div className="flex flex-wrap items-center gap-3 flex-shrink-0 w-fit cursor-pointer select-none">
      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold bg-primary/10 text-primary border border-primary/20">
        <Users size={13} />{t('libraries.teamLibraryOf', { team: teamName })}
      </span>
      {!readOnly && <span className="flex items-center gap-3">
      <button
        type="button"
        role="switch"
        aria-checked={showPersonal}
        onClick={() => setShowPersonal(!showPersonal)}
        className={`relative w-9 h-5 rounded-full transition-colors ${showPersonal ? 'bg-primary' : 'bg-surface-hover border border-border'}`}
      >
        <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all ${showPersonal ? 'left-[18px]' : 'left-0.5'}`} />
      </button>
      <span className="text-sm font-medium text-foreground" onClick={() => setShowPersonal(!showPersonal)}>{t('libraries.showPersonal')}</span>
      </span>}
    </div>
  );
}

// Marks a personal item listed inside a team library.
export function PersonalBadge() {
  const { t } = useTranslation();
  return (
    <span className="inline-flex px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider bg-violet-500/10 text-violet-500 border border-violet-500/20 shrink-0">
      {t('libraries.personalBadge')}
    </span>
  );
}
