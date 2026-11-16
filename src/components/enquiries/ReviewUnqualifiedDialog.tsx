import { useEffect, useState } from 'react';
import { Check, Loader2, ShieldAlert, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/db/supabase';
import { useTranslation } from '@/contexts/TranslationContext';
import { REJECT_NOTE_MIN } from '@/lib/enquiryQualification';
import { sendPush } from '@/lib/notifyUser';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import type { Enquiry } from '@/types';

interface Props {
  enquiry: Enquiry | null;
  onOpenChange: (open: boolean) => void;
  nameOf: (id: string | null | undefined) => string;
}

function formatTime(iso: string | null | undefined) {
  return iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
}

/** An admin confirms an Unqualified request (closed as unqualified) or
 * rejects it (back to the same salesperson as Contacted, with the reason). */
export default function ReviewUnqualifiedDialog({ enquiry, onOpenChange, nameOf }: Props) {
  const { t } = useTranslation();
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);
  const [rejectTried, setRejectTried] = useState(false);

  useEffect(() => {
    if (enquiry) { setComment(''); setRejectTried(false); }
  }, [enquiry?.id]);

  const requester = enquiry?.unqualified_requested_by ?? enquiry?.assigned_to ?? null;
  const rejectBlocked = comment.trim().length < REJECT_NOTE_MIN;

  const act = async (approve: boolean) => {
    if (!enquiry) return;
    if (!approve && rejectBlocked) { setRejectTried(true); return; }
    setBusy(approve ? 'approve' : 'reject');
    const { error } = await supabase.rpc('review_enquiry_unqualified', {
      p_enquiry: enquiry.id, p_approve: approve, p_note: comment.trim() || null,
    });
    setBusy(null);
    if (error) { toast.error(error.message); return; }
    toast.success(t(approve ? 'unqualified.approvedToast' : 'unqualified.rejectedToast').replace('{no}', enquiry.enquiry_no));
    // The in-app notification is written by the database; this is the phone push.
    if (requester) {
      sendPush(requester, t(approve ? 'unqualified.approvedPushTitle' : 'unqualified.rejectedPushTitle'), `${enquiry.name} (${enquiry.enquiry_no})`);
    }
    onOpenChange(false);
  };

  return (
    <Dialog open={!!enquiry} onOpenChange={(open) => !busy && onOpenChange(open)}>
      <DialogContent className="max-w-[calc(100%-2rem)] md:max-w-lg p-0 overflow-hidden max-h-[92dvh] flex flex-col">
        <DialogHeader className="px-6 pt-6 pb-2">
          <DialogTitle className="flex items-center gap-2">
            <ShieldAlert className="w-5 h-5 text-warning" /> {t('unqualified.reviewTitle')}
          </DialogTitle>
          <DialogDescription>
            {enquiry ? `${enquiry.enquiry_no} · ${enquiry.name} · ${enquiry.phone}` : ''}
          </DialogDescription>
        </DialogHeader>

        {enquiry && (
          <div className="px-6 pb-4 space-y-4 overflow-y-auto">
            <div className="rounded-lg bg-warning/10 border border-warning/30 px-3.5 py-3 space-y-1.5">
              <p className="text-sm font-semibold text-foreground">
                {enquiry.unqualified_reason ? t(`unqualified.reason.${enquiry.unqualified_reason}`) : '—'}
              </p>
              {enquiry.unqualified_note && <p className="text-sm text-foreground whitespace-pre-wrap break-words">{enquiry.unqualified_note}</p>}
              <p className="text-xs text-muted-foreground">
                {t('unqualified.requestedBy').replace('{name}', nameOf(requester)).replace('{when}', formatTime(enquiry.unqualified_requested_at))}
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="unq-review-note" className="text-sm font-medium">{t('unqualified.reviewNote')}</Label>
              <Textarea
                id="unq-review-note"
                value={comment}
                onChange={(e) => { setComment(e.target.value); setRejectTried(false); }}
                placeholder={t('unqualified.reviewNotePlaceholder')}
                className="min-h-[80px]"
                aria-invalid={rejectTried && rejectBlocked}
              />
              <p className={`text-xs ${rejectTried && rejectBlocked ? 'text-destructive' : 'text-muted-foreground'}`}>
                {t('unqualified.reviewNoteHelp')}
              </p>
            </div>
          </div>
        )}

        <div className="px-6 py-4 border-t border-border grid grid-cols-1 sm:grid-cols-2 gap-2">
          <Button variant="outline" onClick={() => act(false)} disabled={!!busy} className="gap-1.5">
            {busy === 'reject' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Undo2 className="w-4 h-4" />} {t('unqualified.reject')}
          </Button>
          <Button onClick={() => act(true)} disabled={!!busy} className="gap-1.5 bg-destructive text-destructive-foreground hover:bg-destructive/90">
            {busy === 'approve' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />} {t('unqualified.approve')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
