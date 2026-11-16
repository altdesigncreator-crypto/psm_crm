import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Eye, FileText, Loader2, Search, ShieldAlert, User as UserIcon, X } from 'lucide-react';
import { useTranslation } from '@/contexts/TranslationContext';
import { useProfiles } from '@/hooks/useProfiles';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import StatusBadge from '@/components/StatusBadge';
import NameLink from '@/components/NameLink';
import type { Enquiry } from '@/types';

// Same building blocks, classes and column order as the lead list in
// src/pages/Leads.tsx, so switching between Qualified and Unqualified keeps
// the page looking the same. Only the data differs: these are enquiries
// that never became leads, so Grade is "—", Follow-up becomes Reason, and
// opening a row goes to the enquiry (where an admin reviews it).
const TH_STYLE = 'px-4 py-3.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground whitespace-nowrap';
const PENDING_COLOR = '#EA580C';
const UNQUALIFIED_COLOR = '#DC2626';
const PAGE_SIZE = 50;
type Show = 'all' | 'pending' | 'confirmed';

function initialsOf(name: string) {
  return name.split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() || '').join('') || '?';
}

export default function UnqualifiedLeadsPanel({ enquiries, loading }: { enquiries: Enquiry[]; loading: boolean }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { nameOf } = useProfiles();
  const [query, setQuery] = useState('');
  const [show, setShow] = useState<Show>('all');
  const [shown, setShown] = useState(PAGE_SIZE);

  const pendingCount = useMemo(() => enquiries.filter((e) => e.status === 'unqualified_pending').length, [enquiries]);
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return enquiries
      .filter((e) => show === 'all' || (show === 'pending') === (e.status === 'unqualified_pending'))
      .filter((e) => !q || e.name.toLowerCase().includes(q) || e.phone?.includes(q) || e.enquiry_no.toLowerCase().includes(q)
        || nameOf(e.assigned_to).toLowerCase().includes(q))
      .sort((a, b) => (b.updated_at ?? b.created_at).localeCompare(a.updated_at ?? a.created_at));
  }, [enquiries, show, query, nameOf]);
  useEffect(() => { setShown(PAGE_SIZE); }, [show, query]);

  const open = (enq: Enquiry) => navigate(`/enquiries?q=${encodeURIComponent(enq.enquiry_no)}`);
  const statusOf = (enq: Enquiry) => (enq.status === 'unqualified_pending'
    ? { label: t('pipeline.pendingReview'), color: PENDING_COLOR }
    : { label: t('enquiryStatus.unqualified'), color: UNQUALIFIED_COLOR });
  const reasonOf = (enq: Enquiry) => (enq.unqualified_reason ? t(`unqualified.reason.${enq.unqualified_reason}`) : '—');

  const options: { key: Show; label: string; count: number }[] = [
    { key: 'all', label: t('leads.unq.all'), count: enquiries.length },
    { key: 'pending', label: t('pipeline.pendingReview'), count: pendingCount },
    { key: 'confirmed', label: t('leads.unq.confirmed'), count: enquiries.length - pendingCount },
  ];
  const visible = rows.slice(0, shown);

  return (
    <>
      {/* Search & show — the same card as the lead filters. */}
      <Card className="shadow-card rounded-xl border-0 overflow-hidden">
        <CardContent className="p-3.5 md:p-5">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('leads.unq.search')}
                aria-label={t('leads.unq.search')}
                className="h-12 pl-10 pr-9 rounded-lg bg-muted/40 border-transparent focus-visible:bg-card focus-visible:border-input transition-colors"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label={t('pipeline.clearSearch')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 w-6 h-6 flex items-center justify-center rounded-full text-muted-foreground hover:bg-muted"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <div role="radiogroup" aria-label={t('leads.unq.showLabel')} className="inline-flex rounded-lg border border-border p-0.5 bg-muted/30 shrink-0">
              {options.map((o) => (
                <button
                  key={o.key}
                  type="button"
                  role="radio"
                  aria-checked={show === o.key}
                  onClick={() => setShow(o.key)}
                  className={`px-3 h-10 rounded-md text-xs font-semibold transition-colors ${
                    show === o.key ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {o.label} <span className="tabular-nums opacity-80">{o.count}</span>
                </button>
              ))}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* The list — the same card, table and phone cards as the lead list. */}
      <Card className="overflow-hidden border-0 shadow-card rounded-xl">
        <CardHeader className="px-6 py-4 border-b border-border/40 bg-muted/10">
          <CardTitle className="flex items-center gap-2 text-sm font-semibold text-foreground/90">
            <FileText className="w-4 h-4 text-muted-foreground/80" />
            {t('leads.unq.listTitle')}
            <span className="text-xs font-medium text-muted-foreground bg-muted border border-border px-2 py-0.5 rounded-full ml-1 tabular-nums">{rows.length}</span>
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <div className="w-full max-w-full overflow-x-auto bg-card">
            {loading && enquiries.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-52 gap-2.5 text-muted-foreground">
                <Loader2 className="w-7 h-7 animate-spin text-primary" />
              </div>
            ) : rows.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-56 text-muted-foreground bg-muted/5">
                <FileText className="mb-2 w-9 h-9 opacity-40" />
                <p className="text-sm font-medium">{query || show !== 'all' ? t('pipeline.noMatches') : t('pipeline.noUnqualified')}</p>
              </div>
            ) : (
              <>
                {/* Desktop/tablet table */}
                <div className="hidden md:block">
                  <Table>
                    <TableHeader>
                      <TableRow className="hover:bg-transparent bg-muted/30">
                        <TableHead className={`${TH_STYLE} pl-5`}>{t('leads.customer')}</TableHead>
                        <TableHead className={TH_STYLE}>{t('leads.projectBudget')}</TableHead>
                        <TableHead className={TH_STYLE}>{t('addLead.grade')}</TableHead>
                        <TableHead className={TH_STYLE}>{t('common.status')}</TableHead>
                        <TableHead className={TH_STYLE}>{t('leads.salesPerson')}</TableHead>
                        <TableHead className={TH_STYLE}>{t('unqualified.reason')}</TableHead>
                        <TableHead className={`${TH_STYLE} pr-5 text-right`}>{t('leads.actions')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {visible.map((enq) => {
                        const status = statusOf(enq);
                        return (
                          <TableRow key={enq.id} className="cursor-pointer table-row-interactive table-row-zebra border-border/40" onClick={() => open(enq)}>
                            <TableCell className="pl-5 pr-4 py-2.5">
                              <div className="flex items-center gap-3">
                                <div className="flex items-center justify-center text-xs font-semibold rounded-full w-9 h-9 bg-primary/10 text-primary shrink-0">
                                  {initialsOf(enq.name)}
                                </div>
                                <div className="min-w-0">
                                  <p className="text-sm font-medium text-foreground truncate max-w-[180px]">{enq.name}</p>
                                  <p className="text-xs text-muted-foreground tabular-nums">{enq.phone || t('leads.noPhone')}</p>
                                </div>
                              </div>
                            </TableCell>
                            <TableCell className="px-4 py-2.5">
                              <p className="text-sm text-foreground truncate max-w-[170px]">{enq.preferred_project || '—'}</p>
                              {enq.budget && <p className="text-xs text-muted-foreground truncate max-w-[170px] tabular-nums">{enq.budget}</p>}
                            </TableCell>
                            <TableCell className="px-4 py-2.5 whitespace-nowrap text-sm text-muted-foreground">—</TableCell>
                            <TableCell className="px-4 py-2.5 whitespace-nowrap"><StatusBadge status={status.label} color={status.color} /></TableCell>
                            <TableCell className="px-4 py-2.5 whitespace-nowrap text-sm text-muted-foreground">
                              <NameLink id={enq.assigned_to} name={nameOf(enq.assigned_to)} showAvatar={false} />
                            </TableCell>
                            <TableCell className="px-4 py-2.5 whitespace-nowrap text-sm text-muted-foreground">{reasonOf(enq)}</TableCell>
                            <TableCell className="pl-4 pr-5 py-2.5 whitespace-nowrap text-right" onClick={(e) => e.stopPropagation()}>
                              <Button variant="ghost" size="icon" title={t('leads.viewDetails')} aria-label={t('leads.viewDetails')} className="w-8 h-8 min-h-0 rounded-lg text-muted-foreground hover:text-primary hover:bg-primary/10" onClick={() => open(enq)}>
                                <Eye className="w-4 h-4" />
                              </Button>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>

                {/* Phone card list — the lead list's card, field for field. */}
                <div className="divide-y md:hidden divide-border">
                  {visible.map((enq) => {
                    const status = statusOf(enq);
                    const chipClass = 'inline-flex items-center gap-1 text-[10px] font-medium px-2 py-0.5 rounded-full border bg-muted/70 text-muted-foreground border-border shrink-0';
                    return (
                      <div key={enq.id} className="flex items-center gap-1 pl-1 pr-2 transition-colors active:bg-muted/50" style={{ borderLeft: `4px solid ${status.color}` }}>
                        <div
                          role="button" tabIndex={0}
                          onClick={() => open(enq)}
                          onKeyDown={(e) => { if (e.key === 'Enter') open(enq); }}
                          className="flex-1 min-w-0 flex items-center gap-3 py-3 pl-2.5 text-left cursor-pointer"
                        >
                          <div className="w-10 h-10 rounded-full bg-primary/10 text-primary text-xs font-semibold flex items-center justify-center shrink-0">
                            {initialsOf(enq.name)}
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center justify-between gap-2">
                              <p className="text-[15px] font-semibold text-foreground truncate">{enq.name}</p>
                              <StatusBadge status={status.label} color={status.color} className="shrink-0 text-[10px] px-2 py-0.5" />
                            </div>
                            <p className="text-[13px] text-muted-foreground truncate mt-0.5">
                              {enq.phone || t('leads.noPhone')}{enq.preferred_project ? ` · ${enq.preferred_project}` : ''}
                            </p>
                            <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                              <span className={chipClass}><ShieldAlert className="w-2.5 h-2.5" /> {reasonOf(enq)}</span>
                              <span className={chipClass}><UserIcon className="w-2.5 h-2.5" /> {nameOf(enq.assigned_to)}</span>
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => open(enq)}
                          className="w-9 h-9 flex items-center justify-center rounded-full text-muted-foreground hover:text-foreground active:bg-muted/50 transition-colors shrink-0"
                          aria-label={t('leads.viewDetails')}
                        >
                          <Eye className="w-4 h-4" />
                        </button>
                      </div>
                    );
                  })}
                </div>

                {rows.length > shown && (
                  <div className="flex justify-center py-3 border-t border-border/40">
                    <Button variant="outline" className="rounded-full" onClick={() => setShown((n) => n + PAGE_SIZE)}>
                      {t('pipeline.showMore').replace('{n}', String(Math.min(PAGE_SIZE, rows.length - shown)))}
                    </Button>
                  </div>
                )}
              </>
            )}
          </div>
        </CardContent>
      </Card>
    </>
  );
}
