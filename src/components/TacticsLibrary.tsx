import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Search, Plus, Edit2, Trash2, BookOpen, ChevronRight, Share2, Copy } from 'lucide-react';
import { toast } from 'sonner';
import { AnimatePresence, motion } from 'framer-motion';

import { Button } from "./ui/Button";
import { Input } from "./ui/Input";
import { Select } from "./ui/Select";
import { Modal } from "./ui/Modal";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { PlaybookManagementModal } from "./PlaybookManagementModal";
import { LibraryScopeBar, PersonalBadge } from "./LibraryScopeBar";
import { useLibraryScope } from '../lib/useLibraryScope';
import { usePersonalExtras } from '../lib/usePersonalExtras';
import CustomFormationModal from "./CustomFormationModal";

import { Tactic, CustomFormation } from '../types/models';
import { LibraryService, FormationService } from '../services';
import { uuid } from '../lib/uuid';
import { ALL_FORMATIONS } from '../lib/formations';
import { LastEdited } from './LastEdited';

// personalOnly: rendered inside "Meine Bibliothek", showing only the coach's own items
export default function TacticsLibrary({ personalOnly = false }: { personalOnly?: boolean } = {}) {
  const { t } = useTranslation();
  const { team, teamId, readOnly, showPersonal, setShowPersonal, targetTeam } = useLibraryScope(personalOnly);
  const addToTarget = (id: string) => {
      if (!targetTeam) return;
      LibraryService.importToTeam(targetTeam.id, { tactic: [id] })
          .then(() => toast.success(t('libraries.addedToTeam', { team: targetTeam.name })))
          .catch(() => toast.error(t('libraries.fromPersonalFailed')));
  };
  const copyToPersonal = (id: string) => LibraryService.copyToPersonal({ tactic: [id] })
    .then(() => toast.success(t('libraries.copiedToPersonal')))
    .catch(() => toast.error(t('libraries.copyToPersonalFailed')));
  const [tactics, setTactics] = useState<Tactic[]>([]);
  const personal = usePersonalExtras('tactic', teamId, showPersonal, tactics);
  const addToTeam = (id: string) => personal.addToTeam(id)
    .then(b => {
      setTactics(prev => [...prev, ...b.tactics.filter(x => !prev.some(p => p.id === x.id))]);
      setSelectedId(b.tactics[0]?.id ?? null);
      toast.success(t('libraries.fromPersonalDone', { count: 1 }));
    })
    .catch(() => toast.error(t('libraries.fromPersonalFailed')));
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeFormation, setActiveFormation] = useState<string>('All');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showPlaybookModal, setShowPlaybookModal] = useState(false);
  const [showCustomFormationModal, setShowCustomFormationModal] = useState(false);
  const [customFormations, setCustomFormations] = useState<CustomFormation[]>([]);
  const [isEditing, setIsEditing] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [formData, setFormData] = useState({ id: '', name: '', formation: '4-3-3', description: '', suggestedDrills: '' });

  const fetchTactics = () => {
    LibraryService.getTactics(teamId)
        .then(dbItems => {
            setTactics(dbItems);
            setSelectedId(prev => (dbItems.some(i => i.id === prev) ? prev : dbItems[0]?.id ?? null));
        })
        .catch(() => toast.error(t('libraries.tacticSaveFailed')));
  };

  useEffect(() => {
    fetchTactics();
    // A team's tactics use its owner's formations, also when a co-coach edits them.
    FormationService.getAll(teamId).then(setCustomFormations).catch(() => {});
  }, [teamId]);

  const handleCustomFormationCreated = (formation: CustomFormation) => {
    setCustomFormations(prev => [...prev, formation]);
    setFormData(prev => ({ ...prev, formation: formation.name }));
    setShowCustomFormationModal(false);
  };

  const handleSave = async () => {
    if (!formData.name) return toast.error(t('libraries.tacticNameRequired'));
    // Optimistic save. Client mints the id for new tactics so the row React
    // renders never has its key change after the server responds.
    const finalId = isEditing && formData.id ? formData.id : uuid();
    const tacticToSave: Tactic = {
      id: finalId,
      name: formData.name,
      formation: formData.formation,
      description: formData.description,
      suggestedDrills: formData.suggestedDrills,
      isCustom: true,
    };

    const tacticsBefore = tactics;
    const selectedBefore = selectedId;
    if (isEditing && formData.id) {
      setTactics(prev => prev.map(t => t.id === finalId ? tacticToSave : t));
      personal.saved(tacticToSave);
    } else {
      setTactics(prev => [...prev, tacticToSave]);
      setSelectedId(finalId);
    }
    toast.success(isEditing ? t('libraries.tacticUpdated') : t('libraries.tacticCreated'));
    closeModal();

    try {
      if (isEditing && formData.id) {
        await LibraryService.updateTactic(formData.id, tacticToSave);
      } else {
        await LibraryService.createTactic(tacticToSave, teamId);
      }
    } catch {
      setTactics(tacticsBefore);
      setSelectedId(selectedBefore);
      toast.error(t('libraries.tacticSaveFailed'));
    }
  };

  const handleDelete = async (id: string) => {
    personal.deleted(id);
    // Optimistic delete. Restore the snapshot if the API call fails.
    const tacticsBefore = tactics;
    const selectedBefore = selectedId;
    setTactics(prev => {
      const next = prev.filter(t => t.id !== id);
      if (selectedId === id) setSelectedId(next[0]?.id ?? null);
      return next;
    });
    toast.success(t('libraries.tacticDeleted'));
    try {
      await LibraryService.deleteTactic(id);
    } catch {
      setTactics(tacticsBefore);
      setSelectedId(selectedBefore);
      toast.error(t('libraries.tacticDeleteFailed'));
    }
  };

  const closeModal = () => { setShowCreateModal(false); setIsEditing(false); setFormData({ id: '', name: '', formation: '4-3-3', description: '', suggestedDrills: '' }); };
  const openEdit = (t: Tactic) => { setFormData({ id: t.id, name: t.name, formation: t.formation, description: t.description, suggestedDrills: t.suggestedDrills || '' }); setIsEditing(true); setShowCreateModal(true); };

  // Derived data
  const usedFormations = ALL_FORMATIONS.filter(f => tactics.some(t => t.formation === f));
  const filtered = [...tactics, ...personal.extras].filter(t => {
    const matchFormation = activeFormation === 'All' || t.formation === activeFormation;
    const matchSearch = t.name.toLowerCase().includes(searchQuery.toLowerCase());
    return matchFormation && matchSearch;
  });
  const selected = [...tactics, ...personal.extras].find(t => t.id === selectedId) ?? filtered[0] ?? null;

  return (
    <div className="h-full w-full flex flex-col p-4 sm:p-6 lg:p-8 max-w-[1600px] mx-auto gap-6 overflow-y-auto lg:overflow-hidden">

      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 flex-shrink-0">
        <div className="flex items-center gap-3">
          <div className="w-1 h-10 rounded-full bg-emerald-500 flex-shrink-0" />
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-foreground">{t('page.tacticsTitle')}</h1>
            <p className="text-sm text-muted mt-0.5">
              {t('libraries.tacticCount', { count: tactics.length })}
              {usedFormations.length > 0 && <> &middot; {t('libraries.formationCount', { count: usedFormations.length })}</>}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          {!teamId && <Button variant="secondary" onClick={() => setShowPlaybookModal(true)} icon={<Share2 size={18} />}>{t('libraries.managePlaybook')}</Button>}
          {!readOnly && <Button onClick={() => setShowCreateModal(true)} icon={<Plus size={18} />}>{t('libraries.addTactic')}</Button>}
        </div>
      </div>

      {/* Formation Filter Tabs */}
      <div className="flex flex-wrap gap-2">
        <button
          onClick={() => setActiveFormation('All')}
          className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-all ${
            activeFormation === 'All'
              ? 'bg-surface-hover border-border text-foreground shadow-sm'
              : 'bg-transparent border-border text-muted hover:text-foreground hover:bg-surface-hover'
          }`}
        >
          {t('common.all')} <span className="ml-1 opacity-60">{tactics.length}</span>
        </button>
        {usedFormations.map(f => {
          const count = tactics.filter(t => t.formation === f).length;
          const isActive = activeFormation === f;
          return (
            <button
              key={f}
              onClick={() => setActiveFormation(f)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-all ${
                isActive
                  ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-400'
                  : 'bg-transparent border-white/10 text-slate-500 hover:border-emerald-500/30 hover:text-emerald-400'
              }`}
            >
              <span className="flex items-center gap-1.5">
                <span className={`w-1.5 h-1.5 rounded-full bg-emerald-500 ${isActive ? 'opacity-100' : 'opacity-30'}`} />
                {f}
                <span className="opacity-60">{count}</span>
              </span>
            </button>
          );
        })}
      </div>

      <LibraryScopeBar showPersonal={showPersonal} setShowPersonal={setShowPersonal} teamName={team?.name} readOnly={readOnly} />

      {/* Master / Detail */}
      <div className="grid grid-cols-12 gap-6 lg:flex-1 lg:min-h-0 lg:grid-rows-[minmax(0,1fr)]">

        {/* LEFT: List */}
        <div className="col-span-12 lg:col-span-4 flex flex-col gap-3 lg:min-h-0">
          <div className="flex-shrink-0">
            <Input icon={<Search size={15} />} placeholder={t('libraries.searchTactics')} value={searchQuery} onChange={e => setSearchQuery(e.target.value)} />
          </div>

          <div className="space-y-2 lg:overflow-y-auto custom-scrollbar pr-1 lg:flex-1 lg:min-h-0">
            <AnimatePresence>
              {filtered.length === 0 && (
                <div className="text-center py-16 text-muted">
                  <BookOpen size={32} className="mx-auto mb-3 opacity-30" />
                  <p className="text-sm">{t('libraries.noTacticsFound')}</p>
                </div>
              )}
              {filtered.map(t => {
                const isSelected = selectedId === t.id;
                return (
                  <motion.div
                    key={t.id}
                    exit={{ opacity: 0, scale: 0.97 }}
                    onClick={() => setSelectedId(t.id)}
                    className={`group relative rounded-xl border cursor-pointer transition-all p-4 ${
                      isSelected
                        ? 'bg-emerald-500/10 border-emerald-500/30'
                        : 'bg-surface-hover/40 border-border hover:border-border hover:bg-surface-hover/70'
                    }`}
                  >
                    <div className={`absolute left-0 top-3 bottom-3 w-0.5 rounded-full bg-emerald-500 ${
                      isSelected ? 'opacity-100' : 'opacity-20 group-hover:opacity-50'
                    } transition-opacity`} />
                    <div className="pl-3 flex items-start justify-between gap-2">
                      <div className="flex-1 min-w-0">
                        <p className={`text-sm font-bold truncate text-foreground`}>{t.name}</p>
                        {personal.isPersonal(t.id) && <div className="mt-1"><PersonalBadge /></div>}
                        <span className="text-[10px] font-bold uppercase tracking-widest mt-1 inline-block text-emerald-400">{t.formation}</span>
                        {t.description && <p className="text-xs text-muted mt-1 line-clamp-2 leading-relaxed">{t.description}</p>}
                      </div>
                      <div className="flex flex-col items-end gap-1 shrink-0">
                        {isSelected && <ChevronRight size={14} className="text-emerald-400 mt-0.5" />}
                        {t.isCustom && !readOnly && (
                          <div className="flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity mt-1">
                            <button
                              onClick={e => { e.stopPropagation(); openEdit(t); }}
                              className="p-1.5 rounded-lg bg-surface-raised hover:bg-surface-hover text-muted hover:text-foreground border border-border transition-colors"
                            ><Edit2 size={11} /></button>
                            <button
                              onClick={e => { e.stopPropagation(); setConfirmDeleteId(t.id); }}
                              className="p-1.5 rounded-lg bg-surface-raised hover:bg-rose-900/60 text-muted hover:text-rose-400 border border-border transition-colors"
                            ><Trash2 size={11} /></button>
                          </div>
                        )}
                      </div>
                    </div>
                  </motion.div>
                );
              })}
            </AnimatePresence>
          </div>
        </div>

        {/* RIGHT: Detail Panel */}
        <div className="col-span-12 lg:col-span-8 lg:h-full lg:overflow-hidden">
          {selected ? (
            <motion.div
              key={selected.id}
              initial={{ opacity: 0, x: 12 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.2 }}
              className="h-full rounded-2xl border border-emerald-500/20 bg-surface/40 overflow-y-auto custom-scrollbar flex flex-col"
            >
              {/* Detail Header */}
              <div className="p-6 border-b border-emerald-500/20 bg-emerald-500/5">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <span className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest px-2.5 py-1 rounded-md border mb-3 bg-emerald-500/10 border-emerald-500/20 text-emerald-300">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                      {selected.formation}
                    </span>
                    <h2 className="text-2xl font-bold text-foreground tracking-tight">{selected.name}</h2>
                    {selected.teamId && <LastEdited updatedBy={selected.updatedBy} updatedAt={selected.updatedAt} className="mt-1" />}
                  </div>
                  {selected.isCustom && (
                    <div className="flex gap-2 shrink-0">
                      {personal.isPersonal(selected.id) && (
                        <button
                          onClick={() => addToTeam(selected.id)}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary/10 hover:bg-primary/20 text-primary text-xs font-bold border border-primary/20 transition-colors"
                        ><Plus size={12} /> {t('libraries.addToTeam')}</button>
                      )}
                      {targetTeam && (
                        <button
                          onClick={() => addToTarget(selected.id)}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary/10 hover:bg-primary/20 text-primary text-xs font-bold border border-primary/20 transition-colors"
                        ><Plus size={12} /> {t('libraries.addToNamedTeam', { team: targetTeam.name })}</button>
                      )}
                      {teamId && !personal.isPersonal(selected.id) && (
                        <button
                          onClick={() => copyToPersonal(selected.id)}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-hover hover:bg-surface text-muted hover:text-foreground text-xs font-bold border border-border transition-colors"
                        ><Copy size={12} /> {t('libraries.copyToPersonal')}</button>
                      )}
                      {!readOnly && <><button
                        onClick={() => openEdit(selected)}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-hover hover:bg-surface text-muted hover:text-foreground text-xs font-bold border border-border transition-colors"
                      ><Edit2 size={12} /> {t('common.edit')}</button>
                      <button
                        onClick={() => setConfirmDeleteId(selected.id)}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-hover hover:bg-rose-900/50 text-muted hover:text-rose-400 text-xs font-bold border border-border transition-colors"
                      ><Trash2 size={12} /> {t('common.delete')}</button></>}
                    </div>
                  )}
                </div>
              </div>

              <div className="p-6 space-y-6">
                {/* Formation Visualisation */}
                <div className="bg-emerald-950/30 border border-emerald-900/50 rounded-xl h-44 flex items-center justify-center relative overflow-hidden">
                  <div className="absolute inset-4 border border-emerald-500/10 rounded" />
                  <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-32 h-32 border border-emerald-500/10 rounded-full" />
                  <div className="absolute top-0 bottom-0 left-1/2 border-l border-emerald-500/10" />
                  <div className="text-center z-10">
                    <span className="text-5xl font-bold text-emerald-400 block tracking-tighter drop-shadow-[0_0_20px_rgba(16,185,129,0.4)]">{selected.formation}</span>
                    <span className="text-[10px] uppercase text-emerald-500/60 tracking-[0.2em] font-bold mt-2 block">{t('libraries.formationLabel')}</span>
                  </div>
                </div>

                {selected.description && (
                  <div>
                    <h4 className="text-[10px] uppercase tracking-widest text-slate-500 font-bold mb-2">{t('common.description')}</h4>
                    <p className="text-slate-300 text-sm leading-relaxed">{selected.description}</p>
                  </div>
                )}

                {selected.suggestedDrills && (
                  <div className="bg-orange-500/5 border border-orange-500/15 rounded-xl p-4">
                    <h4 className="text-orange-400 text-[10px] uppercase font-bold tracking-widest mb-3 flex items-center gap-2">
                      <span className="w-1.5 h-1.5 rounded-full bg-orange-500" /> {t('libraries.suggestedDrillsLabel')}
                    </h4>
                    <ul className="space-y-2">
                      {selected.suggestedDrills.split('\n').filter(d => d.trim()).map((drill, i) => (
                        <li key={i} className="flex items-start gap-3 text-slate-300 text-sm">
                          <span className="w-1.5 h-1.5 rounded-full shrink-0 mt-1.5 bg-orange-500 shadow-[0_0_8px_rgba(249,115,22,0.4)]" />
                          <span className="leading-relaxed">{drill}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </motion.div>
          ) : (
            <div className="lg:h-full min-h-[400px] rounded-2xl border border-border bg-surface-hover/20 flex flex-col items-center justify-center text-dimmed">
              <BookOpen size={40} className="mb-3 opacity-30" />
              <p className="text-sm font-medium">{t('libraries.selectTacticToView')}</p>
            </div>
          )}
        </div>
      </div>

      <Modal isOpen={showCreateModal} onClose={closeModal} title={isEditing ? t('libraries.editTactic') : t('libraries.newTactic')}
        footer={<div className="flex gap-3"><Button variant="ghost" onClick={closeModal} className="flex-1">{t('common.cancel')}</Button><Button onClick={handleSave} className="flex-1 bg-green-600 hover:bg-green-500 shadow-lg shadow-green-500/20">{t('common.save')}</Button></div>}>
        <div className="space-y-6">
            <Input required label={t('common.name')} value={formData.name} onChange={e => setFormData({...formData, name: e.target.value})} placeholder={t('libraries.tacticNamePlaceholder')} />
            <div className="space-y-2">
              <Select
                label={t('libraries.formationLabel')}
                value={formData.formation}
                onChange={val => setFormData({...formData, formation: val as string})}
                options={[
                  ...ALL_FORMATIONS.map(f => ({ label: f, value: f })),
                  ...customFormations.map(f => ({ label: t('libraries.customFormationLabel', { name: f.name }), value: f.name })),
                ]}
              />
              {(!team || team.isOwner) && <button
                type="button"
                onClick={() => setShowCustomFormationModal(true)}
                className="w-full flex items-center justify-center gap-2 py-2 rounded-xl bg-blue-600/10 hover:bg-blue-600/20 text-blue-400 text-xs font-bold transition-all border border-blue-500/30"
              >
                <Plus size={14} />
                {t('libraries.customFormation')}
              </button>}
            </div>
            <div className="space-y-2"><label className="text-[11px] font-bold text-muted uppercase tracking-widest ml-1">{t('common.description')}</label>
            <textarea className="w-full bg-surface-hover border border-border text-foreground rounded-xl px-4 py-3.5 text-sm outline-none placeholder:text-muted focus:bg-surface focus:border-primary/50 focus:ring-4 focus:ring-primary/10 hover:border-border resize-none h-24 custom-scrollbar transition-all" value={formData.description} onChange={e => setFormData({...formData, description: e.target.value})} /></div>
            <div className="space-y-2"><label className="text-[11px] font-bold text-orange-400 uppercase tracking-widest ml-1">{t('libraries.suggestedDrills')}</label>
            <textarea className="w-full bg-surface-hover border border-border text-foreground rounded-xl px-4 py-3.5 text-sm outline-none placeholder:text-muted focus:bg-surface focus:border-orange-500/50 focus:ring-4 focus:ring-orange-500/10 hover:border-border resize-none h-20 custom-scrollbar transition-all" value={formData.suggestedDrills} onChange={e => setFormData({...formData, suggestedDrills: e.target.value})} placeholder={t('libraries.suggestedDrillsPlaceholder')} /></div>
        </div>
      </Modal>

      <CustomFormationModal
        isOpen={showCustomFormationModal}
        onClose={() => setShowCustomFormationModal(false)}
        onSuccess={handleCustomFormationCreated}
      />

      <ConfirmDialog
        isOpen={confirmDeleteId !== null}
        title={t('libraries.deleteTacticTitle')}
        message={t('libraries.deleteTacticMsg')}
        confirmLabel={t('common.delete')}
        onConfirm={() => { if (confirmDeleteId) handleDelete(confirmDeleteId); setConfirmDeleteId(null); }}
        onCancel={() => setConfirmDeleteId(null)}
      />

      <PlaybookManagementModal 
          isOpen={showPlaybookModal} 
          onClose={() => setShowPlaybookModal(false)}
          onImportSuccess={fetchTactics}
      />
    </div>
  );
}