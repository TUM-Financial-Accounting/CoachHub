import React, { useId, useState } from 'react';
import { RequiredMark } from './ui/RequiredMark';
import { motion, AnimatePresence } from 'framer-motion';
import { X, Users, Save, Loader2 } from 'lucide-react';
import { TeamService, SeasonService } from '../services';
import { useTeam } from '../contexts/TeamContext';
import { useSeason } from '../contexts/SeasonContext';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';

interface TeamFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

export default function TeamFormModal({ isOpen, onClose, onSuccess }: TeamFormModalProps) {
  const { t } = useTranslation();
  const fieldId = useId();
  const { refreshTeams, teams: allTeams } = useTeam();
  const { seasons, activeSeason, refreshSeasons, setActiveSeasonId } = useSeason();
  const [loading, setLoading] = useState(false);
  const [mode, setMode] = useState<'create' | 'clone'>('create');
  const [formData, setFormData] = useState({ name: '' });
  // A shared team's season belongs to another coach; new teams go into one of the coach's own.
  const ownActiveSeason = activeSeason && seasons.some(s => s.id === activeSeason.id) ? activeSeason : null;
  const [selectedSeasonId, setSelectedSeasonId] = useState<string>(ownActiveSeason?.id || (seasons[0]?.id || 'NEW_SEASON'));
  const [newSeasonName, setNewSeasonName] = useState('');
  const [sourceTeamId, setSourceTeamId] = useState<string>('');
  const [availableTeamsForCloning, setAvailableTeamsForCloning] = useState<any[]>([]);

  // Fetch all teams for cloning when entering clone mode
  React.useEffect(() => {
    if (mode === 'clone' && isOpen) {
      TeamService.getAll().then(setAvailableTeamsForCloning).catch(console.error);
    }
  }, [mode, isOpen]);

  // Sync selected season when modal opens
  React.useEffect(() => {
    if (isOpen) {
      if (ownActiveSeason) {
        setSelectedSeasonId(ownActiveSeason.id);
      } else if (seasons.length > 0) {
        setSelectedSeasonId(seasons[0].id);
      } else {
        setSelectedSeasonId('NEW_SEASON');
      }
    }
  }, [isOpen, ownActiveSeason, seasons]);

  const isCreatingNewSeason = selectedSeasonId === 'NEW_SEASON';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    
    let targetSeasonId = selectedSeasonId;

    setLoading(true);
    try {
      if (isCreatingNewSeason) {
        if (!newSeasonName.trim()) {
          toast.error(t('modals.enterSeasonNameToast'));
          setLoading(false);
          return;
        }
        const newSeason = await SeasonService.create({ name: newSeasonName });
        await refreshSeasons();
        targetSeasonId = newSeason.id;
        setActiveSeasonId(newSeason.id);
      }

      if (!targetSeasonId) {
        toast.error(t('modals.selectSeasonToast'));
        setLoading(false);
        return;
      }

      // Check for duplicates in the target season
      const teamNameToCreate = mode === 'clone' 
        ? availableTeamsForCloning.find(team => team.id === sourceTeamId)?.name 
        : formData.name;

      const isDuplicate = allTeams.some(team => 
        team.seasonId === targetSeasonId && 
        team.name.toLowerCase() === teamNameToCreate?.toLowerCase()
      );

      if (isDuplicate) {
        toast.error(t('modals.teamExistsError', { name: teamNameToCreate }));
        setLoading(false);
        return;
      }

      if (mode === 'clone') {
        if (!sourceTeamId) {
          toast.error(t('modals.selectCloneTeamToast'));
          setLoading(false);
          return;
        }
        await TeamService.clone(sourceTeamId, targetSeasonId);
      } else {
        await TeamService.create({ ...formData, seasonId: targetSeasonId });
      }

      await refreshTeams();
      toast.success(mode === 'clone' ? t('modals.cloneTeamSuccess') : t('modals.createTeamSuccess'));
      onSuccess();
      setFormData({ name: '' });
      setNewSeasonName('');
      setSourceTeamId('');
    } catch (err: any) {
      toast.error(t('modals.processRequestFailed') + (err.message || t('common.unknownError')));
    } finally {
      setLoading(false);
    }
  };

  return (
    <AnimatePresence>
      {isOpen && (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6">
        <motion.div
           initial={{ opacity: 0 }}
           animate={{ opacity: 1 }}
           exit={{ opacity: 0 }}
           className="absolute inset-0 bg-black/60 backdrop-blur-sm"
           onClick={onClose}
        />
        <motion.div
           initial={{ opacity: 0, scale: 0.95, y: 20 }}
           animate={{ opacity: 1, scale: 1, y: 0 }}
           exit={{ opacity: 0, scale: 0.95, y: 20 }}
           className="relative w-full max-w-lg bg-surface border border-border rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
        >
          {/* Header */}
          <div className="px-6 py-4 border-b border-border flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-primary/10 text-primary rounded-xl">
                <Users size={20} />
              </div>
              <h2 className="text-xl font-bold text-foreground">{t('modals.createTeamHeader')}</h2>
            </div>
            <button
               onClick={onClose}
               className="p-2 text-muted hover:text-foreground hover:bg-surface-hover rounded-xl transition-colors"
            >
              <X size={20} />
            </button>
          </div>

          <div className="px-6 py-4 bg-surface-hover/30 border-b border-border">
            <div className="flex p-1 bg-surface border border-border rounded-xl">
              <button
                type="button"
                onClick={() => setMode('create')}
                className={`flex-1 px-4 py-2 text-xs font-bold uppercase tracking-widest rounded-lg transition-all ${
                  mode === 'create'
                    ? 'bg-primary text-white shadow-lg shadow-primary/20'
                    : 'text-muted hover:text-foreground'
                }`}
              >
                {t('modals.createNewMode')}
              </button>
              <button
                type="button"
                onClick={() => setMode('clone')}
                className={`flex-1 px-4 py-2 text-xs font-bold uppercase tracking-widest rounded-lg transition-all ${
                  mode === 'clone'
                    ? 'bg-primary text-white shadow-lg shadow-primary/20'
                    : 'text-muted hover:text-foreground'
                }`}
              >
                {t('modals.cloneExistingMode')}
              </button>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="p-6 space-y-6 overflow-y-auto flex-1 min-h-0">
            <div className="space-y-4">
              {mode === 'create' ? (
                <>
                  <div>
                    <label htmlFor={`${fieldId}-team-name`} className="block text-xs font-bold text-muted uppercase tracking-wider mb-2">
                      {t('modals.teamNameLabel')}<RequiredMark />
                    </label>
                    <input
                      id={`${fieldId}-team-name`}
                      type="text"
                      required
                      value={formData.name}
                      onChange={e => setFormData({ ...formData, name: e.target.value })}
                      placeholder={t('modals.teamNamePlaceholder')}
                      className="w-full bg-surface border border-border text-foreground rounded-xl px-4 py-3 placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent transition-all"
                    />
                  </div>

                </>
              ) : (
                <div>
                  <label htmlFor={`${fieldId}-source-team`} className="block text-xs font-bold text-muted uppercase tracking-wider mb-2">
                    {t('modals.selectTeamToCloneLabel')}<RequiredMark />
                  </label>
                  <select
                    id={`${fieldId}-source-team`}
                    required
                    value={sourceTeamId}
                    onChange={e => setSourceTeamId(e.target.value)}
                    className="w-full bg-surface border border-border text-foreground rounded-xl px-4 py-3 appearance-none focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent transition-all"
                  >
                    <option value="">{t('modals.selectTeamDefaultOption')}</option>
                    {/* Show all available teams from other seasons */}
                    {availableTeamsForCloning.map(team => (
                      <option key={team.id} value={team.id}>{team.name} ({seasons.find(s => s.id === team.seasonId)?.name || t('modals.unknownSeason')})</option>
                    ))}
                  </select>
                  <p className="mt-2 text-[10px] text-muted leading-relaxed">
                    {t('modals.cloneTeamDesc')}
                  </p>
                </div>
              )}

              <div className="pt-4 border-t border-border">
                <label htmlFor={`${fieldId}-season`} className="block text-xs font-bold text-muted uppercase tracking-wider mb-2">
                  {t('modals.targetSeasonLabel')}<RequiredMark />
                </label>
                <select
                  id={`${fieldId}-season`}
                  required
                  value={selectedSeasonId}
                  onChange={e => setSelectedSeasonId(e.target.value)}
                  className="w-full bg-surface border border-border text-foreground rounded-xl px-4 py-3 appearance-none focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent transition-all"
                >
                  {seasons.map(s => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                  <option value="NEW_SEASON">{t('modals.createNewSeasonOption')}</option>
                </select>
              </div>

              {selectedSeasonId === 'NEW_SEASON' && (
                <div className="space-y-2 mt-4">
                  <label htmlFor={`${fieldId}-season-name`} className="block text-xs font-bold text-muted uppercase tracking-wider">
                    {t('modals.newSeasonNameLabel')}<RequiredMark />
                  </label>
                  <input
                    id={`${fieldId}-season-name`}
                    type="text"
                    required
                    value={newSeasonName}
                    onChange={e => setNewSeasonName(e.target.value)}
                    placeholder={t('modals.newSeasonNamePlaceholder')}
                    className="w-full bg-surface border border-border text-foreground rounded-xl px-4 py-3 placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent transition-all"
                  />
                </div>
              )}
            </div>
          </form>
          
          <div className="px-6 py-4 border-t border-border bg-surface-hover/30 flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 text-sm font-medium text-muted hover:text-foreground hover:bg-surface-hover rounded-xl transition-colors"
            >
              {t('common.cancel')}
            </button>
            <button
              onClick={handleSubmit}
              disabled={loading || (mode === 'create' ? !formData.name : !sourceTeamId)}
              className="flex items-center gap-2 px-6 py-2.5 text-sm font-medium bg-primary hover:bg-primary-hover text-white rounded-xl transition-all disabled:opacity-50 disabled:cursor-not-allowed shadow-lg shadow-primary/25"
            >
              {loading ? <Loader2 size={18} className="animate-spin" /> : <Save size={18} />}
              <span>{mode === 'clone' ? t('modals.cloneTeamBtn') : t('modals.createTeamBtn')}</span>
            </button>
          </div>
        </motion.div>
      </div>
      )}
    </AnimatePresence>
  );
}
