import { useEffect, useState } from 'react';
import { Loader2, ShieldAlert } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/db/supabase';
import { useTranslation } from '@/contexts/TranslationContext';
import { UNQUALIFIED_NOTE_MIN, UNQUALIFIED_REASONS } from '@/lib/enquiryQualification';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import type { Enquiry, UnqualifiedReason } from '@/types';

interface Props {
  enquiry: Enquiry | null;
  onOpenChange: (open: boolean) => void;
}

/** The assignee asks for a contacted enquiry to be closed as unqualified;
 * an admin confirms it (ReviewUnqualifiedDialog). */
export default function MarkUnqualifiedDialog({ enquiry, onOpenChange }: Props) {
  const { t } = useTranslation();
  const [reason, setReason] = useState<UnqualifiedReason | null>(null);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (enquiry) { setReason(null); setNote(''); }
  }, [enquiry?.id]);

  const noteLength = note.trim().length;
  const ready = !!reason && noteLength >= UNQUALIFIED_NOTE_MIN;

  const submit = async () => {
    if (!enquiry || !reason || !ready) return;
    setSaving(true);
    const { error } = await supabase.rpc('mark_enquiry_unqualified', { p_enquiry: enquiry.id, p_reason: reason, p_note: note.trim() });
    setSaving(false);
    if (error) { toast.error(error.message); return; }
    toast.success(t('unqualified.sentToast').replace('{no}', enquiry.enquiry_no));
    onOpenChange(false);
  };

  return (
    <Dialog open={!!enquiry} onOpenChange={(open) => !saving && onOpenChange(open)}>
      <DialogContent className="max-w-[calc(100%-2rem)] md:max-w-lg p-0 overflow-hidden max-h-[92dvh] flex flex-col">
        <DialogHeader className="px-6 pt-6 pb-2">
          <DialogTitle className="flex items-center gap-2">
            <ShieldAlert className="w-5 h-5 text-warning" /> {t('unqualified.markTitle')}
          </DialogTitle>
          <DialogDescription>
            {enquiry ? `${enquiry.enquiry_no} · ${enquiry.name} · ${enquiry.phone}. ` : ''}{t('unqualified.markBody')}
          </DialogDescription>
        </DialogHeader>

        <div className="px-6 pb-4 space-y-5 overflow-y-auto">
          <div role="radiogroup" aria-label={t('unqualified.reason')} className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {UNQUALIFIED_REASONS.map((r) => {
              const on = reason === r;
              return (
                <button
                  key={r}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => setReason(r)}
                  className={`rounded-lg border px-3 py-2.5 text-left transition-colors ${on ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'border-border hover:bg-muted/50'}`}
                >
                  <span className="block text-sm font-semibold text-foreground">{t(`unqualified.reason.${r}`)}</span>
                  <span className="block text-xs text-muted-foreground mt-0.5">{t(`unqualified.reasonHint.${r}`)}</span>
                </button>
              );
            })}
          </div>

          <div className="space-y-2">
            <Label htmlFor="unq-note" className="text-sm font-medium">
              {t('unqualified.note')} <span className="text-destructive">*</span>
            </Label>
            <Textarea
              id="unq-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t('unqualified.notePlaceholder')}
              className="min-h-[96px]"
              aria-describedby="unq-note-help"
            />
            <p id="unq-note-help" className={`text-xs ${noteLength >= UNQUALIFIED_NOTE_MIN ? 'text-muted-foreground' : 'text-warning'}`}>
              {noteLength >= UNQUALIFIED_NOTE_MIN
                ? t('unqualified.noteHelp')
                : t('unqualified.noteMin').replace('{n}', String(UNQUALIFIED_NOTE_MIN - noteLength))}
            </p>
          </div>
        </div>

        <div className="px-6 py-4 border-t border-border flex gap-2 justify-end">
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={saving}>{t('common.cancel')}</Button>
          <Button onClick={submit} disabled={!ready || saving} className="gap-1.5">
            {saving && <Loader2 className="w-4 h-4 animate-spin" />} {t('unqualified.submit')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
