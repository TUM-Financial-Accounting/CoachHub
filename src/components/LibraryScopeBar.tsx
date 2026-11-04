import { useTranslation } from 'react-i18next';
import { Download, User, Users } from 'lucide-react';
import { Button } from './ui/Button';
import type { LibraryScope } from '../lib/useLibraryScope';

interface Props {
  scope: LibraryScope;
  setScope: (scope: LibraryScope) => void;
  teamName?: string;
  onImport?: () => void;
}

// Switches a library page between the active team's library and the personal one.
export function LibraryScopeBar({ scope, setScope, teamName, onImport }: Props) {
  const { t } = useTranslation();
  if (!teamName) return null;

  const tab = (value: LibraryScope, label: string, icon: React.ReactNode) => (
    <button
      type="button"
      onClick={() => setScope(value)}
      aria-pressed={scope === value}
      className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${scope === value ? 'bg-surface text-foreground shadow-sm' : 'text-muted hover:text-foreground'}`}
    >
      {icon}<span className="truncate max-w-[16rem]">{label}</span>
    </button>
  );

  return (
    <div className="flex flex-wrap items-center gap-3 flex-shrink-0">
      <div className="flex items-center gap-1 p-1 rounded-xl bg-surface-hover border border-border">
        {tab('team', t('libraries.scopeTeam', { team: teamName }), <Users size={13} />)}
        {tab('personal', t('libraries.scopePersonal'), <User size={13} />)}
      </div>
      {scope === 'team' && onImport && (
        <Button variant="secondary" onClick={onImport} icon={<Download size={16} />}>{t('libraries.fromPersonal')}</Button>
      )}
    </div>
  );
}
