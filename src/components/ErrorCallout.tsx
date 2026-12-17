import { useMemo } from 'react';
import { AlertCircle, Clock, RefreshCw, ShieldAlert, WifiOff } from 'lucide-react';
import {
  diagnoseError,
  getStoredLang,
  SUPPORT_PHONE_DISPLAY,
  SUPPORT_VIBER_URL,
  type ErrorCategory,
} from '@/lib/errorDiagnostics';
import type { Lang } from '@/lib/translations';
import { ViberIcon } from '@/components/ViberIcon';

interface ErrorCalloutProps {
  error: unknown;
  lang?: Lang;
  onRetry?: () => void;
  className?: string;
}

function getCategoryIcon(category: ErrorCategory) {
  switch (category) {
    case 'offline':
    case 'network':
      return WifiOff;
    case 'timeout':
      return Clock;
    case 'permission':
      return ShieldAlert;
    default:
      return AlertCircle;
  }
}

/**
 * Compact, high-craft inline error card for forms and embedded panels (e.g.
 * Login, Update check). Shows WHY the error occurred, HOW to fix it, an
 * optional retry button, and a direct 1-tap Viber Support link (09787950760).
 */
export default function ErrorCallout({ error, lang, onRetry, className = '' }: ErrorCalloutProps) {
  const activeLang = lang ?? getStoredLang();
  const diagnosis = useMemo(() => diagnoseError(error, activeLang), [error, activeLang]);
  const Icon = getCategoryIcon(diagnosis.category);

  const isMm = activeLang === 'mm';

  return (
    <div
      role="alert"
      className={`rounded-xl border border-destructive/25 bg-destructive/[0.06] dark:bg-destructive/[0.12] p-3.5 text-left space-y-2.5 animate-fade-in-up ${className}`}
    >
      <div className="flex items-start gap-2.5">
        <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-destructive/15 text-destructive">
          <Icon className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-semibold text-destructive leading-snug">{diagnosis.title}</p>
            <span className="shrink-0 rounded bg-destructive/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-destructive/80">
              {diagnosis.code}
            </span>
          </div>
          <p className="text-xs leading-relaxed text-foreground/90">{diagnosis.reason}</p>
        </div>
      </div>

      {diagnosis.steps.length > 0 && (
        <div className="rounded-lg bg-background/70 dark:bg-background/40 border border-border/50 px-3 py-2 space-y-1">
          <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            {isMm ? 'ဖြေရှင်းနည်း' : 'How to fix'}
          </p>
          <ul className="space-y-1">
            {diagnosis.steps.slice(0, 2).map((step, i) => (
              <li key={i} className="text-xs leading-snug text-muted-foreground flex items-start gap-1.5">
                <span className="font-semibold text-foreground/70">{i + 1}.</span>
                <span>{step}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <a
          href={SUPPORT_VIBER_URL}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#7360F2] hover:bg-[#5F4CD6] text-white text-xs font-semibold px-3 py-1.5 min-h-[34px] shadow-sm transition-colors"
        >
          <ViberIcon className="h-3.5 w-3.5 shrink-0" />
          <span>
            {isMm
              ? `Viber Support (${SUPPORT_PHONE_DISPLAY})`
              : `Contact Support on Viber (${SUPPORT_PHONE_DISPLAY})`}
          </span>
        </a>

        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background hover:bg-muted text-foreground text-xs font-medium px-3 py-1.5 min-h-[34px] transition-colors"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{isMm ? 'ပြန်ကြိုးစားမည်' : 'Try Again'}</span>
          </button>
        )}
      </div>
    </div>
  );
}
