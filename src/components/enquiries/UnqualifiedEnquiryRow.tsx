import { ChevronRight, Hourglass, ShieldAlert } from 'lucide-react';
import { useTranslation } from '@/contexts/TranslationContext';
import type { Enquiry } from '@/types';

/**
 * One enquiry marked unqualified, as a list row — the same two lines as a
 * Pipeline lead row:
 *
 *   Name  [Pending review | reason]                              ›
 *   (reason ·) Phone · Project · Owner
 *
 * Not a lead, so there's nothing to move: the row opens the enquiry, where
 * an admin reviews it. Shared by the Pipeline and the Leads page.
 */
export default function UnqualifiedEnquiryRow({ enquiry, ownerName, onOpen }: {
  enquiry: Enquiry;
  ownerName: string;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const pending = enquiry.status === 'unqualified_pending';
  const reason = enquiry.unqualified_reason ? t(`unqualified.reason.${enquiry.unqualified_reason}`) : t('unqualified.title');
  const detail = [enquiry.phone || t('leads.noPhone'), enquiry.preferred_project, ownerName].filter(Boolean).join(' · ');

  return (
    <li className="hover:bg-muted/40 transition-colors">
      <button
        type="button"
        onClick={onOpen}
        aria-label={`${enquiry.enquiry_no} ${enquiry.name}`}
        className="w-full flex items-center gap-2 px-4 py-3 text-left focus-visible:outline-none focus-visible:bg-muted/60"
      >
        <span className="flex-1 min-w-0">
          <span className="flex items-center gap-2 min-w-0">
            <span className="truncate text-sm font-semibold text-foreground">{enquiry.name}</span>
            <span
              className={`shrink-0 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                pending ? 'bg-orange-500/10 text-orange-700 dark:text-orange-300' : 'bg-destructive/10 text-destructive'
              }`}
            >
              {pending ? <Hourglass className="w-3 h-3" /> : <ShieldAlert className="w-3 h-3" />}
              {pending ? t('pipeline.pendingReview') : reason}
            </span>
          </span>
          <span className="block mt-0.5 truncate text-xs text-muted-foreground tabular-nums">
            {pending ? `${reason} · ${detail}` : detail}
          </span>
        </span>
        <ChevronRight className="w-4 h-4 shrink-0 text-muted-foreground" aria-hidden />
      </button>
    </li>
  );
}
