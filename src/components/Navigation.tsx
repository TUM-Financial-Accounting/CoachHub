import { useState } from 'react';
import { Home, Users, Calendar, CalendarDays, BookOpen, Lightbulb, Trophy, Target, LogOut, Clipboard, ChevronLeft, ChevronRight, ChevronDown, Sun, Moon, Monitor, BarChart2, MessageSquare, Globe, ShieldCheck, Settings, Library, CalendarRange } from 'lucide-react';
import { Page, NavigationProps } from '../types/ui';
import { motion, AnimatePresence } from 'framer-motion';
import TeamSwitcher from './TeamSwitcher';
import SeasonSwitcher from './SeasonSwitcher';
import { useTheme } from '../contexts/ThemeContext';
import { useTranslation } from 'react-i18next';
import { getStoredUserRole } from '../lib/utils';
import { STORAGE_KEYS } from '../lib/storageKeys';
import { emitAppEvent } from '../lib/appEvents';

type NavGroupKey = 'nav.sectionPersonal' | 'nav.sectionTeam' | 'nav.sectionPlaybook' | 'nav.sectionVision' | 'nav.sectionSystem';

const NAV_GROUPS: {
  labelKey: NavGroupKey;
  items: {
    id: Page;
    labelKey: 'nav.dashboard' | 'nav.statistics' | 'nav.squadRoster' | 'nav.calendar' | 'nav.training' | 'nav.matches' | 'nav.exercises' | 'nav.basics' | 'nav.principles' | 'nav.tactics' | 'nav.visionLibrary' | 'nav.settings' | 'nav.feedback' | 'nav.admin' | 'nav.myLibrary' | 'nav.myCalendar';
    icon: React.ElementType;
    color: string;
    activeBar: string;
    activeBg: string;
    superuserOnly?: boolean;
  }[]
}[] = [
  {
    // First, so the coach's own space is easy to find and stays apart from the team below
    labelKey: 'nav.sectionPersonal',
    items: [
      { id: 'my-library',      labelKey: 'nav.myLibrary',    icon: Library,   color: 'text-violet-500',  activeBar: 'bg-violet-500',  activeBg: 'bg-violet-500/15 dark:bg-violet-500/25' },
      { id: 'my-calendar',     labelKey: 'nav.myCalendar',   icon: CalendarRange, color: 'text-violet-500', activeBar: 'bg-violet-500', activeBg: 'bg-violet-500/15 dark:bg-violet-500/25' },
    ]
  },
  {
    labelKey: 'nav.sectionTeam',
    items: [
      { id: 'dashboard',       labelKey: 'nav.dashboard',    icon: Home,      color: 'text-blue-500',    activeBar: 'bg-blue-500',    activeBg: 'bg-blue-500/15 dark:bg-blue-500/25' },
      { id: 'statistics',      labelKey: 'nav.statistics',   icon: BarChart2, color: 'text-emerald-500', activeBar: 'bg-emerald-500', activeBg: 'bg-emerald-500/15 dark:bg-emerald-500/25' },
      { id: 'team',            labelKey: 'nav.squadRoster',  icon: Users,     color: 'text-indigo-500',  activeBar: 'bg-indigo-500',  activeBg: 'bg-indigo-500/15 dark:bg-indigo-500/25' },
      { id: 'calendar',        labelKey: 'nav.calendar',     icon: CalendarDays, color: 'text-fuchsia-500', activeBar: 'bg-fuchsia-500', activeBg: 'bg-fuchsia-500/15 dark:bg-fuchsia-500/25' },
      { id: 'session-planner', labelKey: 'nav.training',     icon: Calendar,  color: 'text-cyan-500',    activeBar: 'bg-cyan-500',    activeBg: 'bg-cyan-500/15 dark:bg-cyan-500/25' },
      { id: 'match',           labelKey: 'nav.matches',      icon: Target,    color: 'text-rose-500',    activeBar: 'bg-rose-500',    activeBg: 'bg-rose-500/15 dark:bg-rose-500/25' },
    ]
  },
  {
    labelKey: 'nav.sectionPlaybook',
    items: [
      { id: 'training',        labelKey: 'nav.exercises',    icon: Clipboard, color: 'text-amber-500',   activeBar: 'bg-amber-500',   activeBg: 'bg-amber-500/15 dark:bg-amber-500/25' },
      { id: 'basics',          labelKey: 'nav.basics',       icon: BookOpen,  color: 'text-sky-500',     activeBar: 'bg-sky-500',     activeBg: 'bg-sky-500/15 dark:bg-sky-500/25' },
      { id: 'principles',      labelKey: 'nav.principles',   icon: Lightbulb, color: 'text-purple-500',  activeBar: 'bg-purple-500',  activeBg: 'bg-purple-500/15 dark:bg-purple-500/25' },
      { id: 'tactics',         labelKey: 'nav.tactics',      icon: Trophy,    color: 'text-emerald-500', activeBar: 'bg-emerald-500', activeBg: 'bg-emerald-500/15 dark:bg-emerald-500/25' },
    ]
  },
  {
    labelKey: 'nav.sectionVision',
    items: [
      { id: 'vision',          labelKey: 'nav.visionLibrary', icon: Target,    color: 'text-pink-500',    activeBar: 'bg-pink-500',    activeBg: 'bg-pink-500/15 dark:bg-pink-500/25' },
    ]
  },
  {
    labelKey: 'nav.sectionSystem',
    items: [
      { id: 'settings',        labelKey: 'nav.settings',     icon: Settings,    color: 'text-slate-400',   activeBar: 'bg-slate-400',   activeBg: 'bg-slate-500/15 dark:bg-slate-500/25' },
      { id: 'feedback',        labelKey: 'nav.feedback',     icon: MessageSquare, color: 'text-teal-500',  activeBar: 'bg-teal-500',    activeBg: 'bg-teal-500/15 dark:bg-teal-500/25' },
      { id: 'admin',           labelKey: 'nav.admin',        icon: ShieldCheck, color: 'text-violet-500',  activeBar: 'bg-violet-500',  activeBg: 'bg-violet-500/15 dark:bg-violet-500/25', superuserOnly: true },
    ]
  }
];

const GROUPS_STORAGE_KEY = STORAGE_KEYS.navCollapsedGroups;

export default function Navigation({ currentPage, onNavigate, onLogout, isMobileOpen, onMobileClose }: NavigationProps) {
  const { t, i18n } = useTranslation();
  const { theme, setTheme } = useTheme();
  const [collapsed, setCollapsed] = useState(() => {
    return localStorage.getItem(STORAGE_KEYS.sidebarCollapsed) === 'true';
  });

  const [closedGroups, setClosedGroups] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem(GROUPS_STORAGE_KEY) || '{}');
    } catch {
      return {};
    }
  });

  const toggleGroup = (key: NavGroupKey) => {
    setClosedGroups(prev => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        localStorage.setItem(GROUPS_STORAGE_KEY, JSON.stringify(next));
      } catch {
      }
      return next;
    });
  };

  // Must stay above visibleGroups, which reads it during render.
  const isSuperuser = getStoredUserRole() === 'superuser';

  const showHeaders = !collapsed || isMobileOpen;

  const visibleGroups = NAV_GROUPS
    .map(group => ({ ...group, items: group.items.filter(item => !item.superuserOnly || isSuperuser) }))
    .filter(group => group.items.length > 0);

  const toggleSidebar = () => {
    const next = !collapsed;
    setCollapsed(next);
    localStorage.setItem(STORAGE_KEYS.sidebarCollapsed, String(next));
  };

  const cycleTheme = () => {
    if (theme === 'light') setTheme('dark');
    else setTheme('light');
  };

  const cycleLanguage = () => {
    const nextLang = i18n.language.startsWith('de') ? 'en' : 'de';
    i18n.changeLanguage(nextLang);
  };

  const ThemeIcon = theme === 'system' ? Monitor : theme === 'light' ? Sun : Moon;

  return (
    <>
      {/* Mobile Backdrop */}
      <AnimatePresence>
        {isMobileOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/60 backdrop-blur-sm z-40 md:hidden"
            onClick={onMobileClose}
          />
        )}
      </AnimatePresence>

      <motion.aside
        animate={{ width: collapsed && !isMobileOpen ? 72 : 240 }}
        transition={{ type: 'spring', stiffness: 300, damping: 30 }}
        className={`fixed md:relative inset-y-0 left-0 flex flex-col h-screen bg-surface border-r border-border z-50 md:z-40 flex-shrink-0 overflow-hidden transition-transform duration-300 ease-in-out ${
          isMobileOpen ? 'translate-x-0' : '-translate-x-full md:translate-x-0'
        }`}
      >
      {/* Logo */}
      <div className="flex items-center gap-3 px-4 py-5 border-b border-border min-h-[72px]">
        <div className="flex-shrink-0 bg-primary p-2 rounded-xl shadow-lg shadow-blue-500/20 text-white">
          <Trophy className="w-5 h-5" />
        </div>
        <AnimatePresence>
          {!collapsed && (
            <motion.span
              initial={{ opacity: 0, x: -8 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -8 }}
              transition={{ duration: 0.15 }}
              className="text-base font-bold text-foreground tracking-tight whitespace-nowrap overflow-hidden"
            >
              CoachHub
            </motion.span>
          )}
        </AnimatePresence>
      </div>

      {/* Team & Season Switchers */}
      <TeamSwitcher collapsed={collapsed} />
      <SeasonSwitcher collapsed={collapsed} />

      {/* Nav Items */}
      <nav className="flex-1 flex flex-col gap-6 px-2 py-4 overflow-y-auto overflow-x-hidden custom-scrollbar">
        {visibleGroups.map((group) => {
          const isOpen = !showHeaders || !closedGroups[group.labelKey];
          return (
          // In the phone drawer the team's own pages come before the personal group
          <div key={group.labelKey} className={`flex flex-col gap-1 ${group.labelKey === 'nav.sectionTeam' ? 'max-md:order-first' : ''}`}>
            {showHeaders && (
              <button
                type="button"
                onClick={() => toggleGroup(group.labelKey)}
                aria-expanded={isOpen}
                className="flex items-center justify-between px-3 mb-1 py-0.5 rounded-lg text-muted hover:text-foreground transition-colors group/header"
              >
                <span className="text-[10px] font-bold uppercase tracking-widest leading-none">
                  {t(group.labelKey)}
                </span>
                <ChevronDown
                  size={12}
                  className={`flex-shrink-0 transition-transform duration-200 opacity-0 group-hover/header:opacity-100 ${isOpen ? '' : '-rotate-90 opacity-100'}`}
                />
              </button>
            )}
            {isOpen && group.items.map((item) => {
              const Icon = item.icon;
              const isActive = currentPage === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => {
                    onNavigate(item.id);
                    if (onMobileClose) onMobileClose();
                  }}
                  title={collapsed && !isMobileOpen ? t(item.labelKey) : undefined}
                  className={`relative flex items-center gap-3 w-full rounded-xl px-3 py-2 transition-all duration-150 group
                    ${isActive
                      ? `${item.activeBg} border border-transparent`
                      : 'hover:bg-surface-hover border border-transparent'
                    }`}
                >
                  {/* Active left bar */}
                  {isActive && (
                    <motion.div
                      layoutId="sidebar-bar"
                      className={`absolute left-0 top-0 bottom-0 my-auto w-1 h-5 rounded-r-full ${item.activeBar}`}
                      transition={{ type: 'spring', stiffness: 400, damping: 30 }}
                    />
                  )}

                  <Icon
                    className={`w-[18px] h-[18px] flex-shrink-0 transition-colors
                      ${isActive ? item.color : 'text-muted group-hover:text-foreground'}`}
                  />

                  <AnimatePresence>
                    {(!collapsed || isMobileOpen) && (
                      <motion.span
                        initial={{ opacity: 0, x: -6 }}
                        animate={{ opacity: 1, x: 0 }}
                        exit={{ opacity: 0, x: -6 }}
                        transition={{ duration: 0.12 }}
                        className={`text-sm font-medium whitespace-nowrap overflow-hidden
                          ${isActive ? 'text-foreground' : 'text-muted group-hover:text-foreground'}`}
                      >
                        {t(item.labelKey)}
                      </motion.span>
                    )}
                  </AnimatePresence>
                </button>
              );
            })}
          </div>
          );
        })}
      </nav>

      {/* ⌘K hint */}
      <AnimatePresence>
        {(!collapsed || isMobileOpen) && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.12 }}
            className="px-4 py-2"
          >
            <button
              onClick={() => {
                emitAppEvent('open-search');
                if (onMobileClose) onMobileClose();
              }}
              className="w-full flex items-center justify-between px-2.5 py-2 rounded-xl bg-surface-hover hover:bg-surface-hover/80 border border-border text-[10px] font-semibold text-muted cursor-pointer transition-colors"
            >
              <span>{t('nav.search')}</span>
              <div className="flex items-center gap-0.5">
                <kbd className="px-1 py-0.5 rounded bg-surface-raised border border-border">⌘</kbd>
                <kbd className="px-1 py-0.5 rounded bg-surface-raised border border-border">K</kbd>
              </div>
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Bottom: Theme + Language + Logout + Toggle */}
      <div className="px-2 py-3 border-t border-border space-y-1">
        {/* Switchers Row (Theme & Language side-by-side when expanded, stacked when collapsed) */}
        <div className={collapsed && !isMobileOpen ? "flex flex-col gap-1" : "flex gap-1.5"}>
          {/* Theme Toggle */}
          <button
            type="button"
            onClick={cycleTheme}
            title={collapsed && !isMobileOpen ? `Theme: ${theme}` : undefined}
            className={`flex items-center gap-3 rounded-xl px-3 py-2 text-muted hover:text-primary hover:bg-primary/10 border border-transparent transition-all duration-150 group ${
              collapsed && !isMobileOpen ? 'w-full' : 'flex-1'
            }`}
          >
            <ThemeIcon className="w-[18px] h-[18px] flex-shrink-0" />
            <AnimatePresence>
              {(!collapsed || isMobileOpen) && (
                <motion.span
                  initial={{ opacity: 0, x: -6 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -6 }}
                  transition={{ duration: 0.12 }}
                  className="text-xs font-medium whitespace-nowrap capitalize"
                >
                  {t(`theme.${theme}`)}
                </motion.span>
              )}
            </AnimatePresence>
          </button>

          {/* Language Toggle */}
          <button
            type="button"
            onClick={cycleLanguage}
            title={collapsed && !isMobileOpen ? `Language: ${i18n.language.startsWith('de') ? 'German' : 'English'}` : undefined}
            className={`flex items-center gap-3 rounded-xl px-3 py-2 text-muted hover:text-primary hover:bg-primary/10 border border-transparent transition-all duration-150 group ${
              collapsed && !isMobileOpen ? 'w-full' : 'flex-1'
            }`}
          >
            <Globe className="w-[18px] h-[18px] flex-shrink-0" />
            <AnimatePresence>
              {(!collapsed || isMobileOpen) && (
                <motion.span
                  initial={{ opacity: 0, x: -6 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -6 }}
                  transition={{ duration: 0.12 }}
                  className="text-xs font-medium whitespace-nowrap"
                >
                  {i18n.language.startsWith('de') ? 'Deutsch' : 'English'}
                </motion.span>
              )}
            </AnimatePresence>
          </button>
        </div>

        {/* Logout */}
        <button
          type="button"
          onClick={onLogout}
          title={collapsed && !isMobileOpen ? t('nav.logout') : undefined}
          className="flex items-center gap-3 w-full rounded-xl px-3 py-2 text-muted hover:text-red-500 hover:bg-red-500/10 border border-transparent transition-all duration-150 group"
        >
          <LogOut className="w-[18px] h-[18px] flex-shrink-0" />
          <AnimatePresence>
            {(!collapsed || isMobileOpen) && (
              <motion.span
                initial={{ opacity: 0, x: -6 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -6 }}
                transition={{ duration: 0.12 }}
                className="text-sm font-medium whitespace-nowrap"
              >
                {t('nav.logout')}
              </motion.span>
            )}
          </AnimatePresence>
        </button>

        {/* Collapse toggle */}
        <button
          onClick={toggleSidebar}
          title={collapsed && !isMobileOpen ? t('nav.expand') : t('nav.collapse')}
          className="hidden md:flex items-center gap-3 w-full rounded-xl px-3 py-2 text-muted/60 hover:text-muted hover:bg-surface-hover border border-transparent transition-all duration-150"
        >
          {collapsed
            ? <ChevronRight className="w-[18px] h-[18px] flex-shrink-0" />
            : <ChevronLeft className="w-[18px] h-[18px] flex-shrink-0" />
          }
          <AnimatePresence>
            {!collapsed && (
              <motion.span
                initial={{ opacity: 0, x: -6 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -6 }}
                transition={{ duration: 0.12 }}
                className="text-xs font-medium text-muted/60 whitespace-nowrap"
              >
                {t('nav.collapse')}
              </motion.span>
            )}
          </AnimatePresence>
        </button>
      </div>
    </motion.aside>
    </>
  );
}

