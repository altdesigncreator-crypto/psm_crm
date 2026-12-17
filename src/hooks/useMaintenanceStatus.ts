import { useEffect, useState } from 'react';
import { supabase } from '@/db/supabase';
import { cacheGet, cacheSet } from '@/lib/localCache';
import type { MaintenanceSettings } from '@/types';

const CACHE_KEY = 'maintenance_settings';
// The last known state opens the app instantly; it's re-checked on every
// launch and kept live over realtime, so a long TTL only removes a
// network wait from the splash screen.
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
// Hard cap on how long a first-time cold launch (empty cache) waits on the
// maintenance query before letting the login/app UI render. The query still
// finishes in the background and will engage the gate if maintenance is on.
const SPLASH_GUARD_MS = 4_000;

/** Whether the site-wide maintenance gate is currently on — checked before
 * anything else renders (see App.tsx), and kept live via Realtime so an
 * already-open tab flips to the gate (or back) without needing a refresh.
 * Boots instantly from the last known value on repeat visits (a cache hit
 * skips the loading state entirely) while still refreshing from the network
 * right away in the background to catch anything toggled while offline.
 * Fails OPEN: any read error (including the table not existing yet, before
 * the migration has been run) is treated as "not in maintenance" rather
 * than locking everyone out over a transient/setup issue. */
export function useMaintenanceStatus() {
  const cached = cacheGet<MaintenanceSettings | null>(CACHE_KEY, CACHE_TTL_MS);
  const [settings, setSettings] = useState<MaintenanceSettings | null>(cached ?? null);
  const [loading, setLoading] = useState(cached === undefined);

  useEffect(() => {
    let active = true;
    const guardTimer =
      cached === undefined
        ? window.setTimeout(() => {
            if (active) setLoading(false);
          }, SPLASH_GUARD_MS)
        : undefined;

    const load = async () => {
      try {
        const { data, error } = await supabase.from('maintenance_settings').select('*').eq('id', 1).maybeSingle();
        if (!active) return;
        const resolved = error ? null : (data as MaintenanceSettings) || null;
        setSettings(resolved);
        cacheSet(CACHE_KEY, resolved);
      } catch {
        // Network failure/timeout — fail open (see doc comment above)
        // rather than leaving `loading` true and the splash screen stuck.
        if (!active) return;
        setSettings(null);
      } finally {
        window.clearTimeout(guardTimer);
        if (active) setLoading(false);
      }
    };
    load();

    const channel = supabase
      .channel('maintenance-settings-gate')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'maintenance_settings' }, load)
      .subscribe();

    return () => {
      active = false;
      window.clearTimeout(guardTimer);
      supabase.removeChannel(channel);
    };
  }, []);

  return { isEnabled: !!settings?.is_enabled, settings, loading };
}
