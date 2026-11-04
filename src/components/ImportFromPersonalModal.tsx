import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Download, Search } from 'lucide-react';
import { toast } from 'sonner';
import { Modal } from './ui/Modal';
import { Button } from './ui/Button';
import { ExerciseService, LibraryService } from '../services';
import type { LibraryBundle, LibraryKind } from '../services/library-service';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  kind: LibraryKind;
  teamId: string;
  // Personal items already copied into the team are left out of the list
  teamItems: { copiedFromId?: string | null }[];
  onImported: (bundle: LibraryBundle) => void;
}

const loadPersonal = (kind: LibraryKind): Promise<{ id: string; name: string }[]> => {
  switch (kind) {
    case 'exercise': return ExerciseService.getAll();
    case 'basic': return LibraryService.getBasics();
    case 'principle': return LibraryService.getPrinciples();
    case 'tactic': return LibraryService.getTactics();
  }
};

export function ImportFromPersonalModal({ isOpen, onClose, kind, teamId, teamItems, onImported }: Props) {
  const { t } = useTranslation();
  const [items, setItems] = useState<{ id: string; name: string }[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setPicked([]);
    setSearch('');
    loadPersonal(kind).then(setItems).catch(() => toast.error(t('libraries.fromPersonalFailed')));
  }, [isOpen, kind, t]);

  const copied = new Set(teamItems.map(i => i.copiedFromId).filter(Boolean));
  const available = items.filter(i => !copied.has(i.id));
  const shown = available.filter(i => i.name.toLowerCase().includes(search.toLowerCase()));
  const toggle = (id: string) => setPicked(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));

  const submit = async () => {
    setBusy(true);
    try {
      const bundle = await LibraryService.importToTeam(teamId, { [kind]: picked });
      onImported(bundle);
      toast.success(t('libraries.fromPersonalDone', { count: picked.length }));
      onClose();
    } catch {
      toast.error(t('libraries.fromPersonalFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={t('libraries.fromPersonalTitle')}
      icon={<Download size={20} />}
      maxWidth="max-w-lg"
      footer={
        <div className="flex gap-3">
          <Button variant="ghost" onClick={onClose} className="flex-1">{t('common.cancel')}</Button>
          <Button onClick={submit} disabled={!picked.length || busy} className="flex-1">
            {t('libraries.fromPersonalConfirm', { count: picked.length })}
          </Button>
        </div>
      }
    >
      <p className="text-sm text-muted mb-4">{t('libraries.fromPersonalHint')}</p>
      {available.length === 0 ? (
        <p className="text-sm text-muted italic text-center py-8">{t('libraries.fromPersonalEmpty')}</p>
      ) : (
        <>
          <div className="flex items-center gap-2 mb-3 px-3 py-2 rounded-xl bg-surface-hover border border-border">
            <Search size={14} className="text-muted" />
            <input className="bg-transparent outline-none text-sm w-full text-foreground placeholder:text-muted/60" placeholder={`${t('common.search')}...`} value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          <div className="max-h-80 overflow-y-auto custom-scrollbar space-y-1">
            {shown.map(item => {
              const on = picked.includes(item.id);
              return (
                <button key={item.id} type="button" onClick={() => toggle(item.id)} aria-pressed={on}
                  className={`w-full flex items-center gap-3 p-2.5 rounded-lg text-left text-sm transition-colors ${on ? 'bg-primary/10 text-foreground' : 'hover:bg-surface-hover text-foreground/80'}`}>
                  <span className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${on ? 'bg-primary border-primary text-white' : 'border-border'}`}>
                    {on && <Check size={12} />}
                  </span>
                  <span className="truncate">{item.name}</span>
                </button>
              );
            })}
          </div>
        </>
      )}
    </Modal>
  );
}
