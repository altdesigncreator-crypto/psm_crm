import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { supabase } from '@/db/supabase';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger, SheetClose } from '@/components/ui/sheet';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { LEAD_STAGES, type Lead, type LeadStage } from '@/types';
import { useAuth } from '@/contexts/AuthContext';
import { useTranslation } from '@/contexts/TranslationContext';
import { enumLabel } from '@/lib/translations';
import { usePageHeader } from '@/contexts/PageHeaderContext';
import { useStatusColors } from '@/hooks/useStatusColors';
import { useProfiles } from '@/hooks/useProfiles';
import { useDepartments } from '@/hooks/useDepartments';
import { useTeams } from '@/hooks/useTeams';
import { useUnqualifiedEnquiries } from '@/hooks/useUnqualifiedEnquiries';
import { usePeriodFilter } from '@/hooks/usePeriodFilter';
import { canEditLead, seesAllDepartments, getDepartmentLabel } from '@/lib/permissions';
import LeadLevelBadge from '@/components/LeadLevelBadge';
import ProjectFilterList from '@/components/ProjectFilterList';
import SaleDetailsDialog from '@/components/SaleDetailsDialog';
import PeriodFilterBar from '@/components/PeriodFilterBar';
import UnqualifiedEnquiryRow from '@/components/enquiries/UnqualifiedEnquiryRow';
import { cacheGet, cacheSetDebounced } from '@/lib/localCache';
import { fetchAllRows } from '@/lib/fetchAllRows';
import { buildProjectIndex, countProjects } from '@/lib/projectNames';
import {
  ArrowRight, Check, ChevronRight, Inbox, Loader2, MoreHorizontal, Search, SlidersHorizontal, X,
} from 'lucide-react';
import { toast } from 'sonner';

// =============================================================================
// Pipeline — one stage at a time.
//
//   [Unqualified 4] | [Qualified 12] [Appointment 8] … [Sold 2] | [Lost 3]
//
//   Qualified · 12
//   ┌───────────────────────────────────────────────────────────────┐
//   │ Aung Ko  A                                [Move to Appointment →] ⋯ │
//   │ 09 451 000 001 · Star City · Ko Min                              │
//   └───────────────────────────────────────────────────────────────┘
//
// The same layout on phone and desktop: pick a stage, work down its list.
// Every row has the same two lines; the one obvious action is the labelled
// "Move to <next stage>" button, and the ⋯ menu holds the other stages.
// =============================================================================

const PIPELINE_CACHE_TTL_MS = 5 * 60 * 1000;
const pipelineCacheKey = (userId: string) => `pipeline-leads:${userId}`;
const PAGE_SIZE = 50;

/** Leads at these stages stay in the system (Leads, Lead Detail, reports)
 * but aren't on the Pipeline: new and just-contacted prospects are worked
 * on the Enquiries page, so the Pipeline starts at Qualified. */
const HIDDEN_STAGES = new Set<LeadStage>(['new', 'contacted']);
const PIPELINE_STAGES = LEAD_STAGES.filter((s) => !HIDDEN_STAGES.has(s.value));
/** Where a lead goes with one tap. Lost isn't "next" for anyone. */
const FORWARD_STAGES: LeadStage[] = PIPELINE_STAGES.map((s) => s.value).filter((s) => s !== 'lost');

/** Enquiries closed as unqualified, or waiting for an admin to confirm.
 * Not leads, so they can't be moved; first tab, as requested. */
const UNQUALIFIED = 'unqualified' as const;
const UNQUALIFIED_COLOR = '#DC2626';
const FALLBACK_COLOR = '#0463CA';
type TabKey = LeadStage | typeof UNQUALIFIED;
/** Outcomes rather than steps: set apart from the stages by a divider. */
const CLOSED_TABS = new Set<TabKey>([UNQUALIFIED, 'lost']);
const TAB_KEYS: TabKey[] = [UNQUALIFIED, ...PIPELINE_STAGES.map((s) => s.value)];
const isTabKey = (v: string | null): v is TabKey => !!v && (TAB_KEYS as string[]).includes(v);

const nextStageOf = (status: LeadStage): LeadStage | null => {
  const i = FORWARD_STAGES.indexOf(status);
  return i >= 0 && i < FORWARD_STAGES.length - 1 ? FORWARD_STAGES[i + 1] : null;
};

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function localDateStr(iso: string) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Most recently touched first: what someone just worked on stays on top. */
const byRecent = (a: { updated_at?: string; created_at: string }, b: { updated_at?: string; created_at: string }) =>
  (b.updated_at ?? b.created_at).localeCompare(a.updated_at ?? a.created_at);

export default function PipelineBoard() {
  const navigate = useNavigate();
  const { user, role, department } = useAuth();
  const { colors: statusColors } = useStatusColors();
  const { nameOf, profiles } = useProfiles();
  const { departments } = useDepartments();
  const { teams, membersOf } = useTeams();
  const { t, lang } = useTranslation();
  usePageHeader(t('pipeline.pageTitle'), t('pipeline.subtitle'));

  // ---- Data -------------------------------------------------------------------
  const cachedLeads = user ? cacheGet<Lead[]>(pipelineCacheKey(user.id), PIPELINE_CACHE_TTL_MS) : undefined;
  const [leads, setLeads] = useState<Lead[]>(cachedLeads ?? []);
  const [loading, setLoading] = useState(cachedLeads === undefined);
  const { enquiries: unqualifiedEnquiries, loading: unqualifiedLoading } = useUnqualifiedEnquiries(user?.id);

  useEffect(() => {
    if (!user) return;
    let active = true;
    const writeCache = (list: Lead[]) => { cacheSetDebounced(pipelineCacheKey(user.id), list); return list; };
    const load = async () => {
      try {
        const rows = await fetchAllRows<Lead>('leads');
        if (active) setLeads(writeCache(rows));
      } catch {
        if (active) toast.error(t('pipeline.loadError'));
      }
      if (active) setLoading(false);
    };
    load();

    const channel = supabase
      .channel('pipeline-board')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'leads' }, (payload) => {
        const row = payload.new as Lead;
        setLeads((prev) => writeCache(prev.some((l) => l.id === row.id) ? prev : [row, ...prev]));
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'leads' }, (payload) => {
        const row = payload.new as Lead;
        setLeads((prev) => writeCache(prev.map((l) => (l.id === row.id ? row : l))));
      })
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'leads' }, (payload) => {
        const oldId = (payload.old as { id: string }).id;
        setLeads((prev) => writeCache(prev.filter((l) => l.id !== oldId)));
      })
      .subscribe();

    return () => { active = false; supabase.removeChannel(channel); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  const currentUser = user ? { id: user.id, role, department } : null;
  const pipelineLeads = useMemo(() => leads.filter((l) => !HIDDEN_STAGES.has(l.status)), [leads]);

  // ---- Filters ----------------------------------------------------------------
  const [searchQuery, setSearchQuery] = useState('');
  const [projectFilters, setProjectFilters] = useState<string[]>([]);
  const [deptFilter, setDeptFilter] = useState('all');
  const [teamFilter, setTeamFilter] = useState('all');
  const [agentFilter, setAgentFilter] = useState('all');
  const [dateFilter, setDateFilter] = useState('');
  // Overall by default: the Pipeline is everything in progress. A month
  // view would silently hide a lead qualified last month.
  const { period, setPeriod, isCurrentPeriod, shiftPeriod, periodLabel, matchesPeriod } = usePeriodFilter({ period: 'overall' });

  // Spelling variants of one project collapse into one option. Built from
  // what the Pipeline shows, so each option's count is what you see.
  const projectIndex = useMemo(
    () => buildProjectIndex(countProjects([...pipelineLeads, ...unqualifiedEnquiries])),
    [pipelineLeads, unqualifiedEnquiries],
  );
  const projectValueSet = useMemo(() => new Set(projectIndex.expand(projectFilters)), [projectIndex, projectFilters]);
  const toggleProjectFilter = (project: string) =>
    setProjectFilters((prev) => (prev.includes(project) ? prev.filter((p) => p !== project) : [...prev, project]));

  const agentOptions = useMemo(() => Array.from(new Set(profiles.map((p) => p.name))).sort(), [profiles]);
  const teamOptions = useMemo(() => teams.filter((tm) => deptFilter === 'all' || tm.department_code === deptFilter), [teams, deptFilter]);
  const teamMemberIds = useMemo(() => (teamFilter === 'all' ? [] : membersOf(teamFilter)), [teamFilter, membersOf]);
  const teamManagerId = useMemo(() => (teamFilter === 'all' ? null : teams.find((tm) => tm.id === teamFilter)?.manager_id ?? null), [teamFilter, teams]);
  const departmentOf = useMemo(() => new Map(profiles.map((p) => [p.id, p.department_code])), [profiles]);

  const filteredLeads = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return pipelineLeads.filter((lead) => (
      (!q || lead.name?.toLowerCase().includes(q) || lead.phone?.includes(q) || nameOf(lead.owner_id).toLowerCase().includes(q))
      && (projectFilters.length === 0 || (!!lead.preferred_project && projectValueSet.has(lead.preferred_project)))
      && (deptFilter === 'all' || lead.department_code === deptFilter)
      && (teamFilter === 'all' || lead.team_id === teamFilter
        || (!!lead.owner_id && (teamMemberIds.includes(lead.owner_id) || lead.owner_id === teamManagerId)))
      && (agentFilter === 'all' || nameOf(lead.owner_id) === agentFilter)
      && (!dateFilter || localDateStr(lead.created_at) === dateFilter)
      && matchesPeriod(lead.created_at)
    ));
  }, [pipelineLeads, searchQuery, projectFilters, projectValueSet, deptFilter, teamFilter, teamMemberIds, teamManagerId, agentFilter, dateFilter, matchesPeriod, nameOf]);

  // The same filters for unqualified enquiries: an enquiry has no
  // department or team of its own, so both follow its assignee.
  const filteredUnqualified = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return unqualifiedEnquiries.filter((enq) => (
      (!q || enq.name?.toLowerCase().includes(q) || enq.phone?.includes(q) || enq.enquiry_no.toLowerCase().includes(q)
        || nameOf(enq.assigned_to).toLowerCase().includes(q))
      && (projectFilters.length === 0 || (!!enq.preferred_project && projectValueSet.has(enq.preferred_project)))
      && (deptFilter === 'all' || departmentOf.get(enq.assigned_to) === deptFilter)
      && (teamFilter === 'all' || teamMemberIds.includes(enq.assigned_to) || enq.assigned_to === teamManagerId)
      && (agentFilter === 'all' || nameOf(enq.assigned_to) === agentFilter)
      && (!dateFilter || localDateStr(enq.created_at) === dateFilter)
      && matchesPeriod(enq.created_at)
    ));
  }, [unqualifiedEnquiries, searchQuery, projectFilters, projectValueSet, deptFilter, departmentOf, teamFilter, teamMemberIds, teamManagerId, agentFilter, dateFilter, matchesPeriod, nameOf]);

  const filterChips = [
    { key: 'period', label: period !== 'overall' ? periodLabel : '', clear: () => setPeriod('overall') },
    { key: 'dept', label: deptFilter !== 'all' ? getDepartmentLabel(deptFilter) : '', clear: () => setDeptFilter('all') },
    { key: 'team', label: teamFilter !== 'all' ? (teamOptions.find((tm) => tm.id === teamFilter)?.name ?? '') : '', clear: () => setTeamFilter('all') },
    { key: 'agent', label: agentFilter !== 'all' ? agentFilter : '', clear: () => setAgentFilter('all') },
    { key: 'date', label: dateFilter, clear: () => setDateFilter('') },
    ...projectFilters.map((p) => ({ key: `project-${p}`, label: p, clear: () => toggleProjectFilter(p) })),
  ].filter((c) => c.label);
  const filtersActive = filterChips.length > 0 || !!searchQuery.trim();
  const clearFilters = () => {
    setSearchQuery(''); setProjectFilters([]); setDeptFilter('all'); setTeamFilter('all'); setAgentFilter('all'); setDateFilter(''); setPeriod('overall');
  };

  // ---- Stage tabs ---------------------------------------------------------------
  const stageLabel = (stage: LeadStage) => enumLabel('stage', stage, LEAD_STAGES.find((s) => s.value === stage)?.label ?? stage, lang);
  const leadsByStage = useMemo(() => {
    const map = new Map<LeadStage, Lead[]>();
    for (const l of filteredLeads) map.set(l.status, [...(map.get(l.status) ?? []), l]);
    for (const list of map.values()) list.sort(byRecent);
    return map;
  }, [filteredLeads]);
  const unqualifiedSorted = useMemo(() => [...filteredUnqualified].sort(byRecent), [filteredUnqualified]);

  const tabs = useMemo(() => [
    { key: UNQUALIFIED as TabKey, label: t('pipeline.unqualified'), color: UNQUALIFIED_COLOR, count: filteredUnqualified.length },
    ...PIPELINE_STAGES.map((s) => ({
      key: s.value as TabKey, label: stageLabel(s.value), color: statusColors[s.value] || FALLBACK_COLOR, count: leadsByStage.get(s.value)?.length ?? 0,
    })),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [filteredUnqualified.length, leadsByStage, statusColors, lang, t]);

  // The open tab lives in the URL (?stage=…): Back and shared links land on it.
  const [searchParams, setSearchParams] = useSearchParams();
  const stageParam = searchParams.get('stage');
  const activeTab: TabKey = isTabKey(stageParam) ? stageParam : UNQUALIFIED;
  const selectTab = (key: TabKey) => {
    const next = new URLSearchParams(searchParams);
    next.set('stage', key);
    setSearchParams(next, { replace: true });
  };
  const [shown, setShown] = useState(PAGE_SIZE);
  useEffect(() => { setShown(PAGE_SIZE); }, [activeTab, searchQuery, filterChips.length, period]);

  // ---- Moving a lead --------------------------------------------------------------
  // Optimistic: the row leaves the list at once and comes back if the save
  // fails. Sold needs the sale amount + commission, so it opens that dialog.
  const [saleLead, setSaleLead] = useState<Lead | null>(null);
  const [movingId, setMovingId] = useState<string | null>(null);

  const moveLead = async (lead: Lead, to: LeadStage, { undoable = true } = {}) => {
    if (to === lead.status) return;
    if (to === 'sold') { setSaleLead(lead); return; }
    const from = lead.status;
    const setStatus = (status: LeadStage) => setLeads((prev) => prev.map((l) => (l.id === lead.id ? { ...l, status } : l)));
    setStatus(to);
    setMovingId(lead.id);
    const { error } = await supabase.from('leads').update({ status: to }).eq('id', lead.id);
    setMovingId(null);
    if (error) {
      setStatus(from);
      toast.error(t('leadDetail.stageUpdateError'));
      return;
    }
    toast.success(t('pipeline.movedToast').replace('{name}', lead.name).replace('{stage}', stageLabel(to)), undoable && from !== 'sold'
      ? { action: { label: t('pipeline.undo'), onClick: () => moveLead({ ...lead, status: to }, from, { undoable: false }) } }
      : undefined);
  };

  // ---- Render -------------------------------------------------------------------------
  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <Loader2 className="w-7 h-7 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const tab = tabs.find((x) => x.key === activeTab) ?? tabs[0];
  const activeLeads = activeTab === UNQUALIFIED ? [] : (leadsByStage.get(activeTab) ?? []);
  const activeCount = activeTab === UNQUALIFIED ? unqualifiedSorted.length : activeLeads.length;
  const nextStage = activeTab === UNQUALIFIED ? null : nextStageOf(activeTab);
  const totalShown = filteredLeads.length + filteredUnqualified.length;

  return (
    <div className="animate-fade-in-up space-y-4 max-w-5xl">
      <h1 className="md:hidden text-xl font-semibold text-foreground">{t('pipeline.pageTitle')}</h1>

      {/* Controls: search, period, and the rest behind one Filters button. */}
      <div className="flex items-center gap-2">
        <div className="relative flex-1 min-w-0">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
          <Input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t('leads.searchPlaceholder')}
            aria-label={t('leads.searchPlaceholder')}
            className="h-11 pl-10 pr-9 rounded-full bg-card"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label={t('pipeline.clearSearch')}
              className="absolute right-2 top-1/2 -translate-y-1/2 w-7 h-7 flex items-center justify-center rounded-full text-muted-foreground hover:bg-muted"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
        <Sheet>
          <SheetTrigger asChild>
            <Button variant="outline" className="h-11 rounded-full gap-2 px-3 sm:px-4 shrink-0" aria-label={t('leads.filters')}>
              <SlidersHorizontal className="w-4 h-4" />
              <span className="hidden sm:inline">{t('leads.filters')}</span>
              {filterChips.length > 0 && (
                <span className="min-w-5 h-5 px-1 rounded-full bg-primary text-primary-foreground text-[11px] font-semibold flex items-center justify-center tabular-nums">
                  {filterChips.length}
                </span>
              )}
            </Button>
          </SheetTrigger>
          <SheetContent side="right" className="w-full sm:max-w-md flex flex-col p-0">
            <SheetHeader className="px-6 pt-6 pb-4 border-b border-border">
              <SheetTitle className="text-base font-semibold">{t('leads.filters')}</SheetTitle>
            </SheetHeader>
            <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
              <div className="space-y-2">
                <p className="text-sm font-medium text-foreground">{t('pipeline.period')}</p>
                <PeriodFilterBar period={period} setPeriod={setPeriod} periodLabel={periodLabel} isCurrentPeriod={isCurrentPeriod} shiftPeriod={shiftPeriod} />
              </div>
              {seesAllDepartments(role) && (
                <FilterSelect
                  label={t('leads.filter.department')} value={deptFilter} onChange={setDeptFilter} allLabel={t('leads.filter.allDepartments')}
                  options={departments.map((d) => ({ value: d.code, label: getDepartmentLabel(d.code) }))}
                />
              )}
              {teamOptions.length > 0 && (
                <FilterSelect
                  label={t('leads.filter.team')} value={teamFilter} onChange={setTeamFilter} allLabel={t('leads.filter.allTeams')}
                  options={teamOptions.map((tm) => ({ value: tm.id, label: tm.name }))}
                />
              )}
              <FilterSelect
                label={t('leads.filter.salesPerson')} value={agentFilter} onChange={setAgentFilter} allLabel={t('leads.filter.allSalesPeople')}
                options={agentOptions.map((a) => ({ value: a, label: a }))}
              />
              <div className="space-y-2">
                <label htmlFor="pipeline-date" className="text-sm font-medium text-foreground">{t('leads.filter.dateAdded')}</label>
                <div className="flex items-center gap-2">
                  <Input id="pipeline-date" type="date" value={dateFilter} max={todayStr()} onChange={(e) => setDateFilter(e.target.value)} className="h-11" />
                  {dateFilter && (
                    <Button variant="ghost" size="icon" className="h-11 w-11 shrink-0" onClick={() => setDateFilter('')} aria-label={t('leads.filter.clearShowAllDates')}>
                      <X className="w-4 h-4" />
                    </Button>
                  )}
                </div>
              </div>
              <ProjectFilterList groups={projectIndex.groups} selected={projectFilters} onToggle={toggleProjectFilter} onClear={() => setProjectFilters([])} />
            </div>
            <div className="px-6 py-4 border-t border-border flex gap-2">
              <Button variant="ghost" className="flex-1 h-11" onClick={clearFilters} disabled={!filtersActive}>{t('pipeline.clearFilters')}</Button>
              <SheetClose asChild>
                <Button className="flex-1 h-11">{t('pipeline.showResults').replace('{n}', String(totalShown))}</Button>
              </SheetClose>
            </div>
          </SheetContent>
        </Sheet>
      </div>

      {filterChips.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {filterChips.map((c) => (
            <button
              key={c.key}
              type="button"
              onClick={c.clear}
              className="inline-flex items-center gap-1 h-8 px-3 rounded-full bg-primary/10 text-primary text-xs font-medium hover:bg-primary/15"
            >
              {c.label} <X className="w-3 h-3" />
            </button>
          ))}
          <button type="button" onClick={clearFilters} className="h-8 px-2 text-xs font-medium text-muted-foreground hover:text-foreground">
            {t('pipeline.clearFilters')}
          </button>
        </div>
      )}

      {/* Stage tabs: the whole funnel's counts, and the one place to switch stage. */}
      <div className="-mx-4 px-4 md:mx-0 md:px-0 overflow-x-auto">
        <div role="tablist" aria-label={t('pipeline.stages')} className="flex items-center gap-1.5 w-max pb-1">
          {tabs.map((x, i) => {
            const selected = x.key === tab.key;
            const divider = i > 0 && CLOSED_TABS.has(x.key) !== CLOSED_TABS.has(tabs[i - 1].key);
            return (
              <div key={x.key} className="flex items-center gap-1.5">
                {divider && <span aria-hidden className="w-px h-6 bg-border mx-1" />}
                <button
                  type="button"
                  role="tab"
                  id={`pipeline-tab-${x.key}`}
                  aria-selected={selected}
                  aria-controls="pipeline-panel"
                  onClick={() => selectTab(x.key)}
                  className={`flex items-center gap-2 h-10 px-3.5 rounded-full text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                    selected ? 'bg-foreground text-background' : 'bg-card text-muted-foreground ring-1 ring-border hover:text-foreground'
                  }`}
                >
                  <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: x.color }} aria-hidden />
                  {x.label}
                  <span className={`text-xs tabular-nums ${selected ? 'opacity-80' : 'opacity-70'}`}>{x.count}</span>
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* The selected stage as one list. */}
      <section id="pipeline-panel" role="tabpanel" aria-labelledby={`pipeline-tab-${tab.key}`} className="space-y-2">
        <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-0.5 sm:gap-3 px-1">
          <h2 className="text-base font-semibold text-foreground">
            {tab.label} <span className="text-muted-foreground font-normal tabular-nums">· {activeCount}</span>
          </h2>
          {activeTab === UNQUALIFIED && <p className="text-xs text-muted-foreground">{t('pipeline.unqualifiedHint')}</p>}
        </div>

        {activeCount === 0 ? (
          <div className="flex flex-col items-center justify-center py-14 text-center rounded-2xl border border-dashed border-border bg-card">
            {activeTab === UNQUALIFIED && unqualifiedLoading ? (
              <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
            ) : (
              <>
                <Inbox className="w-8 h-8 text-muted-foreground/50 mb-2" />
                <p className="text-sm font-medium text-foreground">
                  {filtersActive ? t('pipeline.noMatches') : activeTab === UNQUALIFIED ? t('pipeline.noUnqualified') : t('pipeline.noLeads')}
                </p>
                {filtersActive && <Button variant="link" size="sm" onClick={clearFilters}>{t('pipeline.clearFilters')}</Button>}
              </>
            )}
          </div>
        ) : (
          <>
            <ul className="rounded-2xl border border-border/70 bg-card divide-y divide-border/70 overflow-hidden">
              {activeTab === UNQUALIFIED
                ? unqualifiedSorted.slice(0, shown).map((enq) => (
                  <UnqualifiedEnquiryRow
                    key={enq.id}
                    enquiry={enq}
                    ownerName={nameOf(enq.assigned_to)}
                    onOpen={() => navigate(`/enquiries?q=${encodeURIComponent(enq.enquiry_no)}`)}
                  />
                ))
                : activeLeads.slice(0, shown).map((lead) => (
                  <LeadRow
                    key={lead.id}
                    lead={lead}
                    ownerName={lead.owner_id ? nameOf(lead.owner_id) : t('leadDetail.unassigned')}
                    editable={canEditLead(currentUser, { ownerId: lead.owner_id, departmentCode: lead.department_code })}
                    nextStage={nextStage}
                    stageLabel={stageLabel}
                    busy={movingId === lead.id}
                    onOpen={() => navigate(`/lead/${lead.id}`)}
                    onMove={(to) => moveLead(lead, to)}
                  />
                ))}
            </ul>
            {activeCount > shown && (
              <div className="flex justify-center pt-1">
                <Button variant="outline" className="rounded-full" onClick={() => setShown((n) => n + PAGE_SIZE)}>
                  {t('pipeline.showMore').replace('{n}', String(Math.min(PAGE_SIZE, activeCount - shown)))}
                </Button>
              </div>
            )}
          </>
        )}
      </section>

      <p className="text-xs text-muted-foreground px-1">{t('pipeline.earlyStagesNote')}</p>

      <SaleDetailsDialog
        lead={saleLead}
        onOpenChange={(open) => { if (!open) setSaleLead(null); }}
        onSaved={(saved) => setLeads((prev) => prev.map((l) => (l.id === saved.id ? { ...l, ...saved } : l)))}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Rows — the same two lines for every row:
//   Name  [badge]                                        [action]
//   Phone · Project · Owner
// ---------------------------------------------------------------------------

function RowShell({ title, badge, detail, action, footer, onOpen, ariaLabel }: {
  title: string;
  badge: React.ReactNode;
  detail: string;
  /** Right-hand side on every screen size (⋯ menu or a chevron). */
  action: React.ReactNode;
  /** Optional primary action: under the text on phones, before `action` from sm up. */
  footer?: React.ReactNode;
  onOpen: () => void;
  ariaLabel: string;
}) {
  return (
    <li className="px-4 py-3 hover:bg-muted/40 transition-colors">
      <div className="flex items-center gap-2">
        <button type="button" onClick={onOpen} aria-label={ariaLabel} className="flex-1 min-w-0 text-left focus-visible:outline-none focus-visible:underline">
          <span className="flex items-center gap-2 min-w-0">
            <span className="truncate text-sm font-semibold text-foreground">{title}</span>
            <span className="shrink-0">{badge}</span>
          </span>
          <span className="block mt-0.5 truncate text-xs text-muted-foreground tabular-nums">{detail}</span>
        </button>
        {footer && <div className="hidden sm:block shrink-0">{footer}</div>}
        <div className="shrink-0">{action}</div>
      </div>
      {footer && <div className="sm:hidden mt-0.5 -ml-2 -mb-1">{footer}</div>}
    </li>
  );
}

function LeadRow({ lead, ownerName, editable, nextStage, stageLabel, busy, onOpen, onMove }: {
  lead: Lead;
  ownerName: string;
  editable: boolean;
  nextStage: LeadStage | null;
  stageLabel: (stage: LeadStage) => string;
  busy: boolean;
  onOpen: () => void;
  onMove: (to: LeadStage) => void;
}) {
  const { t } = useTranslation();
  const detail = [lead.phone || t('leads.noPhone'), lead.preferred_project, ownerName].filter(Boolean).join(' · ');
  const moveLabel = nextStage ? t('pipeline.moveToNamed').replace('{stage}', stageLabel(nextStage)) : '';

  const footer = editable && nextStage ? (
    <Button
      size="sm"
      variant="ghost"
      disabled={busy}
      onClick={() => onMove(nextStage)}
      className="h-8 min-h-0 px-2 gap-1.5 text-xs font-medium text-primary hover:text-primary hover:bg-primary/10"
    >
      {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
      {moveLabel} <ArrowRight className="w-3.5 h-3.5 shrink-0" />
    </Button>
  ) : undefined;

  const action = !editable ? (
    <ChevronRight className="w-4 h-4 text-muted-foreground" aria-hidden />
  ) : (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="icon" variant="ghost" className="h-8 w-8 min-h-0 rounded-full text-muted-foreground" aria-label={t('pipeline.moveToStage')} disabled={busy}>
          <MoreHorizontal className="w-4 h-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">{t('pipeline.moveToStage')}</DropdownMenuLabel>
        {PIPELINE_STAGES.map((s) => (
          <DropdownMenuItem key={s.value} disabled={s.value === lead.status} onSelect={() => onMove(s.value)} className="gap-2">
            <span className="w-4 flex justify-center">{s.value === lead.status && <Check className="w-3.5 h-3.5" />}</span>
            {stageLabel(s.value)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <RowShell
      title={lead.name}
      badge={<LeadLevelBadge grade={lead.lead_grade} compact />}
      detail={detail}
      footer={footer}
      action={action}
      onOpen={onOpen}
      ariaLabel={lead.name}
    />
  );
}

function FilterSelect({ label, value, onChange, allLabel, options }: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  allLabel: string;
  options: { value: string; label: string }[];
}) {
  return (
    <div className="space-y-2">
      <label className="text-sm font-medium text-foreground">{label}</label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger className="w-full h-11"><SelectValue /></SelectTrigger>
        <SelectContent className="max-h-80">
          <SelectItem value="all">{allLabel}</SelectItem>
          {options.map((o) => (<SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>))}
        </SelectContent>
      </Select>
    </div>
  );
}
