import { useEffect, useRef, useState } from 'react';
import * as Sentry from '@sentry/react';
import { Wifi, WifiOff } from 'lucide-react';
import { toast } from 'sonner';
import {
  diagnoseError,
  getStoredLang,
  SUPPORT_PHONE_DISPLAY,
  SUPPORT_VIBER_URL,
} from '@/lib/errorDiagnostics';
import { showDiagnosticErrorToast } from '@/lib/errorToast';
import { ViberIcon } from '@/components/ViberIcon';

const DEDUPE_WINDOW_MS = 4_500;

function isBenignNoise(error: unknown): boolean {
  const msg =
    typeof error === 'string'
      ? error
      : error instanceof Error
        ? `${error.name} ${error.message}`
        : String(error ?? '');
  const lower = msg.toLowerCase();
  // Browser layout observation noise and intentional component-unmount aborts
  return (
    lower.includes('resizeobserver loop') ||
    lower.includes('script error.') ||
    (error instanceof DOMException && error.name === 'AbortError' && !lower.includes('timed out'))
  );
}

/**
 * Global runtime resilience monitor:
 *  - Catches unhandled Promise rejections and uncaught JS errors outside React
 *    Error Boundaries, showing WHY they occurred + HOW to fix + Viber Support.
 *  - Catches Vite dynamic-import preload failures (after a fresh deploy) and
 *    offers a 1-tap reload into the newest version.
 *  - Shows a calm live banner whenever the device goes offline.
 */
export default function GlobalErrorMonitor() {
  const [isOffline, setIsOffline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine === false : false,
  );
  const lastShownRef = useRef<{ key: string; at: number }>({ key: '', at: 0 });

  useEffect(() => {
    const surfaceError = (err: unknown) => {
      if (isBenignNoise(err)) return;

      const lang = getStoredLang();
      const diagnosis = diagnoseError(err, lang);
      const dedupeKey = `${diagnosis.code}:${diagnosis.technicalDetail.slice(0, 80)}`;
      const now = Date.now();
      if (lastShownRef.current.key === dedupeKey && now - lastShownRef.current.at < DEDUPE_WINDOW_MS) {
        return;
      }
      lastShownRef.current = { key: dedupeKey, at: now };

      Sentry.captureException(err instanceof Error ? err : new Error(diagnosis.technicalDetail));

      if (diagnosis.category === 'chunk') {
        showDiagnosticErrorToast(err, {
          duration: 12_000,
          action: {
            label: lang === 'mm' ? 'ဗားရှင်းအသစ် ဖွင့်မည်' : 'Load Latest Version',
            onClick: () => window.location.reload(),
          },
        });
        return;
      }

      showDiagnosticErrorToast(err);
    };

    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      surfaceError(event.reason);
    };

    const onWindowError = (event: ErrorEvent) => {
      surfaceError(event.error ?? event.message);
    };

    const onVitePreloadError = (event: Event) => {
      event.preventDefault();
      surfaceError(new Error('Failed to fetch dynamically imported module'));
    };

    const onOffline = () => setIsOffline(true);
    const onOnline = () => {
      setIsOffline(false);
      const lang = getStoredLang();
      toast.success(
        lang === 'mm' ? 'အင်တာနက် ပြန်လည်ချိတ်ဆက်ပြီးပါပြီ' : 'Back online',
        {
          icon: <Wifi className="h-4 w-4 text-emerald-600" />,
          duration: 3000,
        },
      );
    };

    window.addEventListener('unhandledrejection', onUnhandledRejection);
    window.addEventListener('error', onWindowError);
    window.addEventListener('vite:preloadError', onVitePreloadError);
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);

    return () => {
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
      window.removeEventListener('error', onWindowError);
      window.removeEventListener('vite:preloadError', onVitePreloadError);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, []);

  if (!isOffline) return null;

  const isMm = getStoredLang() === 'mm';

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed top-[env(safe-area-inset-top)] inset-x-0 z-[95] px-3 pt-2 pointer-events-none"
    >
      <div className="mx-auto max-w-xl pointer-events-auto flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-amber-500/30 bg-amber-50/95 dark:bg-amber-950/95 backdrop-blur-md px-4 py-2.5 shadow-elevated text-amber-950 dark:text-amber-100">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-500/20 text-amber-700 dark:text-amber-300">
            <WifiOff className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-semibold leading-tight">
              {isMm ? 'အင်တာနက် ပြတ်တောက်နေပါသည်' : 'You are offline'}
            </p>
            <p className="text-[11px] text-amber-800/90 dark:text-amber-200/80 leading-snug">
              {isMm
                ? 'Wi-Fi သို့မဟုတ် Mobile Data ဖွင့်ပြီး ပြန်လည်ချိတ်ဆက်ပါ။'
                : 'Turn on Wi-Fi or mobile data to sync changes with the server.'}
            </p>
          </div>
        </div>

        <a
          href={SUPPORT_VIBER_URL}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#7360F2] hover:bg-[#5F4CD6] text-white text-[11px] font-semibold px-2.5 py-1.5 min-h-[32px] shrink-0 transition-colors"
        >
          <ViberIcon className="h-3.5 w-3.5" />
          <span>{SUPPORT_PHONE_DISPLAY}</span>
        </a>
      </div>
    </div>
  );
}
