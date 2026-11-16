import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { supabase } from '@/db/supabase';
import { useAuth } from '@/contexts/AuthContext';
import { useTranslation } from '@/contexts/TranslationContext';
import { usePageHeader } from '@/contexts/PageHeaderContext';
import { useProfiles } from '@/hooks/useProfiles';
import { useTeams } from '@/hooks/useTeams';
import { usePeriodFilter, type Period } from '@/hooks/usePeriodFilter';
import PeriodFilterBar from '@/components/PeriodFilterBar';
import {
  canAssignEnquiry, canActOnEnquiry, canEditEnquiry, canDeleteEnquiry, canReviewUnqualified, hasPermission, getRoleLabel, getDepartmentLabel,
  type CurrentUser,
} from '@/lib/permissions';
import MarkUnqualifiedDialog from '@/components/enquiries/MarkUnqualifiedDialog';
import ReviewUnqualifiedDialog from '@/components/enquiries/ReviewUnqualifiedDialog';
import { ENQUIRY_STATUSES, type Enquiry, type EnquiryStatus, type EnquiryCategory } from '@/types';
import { useEnquirySources } from '@/hooks/useEnquirySources';
import { buildSourceGroups, groupOfKey, sourceOfKey, SOURCE_KEY_SEP, type SourceGroup } from '@/lib/sources';
import { branchOfDepartment } from '@/lib/departments';
import { SourceFilterSelect, SourcePicker } from '@/components/ManagedListSelect';
import ProjectNameInput, { normalizeProjectName } from '@/components/ProjectNameInput';
import { enumLabel } from '@/lib/translations';
import { notifyUser } from '@/lib/notifyUser';
import { fetchAllRows } from '@/lib/fetchAllRows';
import { buildHaystack, highlightPattern, matchesQuery, parseQuery, snippetAround } from '@/lib/textSearch';
import HighlightedText from '@/components/HighlightedText';
import { useProjectIndex } from '@/hooks/useProjectNames';
import { attributeEnquiry, UNSPECIFIED } from '@/lib/projectInsights';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Sheet, SheetClose, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  Inbox, Plus, Loader2, Phone as PhoneIcon, Search, ArrowRight, ExternalLink, Wallet, MessageSquare, Share2,
  Pencil, Trash2, SlidersHorizontal, Filter, X, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Timer, Building2, Home,
  PhoneCall, ShieldAlert, ShieldCheck, Hourglass, Info,
} from 'lucide-react';
import { toast } from 'sonner';

const STATUS_STYLES: Record<EnquiryStatus, { bg: string; text: string }> = {
  pending: { bg: 'bg-warning/10', text: 'text-warning' },
  accepted: { bg: 'bg-info/10', text: 'text-info' },
  unqualified_pending: { bg: 'bg-orange-500/10', text: 'text-orange-700 dark:text-orange-300' },
  unqualified: { bg: 'bg-destructive/10', text: 'text-destructive' },
  completed: { bg: 'bg-success/10', text: 'text-success' },
};

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** Created → completed, as the two largest non-zero units ("2d 4h", "3h 15m"). */
function formatDuration(fromIso: string, toIso: string, t: (key: string) => string): string {
  const totalMinutes = Math.max(0, Math.round((new Date(toIso).getTime() - new Date(fromIso).getTime()) / 60000));
  const parts = [
    { value: Math.floor(totalMinutes / 1440), unit: t('enquiries.durationDay') },
    { value: Math.floor((totalMinutes % 1440) / 60), unit: t('enquiries.durationHour') },
    { value: totalMinutes % 60, unit: t('enquiries.durationMinute') },
  ];
  const firstNonZero = parts.findIndex((p) => p.value > 0);
  if (firstNonZero === -1) return `0${t('enquiries.durationMinute')}`;
  return parts.slice(firstNonZero, firstNonZero + 2).filter((p) => p.value > 0).map((p) => `${p.value}${p.unit}`).join(' ');
}

const categoryOf = (enq: Enquiry): EnquiryCategory => enq.category ?? 'condo';

// Same hues as the Dashboard's Condo / House & Land tiles, so a category reads the same everywhere.
const CATEGORY_STYLES: Record<EnquiryCategory, { cls: string; labelKey: string; Icon: typeof Building2 }> = {
  condo: { cls: 'bg-sky-500/10 text-sky-700 dark:text-sky-300', labelKey: 'enquiries.categoryCondo', Icon: Building2 },
  house_land: { cls: 'bg-amber-500/10 text-amber-700 dark:text-amber-300', labelKey: 'enquiries.categoryHouseLand', Icon: Home },
};

function CategoryBadge({ category }: { category: EnquiryCategory }) {
  const { t } = useTranslation();
  const { cls, labelKey, Icon } = CATEGORY_STYLES[category];
  return (
    <span className={`inline-flex items-center gap-1 shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${cls}`}>
      <Icon className="w-3 h-3" />
      {t(labelKey)}
    </span>
  );
}

/** Exactly the three fields the business asked for — Enquiry ID, Assigned
 * To, Created Date — nothing else (no phone/budget/message: this goes into
 * a shared team group chat, not a 1:1). */
function buildViberShareText(enq: { enquiry_no: string; created_at: string }, assigneeName: string, t: (key: string) => string): string {
  return [
    `${t('enquiries.viberEnquiryId')}: ${enq.enquiry_no}`,
    `${t('enquiries.viberAssignedTo')}: ${assigneeName}`,
    `${t('enquiries.viberCreated')}: ${formatDate(enq.created_at)}`,
  ].join('\n');
}

/** Viber's `forward` deep link opens the native app's own share/forward
 * picker so the person chooses which group to post into — there's no
 * public API for posting into an arbitrary existing group chat without
 * standing up and adding a Viber bot to it, so this is the reliable,
 * zero-setup path. Must be called from a real click handler (not after an
 * `await`) or browsers treat it as an unsolicited popup and block it. */
function openViberShare(text: string) {
  window.open(`viber://forward?text=${encodeURIComponent(text)}`, '_blank');
}

interface EnquiriesListUiState {
  search: string;
  statusFilter: 'all' | EnquiryStatus;
  categoryFilter: 'all' | EnquiryCategory;
  sourceFilter: string;
  projectFilter: string;
  teamFilter: string;
  assigneeFilter: string;
  period: Period;
  selectedMonth: number;
  selectedYear: number;
  page: number;
  pageSize: number;
}

const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

// Module-level so filters survive navigating to Convert-to-Lead / View Lead and back.
let cachedListState: EnquiriesListUiState | null = null;

interface EnquiryFilterFieldsProps {
  statusFilter: 'all' | EnquiryStatus;
  setStatusFilter: (v: 'all' | EnquiryStatus) => void;
  showStatus: boolean;
  categoryFilter: 'all' | EnquiryCategory;
  setCategoryFilter: (v: 'all' | EnquiryCategory) => void;
  sourceFilter: string;
  setSourceFilter: (v: string) => void;
  sourceGroups: SourceGroup[];
  sourceCounts: Map<string, number>;
  projectFilter: string;
  setProjectFilter: (v: string) => void;
  projectOptions: { value: string; label: string; count: number }[];
  showStaffFilters: boolean;
  teamFilter: string;
  onTeamChange: (v: string) => void;
  teamOptions: { id: string; name: string }[];
  assigneeFilter: string;
  setAssigneeFilter: (v: string) => void;
  assigneeOptions: { id: string; name: string }[];
}

function EnquiryFilterFields({
  statusFilter, setStatusFilter, showStatus, categoryFilter, setCategoryFilter, sourceFilter, setSourceFilter, sourceGroups, sourceCounts,
  projectFilter, setProjectFilter, projectOptions, showStaffFilters, teamFilter, onTeamChange, teamOptions, assigneeFilter, setAssigneeFilter, assigneeOptions,
}: EnquiryFilterFieldsProps) {
  const { t, lang } = useTranslation();
  return (
    <>
      {showStatus && (
        <div className="space-y-2">
          <label className="text-sm font-medium text-foreground">{t('leads.filter.status')}</label>
          <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as 'all' | EnquiryStatus)}>
            <SelectTrigger className="w-full h-12"><SelectValue placeholder={t('leads.filter.selectStatus')} /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t('enquiries.allStatuses')}</SelectItem>
              {ENQUIRY_STATUSES.map((s) => (
                <SelectItem key={s.value} value={s.value}>{enumLabel('enquiryStatus', s.value, s.label, lang)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      {showStatus && (
        <div className="space-y-2">
          <label className="text-sm font-medium text-foreground">{t('enquiries.sourceCategory')}</label>
          <Select value={categoryFilter} onValueChange={(v) => setCategoryFilter(v as 'all' | EnquiryCategory)}>
            <SelectTrigger className="w-full h-12"><SelectValue placeholder={t('enquiries.selectSourceCategory')} /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t('enquiries.allCategories')}</SelectItem>
              <SelectItem value="condo">{t('enquiries.categoryCondo')}</SelectItem>
              <SelectItem value="house_land">{t('enquiries.categoryHouseLand')}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}
      <div className="space-y-2">
        <label className="text-sm font-medium text-foreground">{t('addLead.leadSource')}</label>
        <SourceFilterSelect value={sourceFilter} onChange={setSourceFilter} groups={sourceGroups} counts={sourceCounts} allLabel={t('enquiries.allSources')} className="w-full h-12" />
      </div>
      <div className="space-y-2">
        <label className="text-sm font-medium text-foreground">{t('leads.filter.project')}</label>
        <Select value={projectFilter} onValueChange={setProjectFilter}>
          <SelectTrigger className="w-full h-12"><SelectValue placeholder={t('enquiries.allProjects')} /></SelectTrigger>
          <SelectContent className="max-h-80">
            <SelectItem value="all">{t('enquiries.allProjects')}</SelectItem>
            {projectOptions.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                <span className="flex items-center justify-between gap-3 w-full">
                  <span className={o.value === UNSPECIFIED ? 'italic text-muted-foreground' : ''}>{o.label}</span>
                  <span className="text-xs text-muted-foreground tabular-nums">{o.count}</span>
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {showStaffFilters && teamOptions.length > 0 && (
        <div className="space-y-2">
          <label className="text-sm font-medium text-foreground">{t('leads.filter.team')}</label>
          <Select value={teamFilter} onValueChange={onTeamChange}>
            <SelectTrigger className="w-full h-12"><SelectValue placeholder={t('leads.filter.selectTeam')} /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t('leads.filter.allTeams')}</SelectItem>
              {teamOptions.map((tm) => (<SelectItem key={tm.id} value={tm.id}>{tm.name}</SelectItem>))}
            </SelectContent>
          </Select>
        </div>
      )}
      {showStaffFilters && (
        <div className="space-y-2">
          <label className="text-sm font-medium text-foreground">{t('leads.filter.salesPerson')}</label>
          <Select value={assigneeFilter} onValueChange={setAssigneeFilter}>
            <SelectTrigger className="w-full h-12"><SelectValue placeholder={t('leads.filter.selectSalesPerson')} /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t('leads.filter.allSalesPeople')}</SelectItem>
              {assigneeOptions.map((a) => (<SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>))}
            </SelectContent>
          </Select>
        </div>
      )}
    </>
  );
}

export default function Enquiries() {
  const navigate = useNavigate();
  const { user, role, department } = useAuth();
  const { t, lang } = useTranslation();
  const { profiles, nameOf } = useProfiles();
  usePageHeader(t('enquiries.title'), t('enquiries.subtitle'));

  const currentUser: CurrentUser | null = user ? { id: user.id, role, department } : null;
  const canAssign = canAssignEnquiry(currentUser);

  const [enquiries, setEnquiries] = useState<Enquiry[]>([]);
  const [loading, setLoading] = useState(true);

  // Initial load, realtime events and window focus can all fire overlapping
  // fetches; only the latest one may write state.
  const fetchSeqRef = useRef(0);

  const fetchEnquiries = async () => {
    const seq = ++fetchSeqRef.current;
    try {
      // RLS already scopes this (department-wide for admin, mine only for
      // manager/sale); the assigned_to filter mirrors that for the non-admin view.
      const rows = await fetchAllRows<Enquiry>('enquiries');
      if (seq !== fetchSeqRef.current) return;
      setEnquiries(!canAssign && user ? rows.filter((e) => e.assigned_to === user.id) : rows);
    } catch (err) {
      if (seq === fetchSeqRef.current) console.error('Failed to load enquiries:', err);
    } finally {
      if (seq === fetchSeqRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    if (!user) return;
    setLoading(true);
    fetchEnquiries();

    // Postgres_changes rides the same WebSocket the whole session — on a
    // phone, backgrounding the tab/PWA for a while lets the OS throttle or
    // drop that socket, and it doesn't always resubscribe the instant the
    // tab comes back to the front. Refetching on visibility/focus (the same
    // "trust nothing, re-check on foreground" pattern Gmail/Slack use) means
    // stale data self-heals the moment someone actually looks at the page,
    // instead of depending entirely on the socket having survived.
    const refetchOnForeground = () => {
      if (document.visibilityState === 'visible') fetchEnquiries();
    };
    document.addEventListener('visibilitychange', refetchOnForeground);
    window.addEventListener('focus', refetchOnForeground);

    const channel = supabase
      .channel(`enquiries-page-${user.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'enquiries' }, () => fetchEnquiries())
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          // Covers the gap between "socket dropped while backgrounded" and
          // "resubscribed" — any change missed in that window is picked up
          // by this one extra fetch instead of silently staying stale.
          fetchEnquiries();
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          console.error('Enquiries realtime subscription lost:', status);
        }
      });

    return () => {
      document.removeEventListener('visibilitychange', refetchOnForeground);
      window.removeEventListener('focus', refetchOnForeground);
      supabase.removeChannel(channel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, canAssign]);

  const { teams, membersOf } = useTeams();
  // The Dashboard's Condo / House & Land tiles link here with ?category=…,
  // which wins over whatever category was cached from the last visit.
  // Project Insights links with ?project=…&period=…&month=…&year=… — a
  // fresh intent, so the cached filters are dropped entirely for it — or
  // with ?q=ENQ-… to open one enquiry (any period, every filter cleared).
  const [searchParams] = useSearchParams();
  const urlCategory = searchParams.get('category');
  const urlProject = searchParams.get('project');
  const urlPeriod = searchParams.get('period');
  const urlQuery = searchParams.get('q');
  const restoredState = urlProject || urlQuery ? null : cachedListState;
  const linkedPeriod = urlPeriod === 'monthly' || urlPeriod === 'yearly' || urlPeriod === 'overall'
    ? { period: urlPeriod, selectedMonth: Number(searchParams.get('month') ?? new Date().getMonth()), selectedYear: Number(searchParams.get('year') ?? new Date().getFullYear()) } as const
    : undefined;
  const [search, setSearch] = useState(() => urlQuery ?? restoredState?.search ?? '');
  const [statusFilter, setStatusFilter] = useState<'all' | EnquiryStatus>(() => restoredState?.statusFilter ?? 'all');
  const [categoryFilter, setCategoryFilterState] = useState<'all' | EnquiryCategory>(() =>
    urlCategory === 'condo' || urlCategory === 'house_land' ? urlCategory : restoredState?.categoryFilter ?? 'all');
  const [sourceFilter, setSourceFilter] = useState(() => {
    const cached = restoredState?.sourceFilter ?? 'all';
    // Drop a cached source from the other category rather than filtering to nothing.
    return urlCategory && cached !== 'all' && !cached.startsWith(`${urlCategory}${SOURCE_KEY_SEP}`) ? 'all' : cached;
  });
  const [projectFilter, setProjectFilter] = useState(() => urlProject ?? restoredState?.projectFilter ?? 'all');
  const [teamFilter, setTeamFilter] = useState(() => restoredState?.teamFilter ?? 'all');
  const [assigneeFilter, setAssigneeFilter] = useState(() => restoredState?.assigneeFilter ?? 'all');
  // Defaults to Overall rather than Monthly: this is a work queue, and a
  // month-scoped default would hide still-pending enquiries from last month.
  const {
    period, setPeriod, selectedMonth, selectedYear, isCurrentPeriod, shiftPeriod, periodLabel, matchesPeriod,
  } = usePeriodFilter(linkedPeriod ?? restoredState ?? { period: 'overall' });

  const [page, setPage] = useState(() => restoredState?.page ?? 1);
  const [pageSize, setPageSize] = useState(() => restoredState?.pageSize ?? 20);

  useEffect(() => {
    cachedListState = { search, statusFilter, categoryFilter, sourceFilter, projectFilter, teamFilter, assigneeFilter, period, selectedMonth, selectedYear, page, pageSize };
  }, [search, statusFilter, categoryFilter, sourceFilter, projectFilter, teamFilter, assigneeFilter, period, selectedMonth, selectedYear, page, pageSize]);

  // Skips the first run so a page restored from cachedListState isn't reset on mount.
  const isFirstFilterRunRef = useRef(true);
  useEffect(() => {
    if (isFirstFilterRunRef.current) { isFirstFilterRunRef.current = false; return; }
    setPage(1);
  }, [search, statusFilter, categoryFilter, sourceFilter, projectFilter, teamFilter, assigneeFilter, period, selectedMonth, selectedYear, pageSize]);

  // Staff-level filters only make sense for people who see more than their own queue.
  const showStaffFilters = canAssign;

  const teamOptions = useMemo(() => teams.filter((tm) => tm.is_active), [teams]);

  // Enquiries carry no team_id, so a team matches by who they're assigned to:
  // the team's manager plus its members.
  const teamAssigneeIds = useMemo(() => {
    if (teamFilter === 'all') return null;
    const managerId = teams.find((tm) => tm.id === teamFilter)?.manager_id;
    return new Set([...membersOf(teamFilter), ...(managerId ? [managerId] : [])]);
  }, [teamFilter, teams, membersOf]);

  // Only the assignees who actually have an enquiry right now — cheaper to
  // scan and more useful than listing every manager/sales person, most of
  // whom would show up empty. Narrowed to the selected team, if any.
  const assigneeOptions = useMemo(() => {
    const ids = Array.from(new Set(enquiries.map((e) => e.assigned_to)))
      .filter((id) => !teamAssigneeIds || teamAssigneeIds.has(id));
    return ids.map((id) => ({ id, name: nameOf(id) })).sort((a, b) => a.name.localeCompare(b.name));
  }, [enquiries, nameOf, teamAssigneeIds]);

  const handleTeamChange = (teamId: string) => {
    setTeamFilter(teamId);
    if (teamId === 'all' || assigneeFilter === 'all') return;
    const managerId = teams.find((tm) => tm.id === teamId)?.manager_id;
    if (assigneeFilter !== managerId && !membersOf(teamId).includes(assigneeFilter)) setAssigneeFilter('all');
  };

  // Managed in Settings → Lead sources — the same list, groups and filter
  // as the Leads page (lib/sources, components/SourceSelect).
  const { byCategory: enquirySources } = useEnquirySources();
  const sourceGroups = useMemo<SourceGroup[]>(() => buildSourceGroups(
    enquirySources,
    enquiries.map((e) => e.source),
    { condo: t('enquiries.categoryCondo'), house_land: t('enquiries.categoryHouseLand'), other: t('enquiries.otherSources') },
    categoryFilter === 'all' ? null : categoryFilter,
  ), [enquiries, enquirySources, t, categoryFilter]);
  const sourceCounts = useMemo(() => {
    const counts = new Map<string, number>();
    enquiries.forEach((e) => { if (e.source) counts.set(e.source, (counts.get(e.source) ?? 0) + 1); });
    return counts;
  }, [enquiries]);

  // Keeps the source filter inside the chosen category — a Condo-only source
  // left selected under House & Land would silently match nothing.
  const setCategoryFilter = (category: 'all' | EnquiryCategory) => {
    setCategoryFilterState(category);
    if (category === 'all' || sourceFilter === 'all') return;
    const sourceGroup = groupOfKey(sourceFilter);
    if (sourceGroup !== category && sourceGroup !== 'other') setSourceFilter('all');
  };

  const selectedSource = sourceFilter === 'all' ? null : sourceOfKey(sourceFilter);

  // Search covers name, phone, enquiry number, assignee and the message.
  // Each row's searchable text is normalized once per data change, and the
  // query is deferred so typing stays smooth on a long list.
  const deferredSearch = useDeferredValue(search);
  const searchQuery = useMemo(() => parseQuery(deferredSearch), [deferredSearch]);
  const highlight = useMemo(() => highlightPattern(searchQuery), [searchQuery]);
  const haystacks = useMemo(
    () => new Map(enquiries.map((e) => [e.id, buildHaystack([e.name, e.phone, e.enquiry_no, nameOf(e.assigned_to), e.preferred_project, e.message])])),
    [enquiries, nameOf],
  );

  // Which project each enquiry is about — the exact rule Project Insights
  // uses (attributeEnquiry), so a filtered count here always equals the
  // number shown there. Keyed on the converted count so a conversion made
  // elsewhere reloads the lead → project lookup.
  const convertedCount = useMemo(() => enquiries.filter((e) => e.converted_lead_id).length, [enquiries]);
  const { index: projectIndex, projectOfLead, loading: projectsLoading } = useProjectIndex(`${user?.id}:${convertedCount}`);
  const enquiryProjects = useMemo(
    () => new Map(enquiries.map((e) => [e.id, attributeEnquiry(e, projectOfLead, projectIndex).labels])),
    [enquiries, projectOfLead, projectIndex],
  );
  const projectOptions = useMemo(() => {
    const counts = new Map<string, number>();
    enquiryProjects.forEach((labels) => labels.forEach((l) => counts.set(l, (counts.get(l) ?? 0) + 1)));
    return Array.from(counts, ([value, count]) => ({ value, count, label: value === UNSPECIFIED ? t('projects.unspecified') : value }))
      .sort((a, b) => (a.value === UNSPECIFIED ? 1 : b.value === UNSPECIFIED ? -1 : b.count - a.count || a.label.localeCompare(b.label)));
  }, [enquiryProjects, t]);
  const projectLabel = (value: string) => (value === UNSPECIFIED ? t('projects.unspecified') : value);

  const filtered = useMemo(() => {
    const hasQuery = searchQuery.terms.length > 0;
    return enquiries.filter((e) => {
      if (!matchesPeriod(e.created_at)) return false;
      if (statusFilter !== 'all' && e.status !== statusFilter) return false;
      if (categoryFilter !== 'all' && categoryOf(e) !== categoryFilter) return false;
      if (selectedSource && e.source !== selectedSource) return false;
      if (teamAssigneeIds && !teamAssigneeIds.has(e.assigned_to)) return false;
      if (assigneeFilter !== 'all' && e.assigned_to !== assigneeFilter) return false;
      if (projectFilter !== 'all' && !enquiryProjects.get(e.id)?.includes(projectFilter)) return false;
      if (!hasQuery) return true;
      const h = haystacks.get(e.id);
      return !!h && matchesQuery(h, searchQuery);
    });
  }, [enquiries, haystacks, searchQuery, statusFilter, categoryFilter, selectedSource, teamAssigneeIds, assigneeFilter, projectFilter, enquiryProjects, matchesPeriod]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  // Derived rather than stored, so realtime deletes shrinking the list can
  // never strand the user on an empty page past the end.
  const currentPage = Math.min(page, totalPages);
  const pageStart = (currentPage - 1) * pageSize;
  const pagedEnquiries = useMemo(() => filtered.slice(pageStart, pageStart + pageSize), [filtered, pageStart, pageSize]);

  const listTopRef = useRef<HTMLDivElement>(null);
  const goToPage = (p: number) => {
    setPage(Math.min(Math.max(1, p), totalPages));
    listTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const activeChips = [
    { key: 'status', active: statusFilter !== 'all', label: statusFilter !== 'all' ? enumLabel('enquiryStatus', statusFilter, statusFilter, lang) : '', clear: () => setStatusFilter('all') },
    {
      key: 'category',
      active: categoryFilter !== 'all',
      label: categoryFilter === 'house_land' ? t('enquiries.categoryHouseLand') : t('enquiries.categoryCondo'),
      clear: () => setCategoryFilter('all'),
    },
    { key: 'source', active: !!selectedSource, label: selectedSource ?? '', clear: () => setSourceFilter('all') },
    { key: 'project', active: projectFilter !== 'all', label: projectLabel(projectFilter), clear: () => setProjectFilter('all') },
    { key: 'team', active: teamFilter !== 'all', label: teamOptions.find((tm) => tm.id === teamFilter)?.name ?? '', clear: () => setTeamFilter('all') },
    { key: 'assignee', active: assigneeFilter !== 'all', label: nameOf(assigneeFilter), clear: () => setAssigneeFilter('all') },
  ].filter((c) => c.active);
  // Status and category have their own always-visible controls on desktop, so they aren't counted on the desktop Filters badge.
  const panelFilterCount = activeChips.filter((c) => c.key !== 'status' && c.key !== 'category').length;
  const hasActiveFilters = activeChips.length > 0 || !!search.trim() || period !== 'overall';

  const clearAllFilters = () => {
    setSearch(''); setStatusFilter('all'); setCategoryFilterState('all'); setSourceFilter('all'); setProjectFilter('all'); setTeamFilter('all'); setAssigneeFilter('all'); setPeriod('overall');
  };

  const filterFieldProps = {
    statusFilter, setStatusFilter, categoryFilter, setCategoryFilter, sourceFilter, setSourceFilter, sourceGroups, sourceCounts,
    projectFilter, setProjectFilter, projectOptions, showStaffFilters, teamFilter, onTeamChange: handleTeamChange, teamOptions,
    assigneeFilter, setAssigneeFilter, assigneeOptions,
  };

  const assignableProfiles = useMemo(
    () => profiles.filter((p) => hasPermission(p.role, 'enquiries.receive') && p.status === 'active'),
    [profiles]
  );

  // ---- New Enquiry / Edit Enquiry dialog — same form serves both, keyed
  // off editTarget being set or not, so the fields don't need duplicating. ----
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Enquiry | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [budget, setBudget] = useState('');
  const [sourceCategory, setSourceCategory] = useState<'condo' | 'house_land'>('condo');
  const [source, setSource] = useState('');
  const [preferredProject, setPreferredProject] = useState('');
  const [message, setMessage] = useState('');
  const [assignTo, setAssignTo] = useState('');
  const [saving, setSaving] = useState(false);
  // An enquiry belongs to its assignee's branch, so the form offers that
  // branch's sources and projects (yours until someone is picked).
  const formBranch = branchOfDepartment(profiles.find((p) => p.id === assignTo)?.department_code ?? department);

  const resetForm = () => {
    setName(''); setPhone(''); setBudget(''); setSourceCategory('condo'); setSource(''); setPreferredProject(''); setMessage(''); setAssignTo('');
  };

  const openCreateDialog = () => {
    resetForm();
    setEditTarget(null);
    setDialogOpen(true);
  };

  const openEditDialog = (enq: Enquiry) => {
    setEditTarget(enq);
    setName(enq.name);
    setPhone(enq.phone);
    setBudget(enq.budget || '');
    setSourceCategory(categoryOf(enq));
    setSource(enq.source || '');
    setPreferredProject(enq.preferred_project || '');
    setMessage(enq.message || '');
    setAssignTo(enq.assigned_to);
    setDialogOpen(true);
  };

  const handleUpdate = async (enq: Enquiry) => {
    const { error } = await supabase.from('enquiries').update({
      name: name.trim(),
      phone: phone.trim(),
      budget: budget.trim() || null,
      source: source || null,
      preferred_project: normalizeProjectName(preferredProject) || null,
      category: sourceCategory,
      message: message.trim() || null,
      assigned_to: assignTo,
    }).eq('id', enq.id);
    if (error) { toast.error(error.message || t('enquiries.updateError')); return; }
    toast.success(t('enquiries.updatedToast'));
    resetForm();
    setEditTarget(null);
    setDialogOpen(false);
  };

  const handleCreate = async () => {
    if (!user) return;
    const { data, error } = await supabase.from('enquiries').insert({
      name: name.trim(),
      phone: phone.trim(),
      budget: budget.trim() || null,
      source: source || null,
      preferred_project: normalizeProjectName(preferredProject) || null,
      category: sourceCategory,
      message: message.trim() || null,
      assigned_to: assignTo,
      assigned_by: user.id,
    }).select('id, enquiry_no, created_at').single();
    if (error) { toast.error(error.message || t('enquiries.createError')); return; }
    notifyUser({
      recipientId: assignTo,
      type: 'new_enquiry_assigned',
      title: t('enquiries.pushTitle'),
      body: `${name.trim()} (${data.enquiry_no})`,
      relatedEnquiryId: data.id,
      url: '/enquiries',
    });

    const assigneeName = assignableProfiles.find((p) => p.id === assignTo)?.name || '';
    toast.success(t('enquiries.createdToast'), {
      action: {
        label: t('enquiries.shareToViber'),
        onClick: () => openViberShare(buildViberShareText(data, assigneeName, t)),
      },
    });
    resetForm();
    setDialogOpen(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !phone.trim() || !assignTo || !user) {
      toast.error(t('enquiries.requiredFieldsError'));
      return;
    }
    setSaving(true);
    if (editTarget) await handleUpdate(editTarget);
    else await handleCreate();
    setSaving(false);
  };

  // ---- Delete ----
  const [deleteTarget, setDeleteTarget] = useState<Enquiry | null>(null);
  const [deleting, setDeleting] = useState(false);
  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    const { error } = await supabase.from('enquiries').delete().eq('id', deleteTarget.id);
    setDeleting(false);
    if (error) { toast.error(error.message || t('enquiries.deleteError')); return; }
    toast.success(t('enquiries.deletedToast'));
    setDeleteTarget(null);
  };

  // ---- Unqualified: the assignee asks, an admin reviews ----
  const [markTarget, setMarkTarget] = useState<Enquiry | null>(null);
  const [reviewTarget, setReviewTarget] = useState<Enquiry | null>(null);
  const canReviewAny = hasPermission(role, 'enquiries.review_unqualified', 'department');
  const awaitingMyReview = useMemo(
    () => (canReviewAny ? enquiries.filter((e) => e.status === 'unqualified_pending' && e.unqualified_requested_by !== user?.id).length : 0),
    [enquiries, canReviewAny, user?.id],
  );

  // ---- Contacted (stored as 'accepted') ----
  const [accepting, setAccepting] = useState<string | null>(null);
  const handleAccept = async (enq: Enquiry) => {
    setAccepting(enq.id);
    const { error } = await supabase.from('enquiries').update({ status: 'accepted', accepted_at: new Date().toISOString() }).eq('id', enq.id);
    setAccepting(null);
    if (error) { toast.error(error.message || t('enquiries.acceptError')); return; }
    toast.success(t('enquiries.acceptedToast'));
    // Ping the Admin who made the assignment — they don't otherwise learn
    // that their enquiry was picked up until they check the page themselves.
    if (enq.assigned_by) {
      notifyUser({
        recipientId: enq.assigned_by,
        type: 'enquiry_accepted',
        title: t('enquiries.acceptedPushTitle'),
        body: `${user?.name || ''} — ${enq.name} (${enq.enquiry_no})`,
        relatedEnquiryId: enq.id,
        url: '/enquiries',
      });
    }
  };

  return (
    <div className="space-y-6 animate-fade-in-up pb-12">
      <div className="mb-1 md:hidden">
        <h1 className="text-xl md:text-2xl font-semibold text-foreground">{t('enquiries.title')}</h1>
        <p className="text-sm text-muted-foreground mt-0.5">{t('enquiries.subtitle')}</p>
      </div>

      <Card className="shadow-card rounded-xl border-0 overflow-hidden">
        <CardContent className="p-4 md:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-border/60">
            <PeriodFilterBar period={period} setPeriod={setPeriod} periodLabel={periodLabel} isCurrentPeriod={isCurrentPeriod} shiftPeriod={shiftPeriod} />
            {canAssign && (
              <Button onClick={openCreateDialog} className="h-11 gap-1.5 shrink-0">
                <Plus className="w-4 h-4" /> {t('enquiries.newEnquiry')}
              </Button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <Input
                placeholder={t('enquiries.searchPlaceholder')}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="h-11 pl-9 rounded-lg bg-muted/40 border-transparent focus-visible:bg-card focus-visible:border-input transition-colors"
              />
            </div>

            <div className="hidden md:flex items-center gap-2 shrink-0">
              <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as 'all' | EnquiryStatus)}>
                <SelectTrigger className="w-[160px] h-11 rounded-lg bg-muted/40 border-transparent"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('enquiries.allStatuses')}</SelectItem>
                  {ENQUIRY_STATUSES.map((s) => (
                    <SelectItem key={s.value} value={s.value}>{enumLabel('enquiryStatus', s.value, s.label, lang)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={categoryFilter} onValueChange={(v) => setCategoryFilter(v as 'all' | EnquiryCategory)}>
                <SelectTrigger className="w-[160px] h-11 rounded-lg bg-muted/40 border-transparent"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('enquiries.allCategories')}</SelectItem>
                  <SelectItem value="condo">{t('enquiries.categoryCondo')}</SelectItem>
                  <SelectItem value="house_land">{t('enquiries.categoryHouseLand')}</SelectItem>
                </SelectContent>
              </Select>
              <Popover>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    className="flex items-center gap-1.5 px-3.5 h-11 rounded-lg border border-border bg-card text-sm font-medium text-foreground hover:bg-muted transition-colors shrink-0"
                  >
                    <SlidersHorizontal className="w-4 h-4" />
                    {t('leads.filters')}
                    {panelFilterCount > 0 && (
                      <span className="w-4 h-4 rounded-full bg-primary text-primary-foreground text-[10px] font-bold flex items-center justify-center">{panelFilterCount}</span>
                    )}
                  </button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-[340px] p-4 space-y-4 max-h-[70vh] overflow-y-auto">
                  <EnquiryFilterFields {...filterFieldProps} showStatus={false} />
                </PopoverContent>
              </Popover>
            </div>

            <Sheet>
              <SheetTrigger asChild>
                <button
                  type="button"
                  aria-label={t('leads.filters')}
                  className="md:hidden flex items-center gap-1.5 px-3.5 h-11 rounded-lg border border-border bg-card text-sm font-medium text-foreground hover:bg-muted transition-colors shrink-0"
                >
                  <SlidersHorizontal className="w-4 h-4" />
                  <span className="hidden sm:inline">{t('leads.filters')}</span>
                  {activeChips.length > 0 && (
                    <span className="w-4 h-4 rounded-full bg-primary text-primary-foreground text-[10px] font-bold flex items-center justify-center">{activeChips.length}</span>
                  )}
                </button>
              </SheetTrigger>
              <SheetContent side="bottom" className="rounded-t-2xl border-t border-border px-6 pt-6 pb-8 max-h-[85dvh] overflow-y-auto">
                <SheetHeader className="pb-4">
                  <SheetTitle className="flex items-center gap-2 text-base font-semibold">
                    <Filter className="w-4 h-4 text-primary" /> {t('leads.searchFilterSheetTitle')}
                  </SheetTitle>
                </SheetHeader>
                <div className="space-y-5">
                  <EnquiryFilterFields {...filterFieldProps} showStatus />
                  <SheetClose asChild>
                    <button type="button" className="w-full h-12 text-sm font-medium transition-colors rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 active:bg-primary/80">
                      {t('common.done')}
                    </button>
                  </SheetClose>
                </div>
              </SheetContent>
            </Sheet>
          </div>

          {(activeChips.length > 0 || !loading) && (
            <div className="flex flex-wrap items-center gap-2">
              {activeChips.map((c) => (
                <button
                  key={c.key}
                  type="button"
                  onClick={c.clear}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-primary/10 text-primary text-xs font-medium hover:bg-primary/20 active:bg-primary/20 transition-colors"
                >
                  {c.label}
                  <X className="w-3 h-3" />
                </button>
              ))}
              {activeChips.length > 1 && (
                <button type="button" onClick={clearAllFilters} className="px-2 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors">
                  {t('enquiries.clearFilters')}
                </button>
              )}
              {!loading && (
                <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                  {filtered.length} / {enquiries.length} {t('enquiries.resultsSuffix')}
                </span>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {awaitingMyReview > 0 && statusFilter !== 'unqualified_pending' && (
        <button
          type="button"
          onClick={() => setStatusFilter('unqualified_pending')}
          className="w-full flex items-center gap-3 rounded-xl border border-orange-500/30 bg-orange-500/10 px-4 py-3 text-left hover:bg-orange-500/15 transition-colors"
        >
          <ShieldAlert className="w-5 h-5 shrink-0 text-orange-700 dark:text-orange-300" />
          <span className="flex-1 text-sm font-medium text-foreground">
            {t('unqualified.awaitingReview').replace('{n}', String(awaitingMyReview))}
          </span>
          <span className="text-sm font-semibold text-orange-700 dark:text-orange-300 inline-flex items-center gap-1">
            {t('unqualified.review')} <ArrowRight className="w-4 h-4" />
          </span>
        </button>
      )}

      {loading || (projectFilter !== 'all' && projectsLoading) ? (
        <div className="flex items-center justify-center h-40"><Loader2 className="w-6 h-6 animate-spin text-muted-foreground" /></div>
      ) : filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center h-52 text-muted-foreground bg-muted/5 rounded-xl border border-dashed border-border">
          <Inbox className="w-9 h-9 mb-2 opacity-40" />
          <p className="text-sm font-medium">{enquiries.length > 0 && hasActiveFilters ? t('enquiries.noMatches') : t('enquiries.noEnquiries')}</p>
          {enquiries.length > 0 && hasActiveFilters && (
            <Button variant="link" size="sm" onClick={clearAllFilters} className="mt-1">{t('enquiries.clearFilters')}</Button>
          )}
        </div>
      ) : (
        <div ref={listTopRef} className="space-y-4 scroll-mt-20">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {pagedEnquiries.map((enq) => {
              const style = STATUS_STYLES[enq.status];
              const canAct = canActOnEnquiry(currentUser, { assignedTo: enq.assigned_to });
              const canEdit = canEditEnquiry(currentUser, { status: enq.status });
              const canDelete = canDeleteEnquiry(currentUser, { status: enq.status });
              return (
                <Card key={enq.id} className="shadow-sm border border-border/50 bg-card rounded-xl overflow-hidden">
                  <CardContent className="p-4 md:p-5 space-y-3">
                    {/* Row 1: reference + actions. Row 2: the customer's name (never cut to
                        "Ko …" by the actions) with its status. Icon buttons get a 36 px tap
                        area on touch screens, compact on desktop. */}
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <p className="text-[11px] font-mono text-muted-foreground tracking-wide truncate"><HighlightedText text={enq.enquiry_no} pattern={highlight} /></p>
                          <CategoryBadge category={categoryOf(enq)} />
                        </div>
                        <div className="flex items-center gap-0.5 shrink-0 -mr-1.5">
                          <button
                            type="button"
                            onClick={() => openViberShare(buildViberShareText(enq, nameOf(enq.assigned_to), t))}
                            className="w-9 h-9 md:w-7 md:h-7 rounded-full flex items-center justify-center text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                            aria-label={t('enquiries.shareToViber')}
                            title={t('enquiries.shareToViber')}
                          >
                            <Share2 className="w-4 h-4 md:w-3.5 md:h-3.5" />
                          </button>
                          {canEdit && (
                            <button
                              type="button"
                              onClick={() => openEditDialog(enq)}
                              className="w-9 h-9 md:w-7 md:h-7 rounded-full flex items-center justify-center text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                              aria-label={t('common.edit')}
                              title={t('common.edit')}
                            >
                              <Pencil className="w-4 h-4 md:w-3.5 md:h-3.5" />
                            </button>
                          )}
                          {canDelete && (
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(enq)}
                              className="w-9 h-9 md:w-7 md:h-7 rounded-full flex items-center justify-center text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-colors"
                              aria-label={t('common.delete')}
                              title={t('common.delete')}
                            >
                              <Trash2 className="w-4 h-4 md:w-3.5 md:h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-[15px] md:text-sm font-semibold text-foreground leading-snug line-clamp-2 break-words min-w-0"><HighlightedText text={enq.name} pattern={highlight} /></p>
                        <span className={`shrink-0 text-[11px] font-semibold px-2 py-1 rounded-full whitespace-nowrap ${style.bg} ${style.text}`}>
                          {enq.status === 'unqualified_pending' ? t('pipeline.pendingReview') : enumLabel('enquiryStatus', enq.status, enq.status, lang)}
                        </span>
                      </div>
                    </div>

                    <div className="space-y-1.5 text-sm">
                      <div className="flex items-center gap-1.5 text-muted-foreground"><PhoneIcon className="w-3.5 h-3.5 shrink-0" /> <HighlightedText text={enq.phone} pattern={highlight} /></div>
                      {(() => {
                        const labels = (enquiryProjects.get(enq.id) ?? []).filter((l) => l !== UNSPECIFIED);
                        return labels.length > 0 && (
                          <div className="flex items-center gap-1.5 text-muted-foreground min-w-0">
                            <Building2 className="w-3.5 h-3.5 shrink-0" /> <span className="truncate">{labels.join(', ')}</span>
                          </div>
                        );
                      })()}
                      {enq.budget && <div className="flex items-center gap-1.5 text-muted-foreground"><Wallet className="w-3.5 h-3.5 shrink-0" /> {enq.budget}</div>}
                      {enq.message && (
                        <div className="flex items-start gap-1.5 text-muted-foreground">
                          <MessageSquare className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          {/* While searching, show the part of the message that matched — a hit past the 2-line clamp would otherwise be invisible. */}
                          <span className="line-clamp-2 break-words"><HighlightedText text={snippetAround(enq.message, highlight)} pattern={highlight} /></span>
                        </div>
                      )}
                    </div>
  
                    <div className="space-y-1 pt-2 border-t border-border/40 text-xs text-muted-foreground">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 space-y-0.5">
                          {canAssign && (
                            <p className="truncate">{t('enquiries.assignedToLabel')}: <span className="text-foreground font-medium">{nameOf(enq.assigned_to)}</span></p>
                          )}
                          <p className="truncate">{t('enquiries.assignedByLabel')}: <span className="text-foreground font-medium">{enq.assigned_by ? nameOf(enq.assigned_by) : '—'}</span></p>
                        </div>
                        <span className="shrink-0">{formatDate(enq.created_at)}</span>
                      </div>
                      {enq.status === 'completed' && enq.completed_at && (
                        <p className="flex items-center gap-1.5 text-success">
                          <Timer className="w-3.5 h-3.5 shrink-0" />
                          {t('enquiries.completedIn')}: <span className="font-semibold tabular-nums">{formatDuration(enq.created_at, enq.completed_at, t)}</span>
                        </p>
                      )}
                    </div>
  
                    {/* An admin said a request was wrong: the reason stays on the card while it's worked. */}
                    {enq.status === 'accepted' && enq.unqualified_reviewed_at && (
                      <div className="flex items-start gap-2 rounded-lg bg-info/10 px-3 py-2 text-xs text-foreground">
                        <Info className="w-3.5 h-3.5 shrink-0 mt-0.5 text-info" />
                        <span className="min-w-0 break-words">
                          <span className="font-semibold">{t('unqualified.rejectedBy').replace('{name}', nameOf(enq.unqualified_reviewed_by))}</span>
                          {enq.unqualified_review_note && <> · {enq.unqualified_review_note}</>}
                        </span>
                      </div>
                    )}
                    {(enq.status === 'unqualified_pending' || enq.status === 'unqualified') && (
                      <div className={`rounded-lg px-3 py-2 text-xs space-y-1 ${enq.status === 'unqualified' ? 'bg-destructive/10' : 'bg-orange-500/10'}`}>
                        <p className="font-semibold text-foreground flex items-center gap-1.5">
                          {enq.status === 'unqualified' ? <ShieldCheck className="w-3.5 h-3.5 text-destructive" /> : <Hourglass className="w-3.5 h-3.5 text-orange-700 dark:text-orange-300" />}
                          {enq.unqualified_reason ? t(`unqualified.reason.${enq.unqualified_reason}`) : t('unqualified.title')}
                        </p>
                        {enq.unqualified_note && <p className="text-muted-foreground line-clamp-3 break-words">{enq.unqualified_note}</p>}
                        <p className="text-muted-foreground">
                          {enq.status === 'unqualified'
                            ? t('unqualified.confirmedBy').replace('{name}', nameOf(enq.unqualified_reviewed_by))
                            : t('unqualified.requestedBy').replace('{name}', nameOf(enq.unqualified_requested_by ?? enq.assigned_to)).replace('{when}', formatDate(enq.unqualified_requested_at ?? enq.updated_at))}
                        </p>
                        {enq.status === 'unqualified' && enq.unqualified_review_note && <p className="text-muted-foreground italic break-words">“{enq.unqualified_review_note}”</p>}
                      </div>
                    )}

                    {enq.status === 'pending' && canAct && (
                      <Button size="sm" className="w-full h-9 gap-1.5" disabled={accepting === enq.id} onClick={() => handleAccept(enq)}>
                        {accepting === enq.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PhoneCall className="w-3.5 h-3.5" />} {t('enquiries.accept')}
                      </Button>
                    )}
                    {enq.status === 'accepted' && canAct && (
                      <div className="grid grid-cols-2 gap-2">
                        <Button size="sm" className="h-9 gap-1.5" onClick={() => navigate(`/add-lead?enquiry=${enq.id}`)}>
                          <ArrowRight className="w-3.5 h-3.5" /> {t('enquiries.convertToLead')}
                        </Button>
                        <Button size="sm" variant="outline" className="h-9 gap-1.5 text-warning border-warning/40 hover:bg-warning/10 hover:text-warning" onClick={() => setMarkTarget(enq)}>
                          <ShieldAlert className="w-3.5 h-3.5" /> {t('unqualified.markButton')}
                        </Button>
                      </div>
                    )}
                    {enq.status === 'unqualified_pending' && canReviewUnqualified(currentUser, { requestedBy: enq.unqualified_requested_by ?? enq.assigned_to }) && (
                      <Button size="sm" className="w-full h-9 gap-1.5" onClick={() => setReviewTarget(enq)}>
                        <ShieldAlert className="w-3.5 h-3.5" /> {t('unqualified.review')}
                      </Button>
                    )}
                    {enq.status === 'unqualified_pending' && canAct && (
                      <p className="text-xs text-center text-muted-foreground">{t('unqualified.waiting')}</p>
                    )}
                    {enq.status === 'completed' && enq.converted_lead_id && (
                      <Button size="sm" variant="outline" className="w-full h-9 gap-1.5" onClick={() => navigate(`/lead/${enq.converted_lead_id}`)}>
                        <ExternalLink className="w-3.5 h-3.5" /> {t('enquiries.viewLead')}
                      </Button>
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </div>
  
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-4 py-3 rounded-xl bg-card shadow-card">
            <div className="flex items-center gap-3 text-xs text-muted-foreground">
              <span>
                {t('leads.showing')} <span className="font-medium text-foreground tabular-nums">{pageStart + 1}</span>
                –<span className="font-medium text-foreground tabular-nums">{pageStart + pagedEnquiries.length}</span>
                {' '}{t('leads.of')} <span className="font-medium text-foreground tabular-nums">{filtered.length}</span>
              </span>
              <Select value={String(pageSize)} onValueChange={(v) => setPageSize(Number(v))}>
                <SelectTrigger className="h-8 w-[100px] text-xs" aria-label={t('leads.perPage')}><SelectValue /></SelectTrigger>
                <SelectContent>
                  {PAGE_SIZE_OPTIONS.map((n) => (<SelectItem key={n} value={String(n)}>{n} {t('leads.perPage')}</SelectItem>))}
                </SelectContent>
              </Select>
            </div>
            {totalPages > 1 && (
              <nav className="flex items-center gap-1" aria-label={t('enquiries.pagination')}>
                <Button variant="outline" size="icon" className="w-8 h-8 min-h-0 rounded-lg" disabled={currentPage <= 1} onClick={() => goToPage(1)} aria-label={t('leads.firstPage')}>
                  <ChevronsLeft className="w-4 h-4" />
                </Button>
                <Button variant="outline" size="icon" className="w-8 h-8 min-h-0 rounded-lg" disabled={currentPage <= 1} onClick={() => goToPage(currentPage - 1)} aria-label={t('leads.previousPage')}>
                  <ChevronLeft className="w-4 h-4" />
                </Button>
                <span className="px-2 text-xs font-medium text-foreground tabular-nums whitespace-nowrap" aria-live="polite">
                  {t('leads.pageOf')} {currentPage} / {totalPages}
                </span>
                <Button variant="outline" size="icon" className="w-8 h-8 min-h-0 rounded-lg" disabled={currentPage >= totalPages} onClick={() => goToPage(currentPage + 1)} aria-label={t('leads.nextPage')}>
                  <ChevronRight className="w-4 h-4" />
                </Button>
                <Button variant="outline" size="icon" className="w-8 h-8 min-h-0 rounded-lg" disabled={currentPage >= totalPages} onClick={() => goToPage(totalPages)} aria-label={t('leads.lastPage')}>
                  <ChevronsRight className="w-4 h-4" />
                </Button>
              </nav>
            )}
          </div>
        </div>
      )}

      <Dialog open={dialogOpen} onOpenChange={(open) => { setDialogOpen(open); if (!open) { resetForm(); setEditTarget(null); } }}>
        <DialogContent className="max-w-[calc(100%-2rem)] md:max-w-lg p-0 overflow-hidden">
          <DialogHeader className="px-6 pt-6 pb-2"><DialogTitle>{editTarget ? t('enquiries.editEnquiry') : t('enquiries.newEnquiry')}</DialogTitle></DialogHeader>
          <form onSubmit={handleSubmit} className="px-6 pb-6 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label className="text-sm font-medium">{t('enquiries.name')} <span className="text-destructive">*</span></Label>
                <Input value={name} onChange={(e) => setName(e.target.value)} className="h-11" required />
              </div>
              <div className="space-y-2">
                <Label className="text-sm font-medium">{t('common.phone')} <span className="text-destructive">*</span></Label>
                <Input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} className="h-11" required />
              </div>
              <div className="space-y-2">
                <Label className="text-sm font-medium">{t('enquiries.budget')}</Label>
                <Input value={budget} onChange={(e) => setBudget(e.target.value)} placeholder={t('enquiries.budgetPlaceholder')} className="h-11" />
              </div>
              <div className="space-y-2">
                <Label className="text-sm font-medium">{t('enquiries.sourceCategory')}</Label>
                <Select
                  value={sourceCategory}
                  onValueChange={(v) => { setSourceCategory(v as 'condo' | 'house_land'); setSource(''); }}
                >
                  <SelectTrigger className="h-11"><SelectValue placeholder={t('enquiries.selectSourceCategory')} /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="condo">{t('enquiries.categoryCondo')}</SelectItem>
                    <SelectItem value="house_land">{t('enquiries.categoryHouseLand')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label className="text-sm font-medium">{t('addLead.leadSource')}</Label>
                <SourcePicker value={source} onChange={setSource} category={sourceCategory} branch={formBranch} className="h-11" />
              </div>
              <div className="space-y-2 sm:col-span-2">
                {/* The same field as Add Lead — same suggestions, same rules — so
                    converting carries the project over without re-typing it. */}
                <Label className="text-sm font-medium">{t('addLead.preferredProject')}</Label>
                <ProjectNameInput value={preferredProject} onChange={setPreferredProject} category={sourceCategory} branch={formBranch} placeholder={t('addLead.enterProjectName')} className="h-11" />
              </div>
              <div className="space-y-2 sm:col-span-2">
                <Label className="text-sm font-medium">{t('enquiries.assignTo')} <span className="text-destructive">*</span></Label>
                <Select value={assignTo} onValueChange={setAssignTo}>
                  <SelectTrigger className="h-11"><SelectValue placeholder={t('enquiries.selectAssignee')} /></SelectTrigger>
                  <SelectContent>
                    {assignableProfiles.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name} · {getRoleLabel(p.role, lang)}{hasPermission(role, 'enquiries.create', 'all') ? ` · ${getDepartmentLabel(p.department_code)}` : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2 sm:col-span-2">
                <Label className="text-sm font-medium">{t('enquiries.message')}</Label>
                <Textarea value={message} onChange={(e) => setMessage(e.target.value)} className="min-h-[90px]" placeholder={t('enquiries.messagePlaceholder')} />
              </div>
            </div>
            <Button type="submit" disabled={saving} className="w-full h-11 gap-1.5">
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : editTarget ? <Pencil className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
              {editTarget ? t('common.saveChanges') : t('enquiries.createEnquiry')}
            </Button>
          </form>
        </DialogContent>
      </Dialog>

      <MarkUnqualifiedDialog enquiry={markTarget} onOpenChange={(open) => !open && setMarkTarget(null)} />
      <ReviewUnqualifiedDialog enquiry={reviewTarget} onOpenChange={(open) => !open && setReviewTarget(null)} nameOf={nameOf} />

      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => !open && !deleting && setDeleteTarget(null)}>
        <AlertDialogContent className="max-w-[calc(100%-2rem)] md:max-w-md rounded-xl">
          <AlertDialogHeader>
            <AlertDialogTitle>{t('enquiries.deleteTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('enquiries.deleteBody')}: {deleteTarget?.enquiry_no}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction disabled={deleting} onClick={(e) => { e.preventDefault(); handleDelete(); }} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              {deleting ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Trash2 className="w-4 h-4 mr-2" />}
              {t('common.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
