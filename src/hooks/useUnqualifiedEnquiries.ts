import { useEffect, useRef, useState } from 'react';
import { supabase } from '@/db/supabase';
import type { Enquiry } from '@/types';

/** The enquiry statuses shown in the Pipeline's Unqualified column. */
export const UNQUALIFIED_STATUSES = ['unqualified_pending', 'unqualified'] as const;

const COLUMNS = [
  'id', 'enquiry_no', 'name', 'phone', 'category', 'source', 'preferred_project', 'budget', 'assigned_to', 'status',
  'unqualified_reason', 'unqualified_note', 'unqualified_requested_by', 'unqualified_requested_at',
  'unqualified_reviewed_by', 'unqualified_reviewed_at', 'created_at', 'updated_at',
].join(',');
const PAGE = 1000;

/**
 * Enquiries marked unqualified (confirmed or still waiting for review) that
 * the viewer may see. RLS scopes the rows exactly like the Enquiries page:
 * own for sales, department for admins. Only these rows are fetched, not
 * the whole enquiries table.
 *
 * Kept live the same way as the Enquiries page: realtime, plus a refetch
 * when the tab comes back to the front (a backgrounded phone can drop the
 * socket). Overlapping fetches are sequenced so only the latest one writes.
 */
export function useUnqualifiedEnquiries(userId: string | undefined) {
  const [enquiries, setEnquiries] = useState<Enquiry[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    if (!userId) return;
    let active = true;

    const load = async () => {
      const mine = ++seq.current;
      try {
        const rows: Enquiry[] = [];
        for (let from = 0; ; from += PAGE) {
          const { data, error } = await supabase
            .from('enquiries')
            .select(COLUMNS)
            .in('status', [...UNQUALIFIED_STATUSES])
            .order('updated_at', { ascending: false })
            .order('id', { ascending: true })
            .range(from, from + PAGE - 1);
          if (error) throw error;
          rows.push(...((data ?? []) as unknown as Enquiry[]));
          if (!data || data.length < PAGE) break;
        }
        if (active && mine === seq.current) { setEnquiries(rows); setFailed(false); }
      } catch (err) {
        console.error('Failed to load unqualified enquiries:', err);
        if (active && mine === seq.current) setFailed(true);
      } finally {
        if (active && mine === seq.current) setLoading(false);
      }
    };

    load();
    const onForeground = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onForeground);
    window.addEventListener('focus', onForeground);
    // Any enquiry change can move one into or out of these statuses.
    const channel = supabase
      .channel(`pipeline-unqualified-${userId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'enquiries' }, () => load())
      .subscribe();

    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onForeground);
      window.removeEventListener('focus', onForeground);
      supabase.removeChannel(channel);
    };
  }, [userId]);

  return { enquiries, loading, failed };
}
