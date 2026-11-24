import { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Search, Edit2, Plus, Trash2, UserCog, Camera, Shield, Hash, Ruler, Weight, User, TrendingUp, Users, ChevronUp, ChevronDown, ChevronsUpDown, Check, Star, UserPlus } from 'lucide-react';
import { toast } from 'sonner';
import { motion, AnimatePresence } from 'framer-motion';

// UI Components
import { Card } from "./ui/Card";
import { Button } from "./ui/Button";
import { Input } from "./ui/Input";
import { Select } from "./ui/Select";
import { Modal } from "./ui/Modal";
import { DatePicker } from "./ui/DatePicker";
import { uploadFile } from "../lib/uploadFile";
import { PlayerRowSkeleton } from "./ui/Skeleton";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import PlayerSlideOver from "./PlayerSlideOver";
import { CENTER_PHOTO_POSITION, PlayerPhotoImage } from './PlayerPhotoImage';
import TeamMembersModal from "./TeamMembersModal";
import { Player, Team } from '../types/models';
import { Page } from '../types/ui';
import { PlayerService, TrainingService } from '../services';
import { useTeam } from '../contexts/TeamContext';
import { useSeason } from '../contexts/SeasonContext';
import { uuid } from '../lib/uuid';
import { PLAYER_POSITIONS, PLAYER_STATUSES, emptyPlayer, perfStyle, statusStyle } from '../lib/domain';
import { attendanceRates, indexAttendance } from '../lib/attendance';
import { emitAppEvent } from '../lib/appEvents';
import { useTeamAccess } from '../lib/useTeamAccess';

export default function TeamManagement({ onNavigate }: { onNavigate: (page: Page) => void }) {
    const { t } = useTranslation();
    const { activeTeam, teams } = useTeam();
    const { activeSeason } = useSeason();
    const [players, setPlayers] = useState<Player[]>([]); // Initialize empty (No Mock Data)
    const [searchQuery, setSearchQuery] = useState('');
    const [showPlayerModal, setShowPlayerModal] = useState(false);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [isUploadingPhoto, setIsUploadingPhoto] = useState(false);
    const photoUploadVersion = useRef(0);
    const [computedAttendance, setComputedAttendance] = useState<Record<string, number>>({});
    const [editingPerf, setEditingPerf] = useState<string | null>(null);
    const [perfDraft, setPerfDraft] = useState<number>(0);
    const [loading, setLoading] = useState(true);
    const [viewMode, setViewMode] = useState<'squad' | 'pool' | 'trial'>('squad');
    const [assignmentPlayer, setAssignmentPlayer] = useState<Player | null>(null);
    const [draftTeamIds, setDraftTeamIds] = useState<string[]>([]);
    const [duplicatePlayer, setDuplicatePlayer] = useState<Player | null>(null);

    type SortKey = 'jerseyNumber' | 'firstName' | 'lastName' | 'position' | 'attendance' | 'performance' | 'status' | 'teams' | 'homeClub' | 'trialRating';
    const [sortKey, setSortKey] = useState<SortKey>('jerseyNumber');
    const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
    const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
    const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
    const [selectedPlayer, setSelectedPlayer] = useState<Player | null>(null);
    const [showMembers, setShowMembers] = useState(false);
    const { can, isOwner } = useTeamAccess();
    const canEdit = can('kader');

    // The pool and trial players are the viewer's own, not the shared team's.
    useEffect(() => { if (!isOwner) setViewMode('squad'); }, [isOwner]);

    const handleSort = (key: SortKey) => {
        if (sortKey === key) {
            setSortDir(d => d === 'asc' ? 'desc' : 'asc');
        } else {
            setSortKey(key);
            setSortDir('asc');
        }
    };

    const [formData, setFormData] = useState<Player>(emptyPlayer);
    // Mirrors formData.weight as a string so the user can type a partial
    // decimal like "72." without us silently dropping the trailing dot.
    const [weightInput, setWeightInput] = useState<string>('');

    // --- Load Data ---
    const refreshData = () => {
        if (!activeTeam && viewMode === 'squad') {
            setLoading(false);
            return;
        }
        setLoading(true);

        // Fetch based on view mode
        const teamFilter = viewMode === 'squad' ? activeTeam?.id : undefined;

        PlayerService.getAll(teamFilter, activeSeason?.id)
            .then(data => {
                setPlayers(data);
            })
            .catch(() => {})
            .finally(() => setLoading(false));

        // Compute real attendance from training sessions (only if team is active)
        if (activeTeam && activeSeason) {
            Promise.all([
                TrainingService.getAll(activeTeam.id, activeSeason.id),
                TrainingService.getSeasonAttendance(activeTeam.id, activeSeason.id).catch(() => []),
            ])
                .then(([sessions, records]) => setComputedAttendance(attendanceRates(sessions, indexAttendance(records))))
                .catch(() => {});
        }
    };

    useEffect(() => {
        refreshData();
    }, [activeTeam, viewMode, activeSeason]);

    // --- Handlers ---
    const closePlayerModal = () => {
        photoUploadVersion.current += 1;
        setIsUploadingPhoto(false);
        setShowPlayerModal(false);
    };

    const handleSave = async () => {
        if (isUploadingPhoto) return;
        if (!formData.firstName || !formData.lastName) {
            toast.error(t('team.nameRequired'));
            return;
        }

        const isEditMode = !!editingId && !!formData.id;

        // Cheap, local duplicate check — uses whatever's already loaded in
        // the current view instead of refetching every player across every
        // team. Catches the common case (someone already on this squad);
        // backend will still reject a true cross-team collision if any.
        if (!isEditMode) {
            const match = players.find(p =>
                p.firstName.trim().toLowerCase() === formData.firstName.trim().toLowerCase() &&
                p.lastName.trim().toLowerCase() === formData.lastName.trim().toLowerCase()
            );
            if (match) {
                setDuplicatePlayer(match);
                return; // Stop and wait for user's decision
            }
        }

        // OPTIMISTIC UI with a client-minted UUID. The frontend picks the id
        // up front and sends it to the server; the server uses the same id,
        // so the row React renders never has its key change. No flicker, no
        // post-success re-render — just a clean roll-back if it fails.
        const finalId = isEditMode ? formData.id : uuid();
        const optimisticPlayer: Player = {
            ...formData,
            id: finalId,
            // Trial players stay unassigned until they're signed to the squad.
            teams: isEditMode
                ? (formData.teams || [])
                : (activeTeam && !formData.isTrial ? [activeTeam] : (formData.teams || [])),
        };
        const playersBefore = players;
        if (isEditMode) {
            setPlayers(prev => prev.map(p => p.id === finalId ? optimisticPlayer : p));
        } else {
            setPlayers(prev => [...prev, optimisticPlayer]);
        }
        closePlayerModal();

        try {
            if (isEditMode) {
                await PlayerService.update(formData.id, formData);
            } else {
                await PlayerService.create({ ...formData, id: finalId }, formData.isTrial ? undefined : activeTeam?.id, activeSeason?.id);
            }
            toast.success(t('team.playerSaved'));
        } catch (error) {
            // Roll back the optimistic insert/edit.
            setPlayers(playersBefore);
            toast.error(t('team.saveFailed'));
        }
    };

    const handleReusePlayer = async () => {
        if (!duplicatePlayer || !activeTeam) return;
        try {
            await handleAssignToTeam(duplicatePlayer.id);
            setDuplicatePlayer(null);
            closePlayerModal();
            // No need for a separate toast here if handleAssignToTeam already shows one,
            // but we MUST refresh because the player was likely not in the current squad list.
            refreshData(); 
        } catch (e) {
            toast.error(t('team.reuseProfileFailed'));
        }
    };

    const handleCreateNewAnyway = async () => {
        setDuplicatePlayer(null);
        // Same client-minted UUID flow as handleSave.
        const finalId = uuid();
        const optimisticPlayer: Player = {
            ...formData,
            id: finalId,
            teams: activeTeam && !formData.isTrial ? [activeTeam] : (formData.teams || []),
        };
        const playersBefore = players;
        setPlayers(prev => [...prev, optimisticPlayer]);
        closePlayerModal();
        try {
            await PlayerService.create({ ...formData, id: finalId }, formData.isTrial ? undefined : activeTeam?.id, activeSeason?.id);
            toast.success(t('team.newPlayerCreated'));
        } catch (error) {
            setPlayers(playersBefore);
            toast.error(t('team.saveFailed'));
        }
    };

    const handleDelete = async (id: string) => {
        // Optimistic: drop the player from the list now, restore if the API
        // call fails. Coaches expect the trash-icon click to feel instant.
        const playersBefore = players;
        setPlayers(prev => prev.filter(p => p.id !== id));
        toast.success(t('team.profileDeleted'));
        try {
            await PlayerService.delete(id);
        } catch (e) {
            setPlayers(playersBefore);
            toast.error(t('team.profileDeleteFailed'));
        }
    };

    const handleRemoveFromTeam = async (playerId: string, teamId?: string) => {
        const targetTeamId = teamId || activeTeam?.id;
        if (!targetTeamId) return;
        // Optimistic: update local state immediately, roll back on error.
        const playersBefore = players;
        setPlayers(prev => prev.map(p => {
            if (p.id === playerId) {
                return { ...p, teams: p.teams?.filter(t => t.id !== targetTeamId) || [] };
            }
            return p;
        }).filter(p => (viewMode === 'squad' && targetTeamId === activeTeam?.id) ? p.id !== playerId : true));
        toast.success(t('team.removedFromSquad'));
        try {
            await PlayerService.removeFromTeam(playerId, targetTeamId, activeSeason?.id);
        } catch (e) {
            setPlayers(playersBefore);
            toast.error(t('team.removeFromSquadFailed'));
        }
    };

    // Optimistic like removal: waiting on the request made coaches click twice.
    const handleAssignToTeam = async (playerId: string, teamId?: string) => {
        const targetTeamId = teamId || activeTeam?.id;
        if (!targetTeamId) return;
        const teamObj = teams.find(t => t.id === targetTeamId);
        const playerInList = players.some(p => p.id === playerId);
        const playersBefore = players;
        if (playerInList && teamObj) {
            setPlayers(prev => prev.map(p =>
                p.id === playerId && !p.teams?.some(t => t.id === targetTeamId)
                    ? { ...p, teams: [...(p.teams || []), teamObj] }
                    : p));
        }
        try {
            await PlayerService.assignToTeam(playerId, targetTeamId, activeSeason?.id);
            // Not in the list yet (e.g. reused from another squad): fetch to show them.
            if (!playerInList) refreshData();
            toast.success(t('team.addedToSquad'));
        } catch (e) {
            setPlayers(playersBefore);
            toast.error(t('team.addToSquadFailed'));
            throw e; // Re-throw so callers (like handleReusePlayer) know it failed
        }
    };

    const openAssignments = (player: Player) => {
        setAssignmentPlayer(player);
        setDraftTeamIds((player.teams || []).map(team => team.id));
    };

    // Toggles in the modal are a local draft; Save closes it and sends only the diff in the background.
    const handleSaveAssignments = async () => {
        const player = assignmentPlayer;
        if (!player) return;
        setAssignmentPlayer(null);
        const before = new Set((player.teams || []).map(team => team.id));
        const draft = new Set(draftTeamIds);
        // The modal lists this season's teams only; assignments to other seasons' teams are kept.
        const toAdd = teams.filter(team => draft.has(team.id) && !before.has(team.id));
        const toRemove = teams.filter(team => !draft.has(team.id) && before.has(team.id));
        if (!toAdd.length && !toRemove.length) return;

        const removedIds = new Set(toRemove.map(team => team.id));
        const nextTeams = [...(player.teams || []).filter(team => !removedIds.has(team.id)), ...toAdd];
        const leavesSquad = viewMode === 'squad' && !!activeTeam && removedIds.has(activeTeam.id);
        setPlayers(prev => prev
            .map(p => p.id === player.id ? { ...p, teams: nextTeams } : p)
            .filter(p => !(leavesSquad && p.id === player.id)));
        try {
            await Promise.all([
                ...toAdd.map(team => PlayerService.assignToTeam(player.id, team.id, activeSeason?.id)),
                ...toRemove.map(team => PlayerService.removeFromTeam(player.id, team.id, activeSeason?.id)),
            ]);
            toast.success(t('team.assignmentsSaved'));
        } catch {
            toast.error(t('team.assignmentsSaveFailed'));
            // Some calls may have landed; reload instead of guessing the state.
            refreshData();
        }
    };

    // "Sign" a trial player: clear the trial flag and add them to the
    // active team's roster in one step.
    const handlePromote = async (player: Player) => {
        if (!activeTeam) return;
        try {
            const signed = { ...player, isTrial: false };
            await PlayerService.update(player.id, signed);
            await PlayerService.assignToTeam(player.id, activeTeam.id, activeSeason?.id);
            setPlayers(prev => prev.map(p => p.id === player.id
                ? { ...p, isTrial: false, teams: [...(p.teams || []), activeTeam] }
                : p));
            toast.success(t('team.promotedToSquad', { name: `${player.firstName} ${player.lastName}` }));
        } catch {
            toast.error(t('team.saveFailed'));
        }
    };

    const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        // Reset so picking the same file again re-triggers onChange.
        e.target.value = '';
        const version = ++photoUploadVersion.current;
        setIsUploadingPhoto(true);
        try {
            const url = await uploadFile(file);
            if (version === photoUploadVersion.current) {
                setFormData(prev => ({
                    ...prev,
                    imageUrl: url,
                    imagePositionX: undefined,
                    imagePositionY: undefined,
                }));
            }
        } catch {
            if (version === photoUploadVersion.current) toast.error(t('team.imageUploadFailed'));
        } finally {
            if (version === photoUploadVersion.current) setIsUploadingPhoto(false);
        }
    };

    const openCreate = () => {
        setEditingId(null);
        // Creating from the trial tab pre-selects the trial flag.
        setFormData({ ...emptyPlayer(), isTrial: viewMode === 'trial' });
        setWeightInput('');
        setShowPlayerModal(true);
    };

    const openEdit = (player: Player) => {
        setEditingId(player.id);
        setFormData(player);
        setWeightInput(player.weight ? String(player.weight) : '');
        setShowPlayerModal(true);
    };

    // Save team-specific performance rating
    const savePerformance = async (player: Player, value: number, silent: boolean = false) => {
        const clamped = Math.max(0, Math.min(10, value));
        const teamId = viewMode === 'squad' ? activeTeam?.id : undefined;
        try {
            await PlayerService.updatePerformance(player.id, clamped, teamId);
            setPlayers(prev => prev.map(p => p.id === player.id ? { ...p, performance: clamped } : p));
            if (!silent) toast.success(t('matches.performanceSaved'));
        } catch {
            if (!silent) toast.error(t('matches.performanceSaveFailed'));
        }
    };

    // Trial players live in their own tab; squad and pool only show signed players.
    const modeFiltered = players.filter(p => viewMode === 'trial' ? p.isTrial : !p.isTrial);
    const filteredPlayers = modeFiltered.filter(p => p.firstName.toLowerCase().includes(searchQuery.toLowerCase()) || p.lastName.toLowerCase().includes(searchQuery.toLowerCase()));

    const sortedPlayers = [...filteredPlayers].sort((a, b) => {
        let av: string | number, bv: string | number;
        switch (sortKey) {
            case 'jerseyNumber': av = a.jerseyNumber; bv = b.jerseyNumber; break;
            case 'firstName': av = (a.firstName + ' ' + a.lastName).toLowerCase(); bv = (b.firstName + ' ' + b.lastName).toLowerCase(); break;
            case 'lastName': av = (a.lastName + ' ' + a.firstName).toLowerCase(); bv = (b.lastName + ' ' + b.firstName).toLowerCase(); break;
            case 'position': av = a.position; bv = b.position; break;
            case 'attendance': av = computedAttendance[a.id] ?? a.attendance; bv = computedAttendance[b.id] ?? b.attendance; break;
            case 'performance': av = a.performance; bv = b.performance; break;
            case 'status': av = a.status; bv = b.status; break;
            case 'teams': av = (a.teams || []).map(t => t.name).join(', '); bv = (b.teams || []).map(t => t.name).join(', '); break;
            case 'homeClub': av = a.homeClub.toLowerCase(); bv = b.homeClub.toLowerCase(); break;
            case 'trialRating': av = a.trialRating; bv = b.trialRating; break;
            default: av = 0; bv = 0;
        }
        if (av < bv) return sortDir === 'asc' ? -1 : 1;
        if (av > bv) return sortDir === 'asc' ? 1 : -1;
        return 0;
    });

    return (
        <div className="h-full w-full flex flex-col p-4 sm:p-6 lg:p-8 max-w-[1600px] mx-auto gap-6 overflow-y-auto lg:overflow-hidden">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 flex-shrink-0">
                <div className="flex items-center gap-3">
                    <div className="w-1 h-10 rounded-full bg-indigo-500 flex-shrink-0" />
                    <div>
                        <h1 className="text-2xl font-bold tracking-tight text-foreground">{t('page.squadRosterTitle')}</h1>
                        <p className="text-sm text-muted mt-0.5">{t('page.squadRosterSubtitle')}</p>
                    </div>
                </div>
                <div className="flex items-center gap-3">
                    {activeTeam && <Button variant="secondary" onClick={() => setShowMembers(true)} icon={<UserCog size={18} />}>{t('sharing.membersBtn')}</Button>}
                    {can('training') && <Button onClick={() => onNavigate('session-planner')} icon={<Plus size={18} />} className="shadow-lg shadow-primary/20">{t('nav.training')}</Button>}
                    {canEdit && <Button variant="secondary" onClick={openCreate} icon={<Plus size={18} />} disabled={!activeTeam && viewMode !== 'trial'}>{t('team.playerCol')}</Button>}
                </div>
            </div>

            {isOwner && <div className="flex items-center p-1 bg-surface-hover border border-border rounded-2xl w-fit flex-shrink-0">
                <button 
                    onClick={() => setViewMode('squad')}
                    className={`px-6 py-2.5 rounded-xl text-sm font-bold transition-all ${viewMode === 'squad' ? 'bg-indigo-500 text-white shadow-lg shadow-indigo-500/20' : 'text-muted hover:text-foreground'}`}
                >
                    {activeTeam?.name || t('team.currentSquad')}
                </button>
                <button
                    onClick={() => setViewMode('pool')}
                    className={`px-6 py-2.5 rounded-xl text-sm font-bold transition-all ${viewMode === 'pool' ? 'bg-indigo-500 text-white shadow-lg shadow-indigo-500/20' : 'text-muted hover:text-foreground'}`}
                >
                    {t('team.allPlayers')}
                </button>
                <button
                    onClick={() => setViewMode('trial')}
                    className={`px-6 py-2.5 rounded-xl text-sm font-bold transition-all ${viewMode === 'trial' ? 'bg-amber-500 text-white shadow-lg shadow-amber-500/20' : 'text-muted hover:text-foreground'}`}
                >
                    {t('team.trialPlayers')}
                </button>
            </div>}

            <div className="flex-shrink-0">
                <Input icon={<Search size={18} />} placeholder={t('team.searchPlaceholder')} value={searchQuery} onChange={e => setSearchQuery(e.target.value)} />
            </div>

            <Card className="border-border bg-surface flex-1 min-h-0 flex flex-col overflow-hidden">
                <div className="flex-1 overflow-auto custom-scrollbar relative">
                    <table className="w-full text-left border-collapse min-w-max">
                        <thead className="sticky top-0 z-10 backdrop-blur-sm bg-surface">
                            <tr className="border-b border-border text-xs uppercase tracking-wider text-muted font-semibold">
                                {([
                                    { key: 'jerseyNumber', label: t('team.jerseyCol') },
                                    { key: 'firstName',    label: t('team.firstName') },
                                    { key: 'lastName',     label: t('team.lastName') },
                                    { key: 'position',     label: t('team.positionCol') },
                                    viewMode === 'squad' ? { key: 'attendance', label: t('team.attendanceCol') } : viewMode === 'trial' ? { key: 'homeClub', label: t('team.homeClub') } : { key: 'teams', label: t('team.assignedTeamsCol') },
                                    viewMode === 'squad' ? { key: 'performance', label: t('team.performanceCol') } : viewMode === 'trial' ? { key: 'trialRating', label: t('team.trialRating') } : { key: 'status', label: t('team.statusCol') },
                                    viewMode === 'squad' ? { key: 'status', label: t('team.statusCol') } : null,
                                ].filter(Boolean) as any[]).map(col => (
                                    <th key={col.key} className="px-6 py-4">
                                        <button
                                            onClick={() => handleSort(col.key)}
                                            className="flex items-center gap-1.5 hover:text-foreground transition-colors group"
                                        >
                                            {col.label}
                                            <span className="text-muted/40 group-hover:text-muted">
                                                {sortKey === col.key
                                                    ? sortDir === 'asc'
                                                        ? <ChevronUp size={13} className="text-blue-500" />
                                                        : <ChevronDown size={13} className="text-blue-500" />
                                                    : <ChevronsUpDown size={13} />}
                                            </span>
                                        </button>
                                    </th>
                                ))}
                                {canEdit && <th className="px-6 py-4 text-right">{t('team.actionsCol')}</th>}
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                            {loading && Array.from({ length: 5 }).map((_, i) => <PlayerRowSkeleton key={i} />)}
                            {!loading && filteredPlayers.length === 0 && (
                                <tr>
                                    <td colSpan={8} className="px-6 py-20 text-center">
                                        <div className="flex flex-col items-center gap-4 text-muted">
                                            <div className="w-16 h-16 rounded-2xl bg-surface-hover flex items-center justify-center">
                                                <Users className="w-8 h-8 text-muted/60" />
                                            </div>
                                            <div>
                                                <p className="font-semibold text-muted">
                                                    {viewMode === 'trial'
                                                        ? (searchQuery ? t('team.noPlayersFound') : t('team.noTrialPlayers'))
                                                        : !activeTeam ? t('team.noActiveTeam') : searchQuery ? t('team.noPlayersFound') : t('team.noPlayersYet')}
                                                </p>
                                                <p className="text-sm mt-1">
                                                    {viewMode === 'trial'
                                                        ? (searchQuery ? t('team.searchPrompt') : t('team.addTrialPrompt'))
                                                        : !activeTeam ? t('team.addTeamPrompt') : searchQuery ? t('team.searchPrompt') : t('team.addPlayerPrompt')}
                                                </p>
                                            </div>
                                            {!searchQuery && canEdit && (
                                                <button
                                                    onClick={(!activeTeam && viewMode !== 'trial') ? () => emitAppEvent('open-create-team') : openCreate}
                                                    className="mt-2 px-4 py-2 rounded-lg bg-indigo-500/10 border border-indigo-500/20 text-indigo-500 text-sm font-medium hover:bg-indigo-500/20 transition-colors"
                                                >
                                                    {(!activeTeam && viewMode !== 'trial') ? t('team.addTeam') : t('team.addPlayer')}
                                                </button>
                                            )}
                                        </div>
                                    </td>
                                </tr>
                            )}
                            <AnimatePresence>
                                {!loading && sortedPlayers.map((player, idx) => (
                                    <motion.tr initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: idx * 0.05 }} key={player.id} className="group hover:bg-surface-hover/50 transition-colors">
                                        <td className="px-6 py-4 font-mono text-muted">{player.jerseyNumber}</td>
                                        <td className="px-6 py-4">
                                            <button
                                                onClick={() => setSelectedPlayer(player)}
                                                className="flex items-center gap-4 text-left group/name hover:opacity-80 transition-opacity"
                                            >
                                                <div className="w-10 h-10 rounded-full bg-gradient-to-br from-blue-500 to-indigo-600 p-[2px] shadow-lg shadow-blue-500/20 flex-shrink-0">
                                                    <div className="w-full h-full rounded-full bg-surface flex items-center justify-center overflow-hidden">
                                                        {player.imageUrl ? <PlayerPhotoImage photo={player} /> : <span className="font-bold text-blue-500">{player.firstName[0]}</span>}
                                                    </div>
                                                </div>
                                                <p className="font-semibold text-foreground group-hover/name:text-blue-500 transition-colors">{player.firstName}</p>
                                            </button>
                                        </td>
                                        <td className="px-6 py-4">
                                            <button
                                                onClick={() => setSelectedPlayer(player)}
                                                className="text-left group/last hover:opacity-80 transition-opacity"
                                            >
                                                <p className="font-semibold text-foreground group-hover/last:text-blue-500 transition-colors">{player.lastName}</p>
                                            </button>
                                        </td>
                                        <td className="px-6 py-4"><span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-surface-hover/50 text-foreground/80 text-xs font-medium border border-border"><Shield size={12} /> {t(`positions.${player.position}`)}</span></td>
                                        <td className="px-6 py-4">
                                            {viewMode === 'squad' ? (
                                                <div className="flex items-center gap-3">
                                                    <div className="flex-1 w-24 h-1.5 bg-surface-hover rounded-full overflow-hidden">
                                                        <div className="h-full bg-blue-500 rounded-full shadow-[0_0_10px_rgba(59,130,246,0.3)]" style={{ width: `${computedAttendance[player.id] ?? player.attendance}%` }}></div>
                                                    </div>
                                                    <span className="text-xs font-bold text-muted">{computedAttendance[player.id] ?? player.attendance}%</span>
                                                </div>
                                            ) : viewMode === 'trial' ? (
                                                <span className="text-sm text-foreground/80">{player.homeClub || '—'}</span>
                                            ) : (
                                                <div className="flex flex-wrap gap-1 items-center">
                                                    {player.teams?.length ? player.teams.map((t: Team) => (
                                                        <span key={t.id} className="px-2 py-0.5 rounded-md bg-indigo-500/10 text-indigo-500 text-[10px] font-bold border border-indigo-500/20">
                                                            {t.name}
                                                        </span>
                                                    )) : <span className="text-[10px] text-muted/60 font-bold uppercase tracking-wider italic">{t('team.unassigned')}</span>}
                                                    <button 
                                                        onClick={(e) => { e.stopPropagation(); openAssignments(player); }}
                                                        className="ml-1 p-1 rounded-md border border-dashed border-border text-muted/60 hover:border-indigo-500/50 hover:text-indigo-500 transition-colors shadow-sm"
                                                        title={t('team.manageAssignments')}
                                                    >
                                                        <Plus size={12} />
                                                    </button>
                                                </div>
                                            )}
                                        </td>
                                        <td className="px-6 py-4">
                                            <div className="h-8 flex items-center">
                                                {viewMode === 'squad' ? (
                                                    editingPerf === player.id ? (
                                                        <div className="flex items-center gap-3">
                                                            <div className="relative flex-1 w-24 flex items-center h-8">
                                                                <div className="absolute inset-x-0 h-1.5 bg-surface-hover rounded-full overflow-hidden pointer-events-none">
                                                                    <div className={`h-full rounded-full transition-all duration-100 ease-out ${perfStyle(perfDraft).bar} ${perfStyle(perfDraft).glow}`} style={{ width: `${perfDraft * 10}%` }} />
                                                                </div>
                                                                <input
                                                                    type="range"
                                                                    min={0} max={10} step={1}
                                                                    value={perfDraft}
                                                                    onChange={e => setPerfDraft(parseInt(e.target.value))}
                                                                    onPointerUp={() => { savePerformance(player, perfDraft, true); setEditingPerf(null); }}
                                                                    autoFocus
                                                                    className="perf-slider"
                                                                 />
                                                            </div>
                                                            <span className={`text-xs font-bold tabular-nums ${perfStyle(perfDraft).text}`}>{perfDraft}</span>
                                                        </div>
                                                    ) : (
                                                        <div
                                                            className={`flex items-center gap-3 group/perf ${canEdit ? 'cursor-pointer' : ''}`}
                                                            onClick={canEdit ? () => { setEditingPerf(player.id); setPerfDraft(player.performance); } : undefined}
                                                            title={canEdit ? t('team.clickToEdit') : undefined}
                                                        >
                                                            <div className="flex-1 w-24 h-1.5 bg-surface-hover rounded-full overflow-hidden">
                                                                <div className={`h-full rounded-full ${perfStyle(player.performance).bar} ${perfStyle(player.performance).glow}`} style={{ width: `${player.performance * 10}%` }}></div>
                                                            </div>
                                                            <span className={`text-xs font-bold ${perfStyle(player.performance).text}`}>{player.performance}</span>
                                                            <TrendingUp size={12} className="text-muted/40 group-hover/perf:text-blue-500 transition-colors shrink-0" />
                                                        </div>
                                                    )
                                                ) : viewMode === 'trial' ? (
                                                    <div className="flex gap-0.5" title={player.trialNotes || undefined}>
                                                        {[1, 2, 3, 4, 5].map(v => (
                                                            <Star key={v} size={14} className={v <= player.trialRating ? 'text-amber-400 fill-amber-400' : 'text-muted/30'} />
                                                        ))}
                                                    </div>
                                                ) : (
                                                    <span className={`px-2.5 py-1 rounded-full text-[10px] font-bold border uppercase tracking-wider ${statusStyle(player.status)}`}>{t(`status.${player.status}`)}</span>
                                                )}
                                            </div>
                                        </td>
                                        {viewMode === 'squad' && (
                                            <td className="px-6 py-4"><span className={`px-2.5 py-1 rounded-full text-xs font-bold border ${statusStyle(player.status)}`}>{t(`status.${player.status}`)}</span></td>
                                        )}
                                        {canEdit && <td className="px-6 py-4 text-right">
                                            <div className="flex justify-end gap-2">
                                                <button onClick={() => openEdit(player)} className="p-2 hover:bg-blue-500/10 text-muted/60 hover:text-blue-500 rounded-lg transition-colors" title={t('team.editProfile')}><Edit2 size={16} /></button>
                                                {viewMode === 'squad' ? (
                                                    <button onClick={() => setConfirmRemoveId(player.id)} className="p-2 hover:bg-orange-500/10 text-muted/60 hover:text-orange-500 rounded-lg transition-colors" title={t('team.removePlayerBtn')}><Trash2 size={16} /></button>
                                                ) : (
                                                    <>
                                                        {viewMode === 'trial' && activeTeam && (
                                                            <button onClick={() => handlePromote(player)} className="p-2 hover:bg-emerald-500/10 text-muted/60 hover:text-emerald-500 rounded-lg transition-colors" title={t('team.promoteToSquad')}><UserPlus size={16} /></button>
                                                        )}
                                                        <button onClick={() => setConfirmDeleteId(player.id)} className="p-2 hover:bg-rose-500/10 text-muted/60 hover:text-rose-500 rounded-lg transition-colors" title={t('team.deleteProfile')}><Trash2 size={16} /></button>
                                                    </>
                                                )}
                                            </div>
                                        </td>}
                                    </motion.tr>
                                ))}
                            </AnimatePresence>
                        </tbody>
                    </table>
                </div>
            </Card>

            <Modal
                isOpen={showPlayerModal}
                onClose={closePlayerModal}
                title={editingId ? t('team.editProfile') : t('team.newSigning')}
                icon={<User size={20} />}
                footer={
                    <div className="flex gap-3 w-full">
                        {editingId && isOwner && (
                            <Button variant="danger" onClick={() => { closePlayerModal(); setConfirmDeleteId(editingId); }} className="flex-1">{t('team.deleteProfile')}</Button>
                        )}
                        <Button variant="ghost" onClick={closePlayerModal} className="flex-1">{t('common.cancel')}</Button>
                        <Button onClick={handleSave} disabled={isUploadingPhoto} className="flex-1 bg-primary">{editingId ? t('team.saveChanges') : t('team.createProfile')}</Button>
                    </div>
                }
            >
                <div className="space-y-8">
                    <div className="flex flex-col items-center py-4">
                        <div className="relative group">
                            <div className="absolute inset-0 bg-blue-500 rounded-full blur-xl opacity-20 group-hover:opacity-40 transition-opacity" />
                            <div className="relative w-32 h-32 rounded-full bg-surface-hover border-4 border-border shadow-2xl flex items-center justify-center overflow-hidden group-hover:border-blue-500/50 transition-colors">
                                {formData.imageUrl ? <PlayerPhotoImage photo={formData} alt={t('team.photoPreview')} /> : <Camera className="text-muted/60 w-12 h-12" />}
                            </div>
                            <label className="absolute -bottom-1 -right-1 p-2.5 bg-primary rounded-full text-white hover:bg-primary-hover cursor-pointer shadow-lg shadow-primary/50 border-4 border-surface focus-within:ring-2 focus-within:ring-primary transition-transform hover:scale-110">
                                <Camera size={16} aria-hidden="true" />
                                <input type="file" className="sr-only" aria-label={t('team.choosePhoto')} accept="image/*" disabled={isUploadingPhoto} onChange={handleImageUpload} />
                            </label>
                        </div>
                        {isUploadingPhoto && <p role="status" className="mt-4 text-xs text-muted">{t('feedback.uploading')}</p>}
                        {formData.imageUrl && !isUploadingPhoto && (
                            <fieldset className="mt-5 w-full max-w-xs rounded-xl border border-border px-4 pb-3 pt-2">
                                <legend className="px-2 text-xs font-semibold text-foreground">{t('team.photoPosition')}</legend>
                                <div className="grid grid-cols-2 gap-4">
                                    <label className="flex min-w-0 flex-col gap-1 text-xs text-muted">
                                        {t('team.photoHorizontal')}
                                        <input type="range" min={0} max={100} value={formData.imagePositionX ?? CENTER_PHOTO_POSITION}
                                            onChange={e => setFormData({ ...formData, imagePositionX: e.currentTarget.valueAsNumber })}
                                            className="h-6 w-full accent-primary" />
                                    </label>
                                    <label className="flex min-w-0 flex-col gap-1 text-xs text-muted">
                                        {t('team.photoVertical')}
                                        <input type="range" min={0} max={100} value={formData.imagePositionY ?? CENTER_PHOTO_POSITION}
                                            onChange={e => setFormData({ ...formData, imagePositionY: e.currentTarget.valueAsNumber })}
                                            className="h-6 w-full accent-primary" />
                                    </label>
                                </div>
                                <button type="button" className="mt-2 text-xs text-primary hover:underline"
                                    onClick={() => setFormData({ ...formData, imagePositionX: CENTER_PHOTO_POSITION, imagePositionY: CENTER_PHOTO_POSITION })}>
                                    {t('team.centerPhoto')}
                                </button>
                            </fieldset>
                        )}
                    </div>

                    <div className="space-y-8">
                        <div>
                            <h4 className="text-[11px] uppercase tracking-widest font-bold text-blue-500 mb-6 flex items-center gap-3">
                                <span className="w-6 h-[2px] bg-blue-500/50 rounded-full"></span>{t('team.identityPosition')}<span className="flex-1 h-[1px] bg-gradient-to-r from-blue-500/20 to-transparent"></span>
                            </h4>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                <Input required label={t('team.firstName')} value={formData.firstName} onChange={e => setFormData({ ...formData, firstName: e.target.value.replace(/[^a-zA-ZÀ-ÿ\s'-]/g, '') })} placeholder={t('team.firstNamePlaceholder')} />
                                <Input required label={t('team.lastName')} value={formData.lastName} onChange={e => setFormData({ ...formData, lastName: e.target.value.replace(/[^a-zA-ZÀ-ÿ\s'-]/g, '') })} placeholder={t('team.lastNamePlaceholder')} />
                                <DatePicker label={t('team.dateOfBirth')} value={formData.dateOfBirth} onChange={date => setFormData({ ...formData, dateOfBirth: date })} />
                                <Select label={t('common.position')} value={formData.position} onChange={(value) => setFormData({ ...formData, position: value as string })} options={PLAYER_POSITIONS.map(p => ({ label: t(`positions.${p}`), value: p }))} />
                                <Input label={t('team.jerseyNumberLabel')} type="text" inputMode="numeric" icon={<Hash size={14} />} value={formData.jerseyNumber || ''} onChange={e => { const raw = e.target.value.replace(/\D/g, ''); const v = raw === '' ? 0 : Math.min(99, parseInt(raw)); setFormData({ ...formData, jerseyNumber: v }); }} className="font-mono font-bold" />
                                <Select label={t('common.status')} value={formData.status} onChange={(value) => setFormData({ ...formData, status: value as string })} options={PLAYER_STATUSES.map(s => ({ label: t(`status.${s}`), value: s }))} />
                            </div>
                        </div>

                        {/* Trial players live in the head coach's pool, outside any team. */}
                        {isOwner && <div>
                            <h4 className="text-[11px] uppercase tracking-widest font-bold text-amber-500 mb-6 flex items-center gap-3">
                                <span className="w-6 h-[2px] bg-amber-500/50 rounded-full"></span>{t('team.trialDetails')}<span className="flex-1 h-[1px] bg-gradient-to-r from-amber-500/20 to-transparent"></span>
                            </h4>
                            <label className="flex items-center gap-3 cursor-pointer select-none">
                                <input
                                    type="checkbox"
                                    checked={formData.isTrial}
                                    onChange={e => setFormData({ ...formData, isTrial: e.target.checked })}
                                    className="w-4 h-4 accent-amber-500"
                                />
                                <span className="text-sm font-semibold text-foreground">{t('team.isTrialLabel')}</span>
                            </label>
                            {formData.isTrial && (
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mt-6">
                                    <Input label={t('team.homeClub')} value={formData.homeClub} onChange={e => setFormData({ ...formData, homeClub: e.target.value })} placeholder={t('team.homeClubPlaceholder')} />
                                    <div className="space-y-2">
                                        <label className="text-[11px] font-bold text-muted uppercase tracking-widest ml-1 block">{t('team.trialRating')}</label>
                                        <div className="flex items-center gap-1.5 h-[46px]">
                                            {[1, 2, 3, 4, 5].map(v => (
                                                <button
                                                    key={v}
                                                    type="button"
                                                    onClick={() => setFormData({ ...formData, trialRating: v === formData.trialRating ? 0 : v })}
                                                    className="p-0.5 transition-transform hover:scale-110"
                                                >
                                                    <Star size={22} className={v <= formData.trialRating ? 'text-amber-400 fill-amber-400' : 'text-muted/40 hover:text-amber-400/60'} />
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                    <div className="md:col-span-2 space-y-2">
                                        <label className="text-[11px] font-bold text-muted uppercase tracking-widest ml-1 block">{t('team.trialNotes')}</label>
                                        <textarea
                                            className="w-full bg-surface-hover border border-border text-foreground rounded-xl px-4 py-3 text-sm outline-none transition-all placeholder:text-muted/60 focus:bg-surface focus:border-amber-500/50 focus:ring-4 focus:ring-amber-500/10 resize-none h-20 custom-scrollbar"
                                            value={formData.trialNotes}
                                            onChange={e => setFormData({ ...formData, trialNotes: e.target.value })}
                                            placeholder={t('team.trialNotesPlaceholder')}
                                        />
                                    </div>
                                </div>
                            )}
                        </div>}

                        <div>
                            <h4 className="text-[11px] uppercase tracking-widest font-bold text-emerald-500 mb-6 flex items-center gap-3">
                                <span className="w-6 h-[2px] bg-emerald-500/50 rounded-full"></span>{t('team.physicalMetrics')}<span className="flex-1 h-[1px] bg-gradient-to-r from-emerald-500/20 to-transparent"></span>
                            </h4>
                            <div className="grid grid-cols-2 gap-6">
                                <Input label={t('team.height')} type="text" inputMode="numeric" icon={<Ruler size={14} />} rightElement="cm" value={formData.height || ''} onChange={e => { const raw = e.target.value.replace(/\D/g, ''); const v = raw === '' ? 0 : Math.min(250, parseInt(raw)); setFormData({ ...formData, height: v }); }} />
                                <Input label={t('team.weight')} type="text" inputMode="decimal" icon={<Weight size={14} />} rightElement="kg" value={weightInput} onChange={e => {
                                    // Allow digits and one decimal separator (. or ,). Convert a
                                    // European-style comma to a dot, then collapse extra dots.
                                    let raw = e.target.value.replace(/[^0-9.,]/g, '').replace(',', '.');
                                    const firstDot = raw.indexOf('.');
                                    if (firstDot !== -1) {
                                        raw = raw.slice(0, firstDot + 1) + raw.slice(firstDot + 1).replace(/\./g, '');
                                    }
                                    // Enforce 200 kg cap while leaving partial inputs alone.
                                    const parsed = parseFloat(raw);
                                    if (!isNaN(parsed) && parsed > 200) {
                                        raw = '200';
                                    }
                                    setWeightInput(raw);
                                    const numeric = raw === '' || raw === '.' ? 0 : (parseFloat(raw) || 0);
                                    setFormData({ ...formData, weight: numeric });
                                }} />
                                <Input label={t('team.clothingSize')} value={formData.clothingSize} onChange={e => setFormData({ ...formData, clothingSize: e.target.value })} placeholder={t('team.clothingSizePlaceholder')} />
                                <Select label={t('team.strongFoot')} value={formData.strongFoot || ''} onChange={(value) => setFormData({ ...formData, strongFoot: value as string })} options={[{ label: '—', value: '' }, { label: t('team.right'), value: 'Right' }, { label: t('team.left'), value: 'Left' }, { label: t('team.both'), value: 'Both' }]} />
                            </div>
                        </div>

                        <div>
                            <h4 className="text-[11px] uppercase tracking-widest font-bold text-purple-500 mb-6 flex items-center gap-3">
                                <span className="w-6 h-[2px] bg-purple-500/50 rounded-full"></span>{t('team.contactFamily')}<span className="flex-1 h-[1px] bg-gradient-to-r from-purple-500/20 to-transparent"></span>
                            </h4>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                <Input className="md:col-span-2" label={t('team.playerPhone')} value={formData.playerPhone} onChange={e => setFormData({ ...formData, playerPhone: e.target.value.replace(/[^0-9+\-\s()]/g, '') })} placeholder="+1 (555) 000-0000" />
                                <Input label={t('team.motherName')} value={formData.motherName} onChange={e => setFormData({ ...formData, motherName: e.target.value.replace(/[^a-zA-ZÀ-ÿ\s'-]/g, '') })} />
                                <Input label={t('team.motherPhone')} value={formData.motherPhone} onChange={e => setFormData({ ...formData, motherPhone: e.target.value.replace(/[^0-9+\-\s()]/g, '') })} />
                                <Input label={t('team.fatherName')} value={formData.fatherName} onChange={e => setFormData({ ...formData, fatherName: e.target.value.replace(/[^a-zA-ZÀ-ÿ\s'-]/g, '') })} />
                                <Input label={t('team.fatherPhone')} value={formData.fatherPhone} onChange={e => setFormData({ ...formData, fatherPhone: e.target.value.replace(/[^0-9+\-\s()]/g, '') })} />
                            </div>
                        </div>
                    </div>
                </div>
            </Modal>

            <Modal
                isOpen={!!assignmentPlayer}
                onClose={() => setAssignmentPlayer(null)}
                title={t('team.manageAssignments')}
                icon={<TrendingUp size={20} />}
            >
                <div className="space-y-4">
                    <div className="flex items-center gap-4 p-4 bg-surface-hover border border-border rounded-2xl mb-4">
                        <div className="w-12 h-12 rounded-full overflow-hidden bg-surface flex items-center justify-center">
                            {assignmentPlayer?.imageUrl ? <PlayerPhotoImage photo={assignmentPlayer} /> : <User className="text-muted/60" size={24} />}
                        </div>
                        <div>
                            <p className="font-bold text-foreground text-lg">{assignmentPlayer?.firstName} {assignmentPlayer?.lastName}</p>
                            <p className="text-xs text-muted uppercase tracking-widest font-bold">{assignmentPlayer ? t(`positions.${assignmentPlayer.position}`) : ''}</p>
                        </div>
                    </div>
                    
                    <p className="text-[10px] font-bold text-muted uppercase tracking-widest px-1">{t('team.selectTeamPrompt')}</p>
                    <div className="grid grid-cols-1 gap-2 max-h-[300px] overflow-y-auto pr-1">
                        {teams.map(team => {
                            const isAssigned = draftTeamIds.includes(team.id);
                            return (
                                <button
                                    key={team.id}
                                    onClick={() => setDraftTeamIds(ids => isAssigned ? ids.filter(id => id !== team.id) : [...ids, team.id])}
                                    className={`w-full flex items-center justify-between p-4 rounded-xl border transition-all ${isAssigned ? 'bg-indigo-500/10 border-indigo-500/30 text-indigo-500 shadow-lg shadow-indigo-500/5' : 'bg-surface-hover/40 border-border text-muted hover:border-indigo-500/50 hover:text-indigo-500'}`}
                                >
                                    <div className="flex items-center gap-3">
                                        <div className={`w-8 h-8 rounded-lg flex items-center justify-center ${isAssigned ? 'bg-indigo-500 text-white' : 'bg-surface-hover text-muted/60'}`}>
                                            <Shield size={16} />
                                        </div>
                                        <span className="font-bold">{team.name}</span>
                                    </div>
                                    <div className={`w-6 h-6 rounded-full border-2 flex items-center justify-center transition-colors ${isAssigned ? 'bg-indigo-500 border-indigo-500' : 'border-border'}`}>
                                        {isAssigned && <Check size={14} className="text-white" />}
                                    </div>
                                </button>
                            );
                        })}
                    </div>
                    <div className="pt-4 border-t border-border flex gap-3">
                        <Button variant="secondary" onClick={() => setAssignmentPlayer(null)} className="flex-1">{t('common.close')}</Button>
                        <Button onClick={handleSaveAssignments} className="flex-1">{t('common.save')}</Button>
                    </div>
                </div>
            </Modal>

            <ConfirmDialog
                isOpen={confirmRemoveId !== null}
                title={t('team.removePlayerTitle')}
                message={t('team.removePlayerMsg')}
                confirmLabel={t('team.removePlayerBtn')}
                onConfirm={() => { if (confirmRemoveId) handleRemoveFromTeam(confirmRemoveId); setConfirmRemoveId(null); }}
                onCancel={() => setConfirmRemoveId(null)}
            />

            <ConfirmDialog
                isOpen={confirmDeleteId !== null}
                title={t('team.deletePlayerTitle')}
                message={t('team.deletePlayerMsg')}
                confirmLabel={t('team.deletePlayerBtn')}
                onConfirm={() => { if (confirmDeleteId) handleDelete(confirmDeleteId); setConfirmDeleteId(null); }}
                onCancel={() => setConfirmDeleteId(null)}
            />

            <PlayerSlideOver
                player={selectedPlayer}
                computedAttendance={computedAttendance}
                onClose={() => setSelectedPlayer(null)}
                onEdit={canEdit ? (p) => { setSelectedPlayer(null); openEdit(p); } : undefined}
                onDelete={canEdit ? (id) => { setSelectedPlayer(null); setConfirmRemoveId(id); } : undefined}
            />
            <TeamMembersModal isOpen={showMembers} onClose={() => setShowMembers(false)} />

            <Modal
                isOpen={!!duplicatePlayer}
                onClose={() => setDuplicatePlayer(null)}
                title={t('team.duplicateTitle')}
                icon={<Users size={20} />}
                footer={
                    <div className="flex gap-3 w-full">
                        <Button variant="ghost" onClick={handleCreateNewAnyway} className="flex-1">{t('team.duplicateNewBtn')}</Button>
                        {isOwner && <Button onClick={handleReusePlayer} className="flex-1 bg-indigo-500 shadow-lg shadow-indigo-500/20">{t('team.duplicateReuseBtn')}</Button>}
                    </div>
                }
            >
                <div className="space-y-4">
                    <p className="text-sm text-muted">{t('team.duplicateMsg', { name: `${duplicatePlayer?.firstName} ${duplicatePlayer?.lastName}` })}</p>
                    
                    <div className="p-4 bg-surface-hover border border-border rounded-2xl flex items-center gap-4">
                        <div className="w-14 h-14 rounded-full bg-surface border-2 border-indigo-500/30 flex items-center justify-center overflow-hidden">
                            {duplicatePlayer?.imageUrl ? <PlayerPhotoImage photo={duplicatePlayer} /> : <User className="text-muted/60" size={28} />}
                        </div>
                        <div>
                            <p className="font-bold text-foreground">{duplicatePlayer?.firstName} {duplicatePlayer?.lastName}</p>
                            <p className="text-xs text-muted">{duplicatePlayer ? t(`positions.${duplicatePlayer.position}`) : ''} • {t('team.duplicateJoinedTeams', { count: (duplicatePlayer?.teams || []).length })}</p>
                            <div className="flex flex-wrap gap-1 mt-1">
                                {(duplicatePlayer?.teams || []).map(t => (
                                    <span key={t.id} className="text-[9px] px-1.5 py-0.5 rounded bg-indigo-500/10 text-indigo-500 border border-indigo-500/20">{t.name}</span>
                                ))}
                            </div>
                        </div>
                    </div>
                    
                    <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 flex gap-3 items-start">
                        <TrendingUp size={16} className="text-amber-500 mt-1 flex-shrink-0" />
                        <p className="text-xs text-amber-500/80 leading-relaxed">{t('team.duplicateSubMsg')}</p>
                    </div>
                </div>
            </Modal>
        </div>
    );
}
