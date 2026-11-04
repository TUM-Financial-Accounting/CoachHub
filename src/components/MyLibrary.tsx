import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BookOpen, Clipboard, Library, Lightbulb, Trophy } from 'lucide-react';
import ExercisesLibrary from './ExercisesLibrary';
import BasicsLibrary from './BasicsLibrary';
import PrinciplesLibrary from './PrinciplesLibrary';
import TacticsLibrary from './TacticsLibrary';

type Tab = 'exercises' | 'basics' | 'principles' | 'tactics';

const TABS: { id: Tab; labelKey: 'nav.exercises' | 'nav.basics' | 'nav.principles' | 'nav.tactics'; icon: React.ElementType }[] = [
  { id: 'exercises', labelKey: 'nav.exercises', icon: Clipboard },
  { id: 'basics', labelKey: 'nav.basics', icon: BookOpen },
  { id: 'principles', labelKey: 'nav.principles', icon: Lightbulb },
  { id: 'tactics', labelKey: 'nav.tactics', icon: Trophy },
];

// The coach's own library, apart from any team. The tabs reuse the library pages in their personal mode.
export default function MyLibrary() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>('exercises');

  return (
    <div className="h-full w-full flex flex-col min-h-0">
      <div className="flex-shrink-0 w-full max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-8 pt-4 sm:pt-6 lg:pt-8 flex flex-col gap-4">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-xl bg-violet-500/10 text-violet-500"><Library size={20} /></div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-foreground">{t('nav.myLibrary')}</h1>
            <p className="text-sm text-muted mt-0.5">{t('libraries.myLibraryHint')}</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-1 p-1 rounded-xl bg-surface-hover border border-border w-fit" role="tablist">
          {TABS.map(({ id, labelKey, icon: Icon }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm font-semibold transition-colors ${tab === id ? 'bg-surface text-foreground shadow-sm' : 'text-muted hover:text-foreground'}`}
            >
              <Icon size={15} />{t(labelKey)}
            </button>
          ))}
        </div>
      </div>
      <div className="flex-1 min-h-0">
        {tab === 'exercises' && <ExercisesLibrary personalOnly />}
        {tab === 'basics' && <BasicsLibrary personalOnly />}
        {tab === 'principles' && <PrinciplesLibrary personalOnly />}
        {tab === 'tactics' && <TacticsLibrary personalOnly />}
      </div>
    </div>
  );
}
