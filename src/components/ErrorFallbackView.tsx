import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Clock,
  Copy,
  HardDrive,
  Home,
  LogIn,
  RefreshCw,
  ServerCrash,
  ShieldAlert,
  Sparkles,
  WifiOff,
  Wrench,
} from 'lucide-react';
import {
  diagnoseError,
  formatSupportReport,
  getStoredLang,
  SUPPORT_PHONE_DISPLAY,
  SUPPORT_VIBER_URL,
  type ErrorCategory,
  type ErrorDiagnosis,
} from '@/lib/errorDiagnostics';
import type { Lang } from '@/lib/translations';
import { ViberIcon } from '@/components/ViberIcon';

interface ErrorFallbackViewProps {
  error: unknown;
  /** Optional React ErrorBoundary reset callback or custom retry handler. */
  onRetry?: () => void;
  /** Override title/reason/steps for domain-specific error states (e.g. RBAC load failure). */
  overrideDiagnosis?: Partial<Pick<ErrorDiagnosis, 'code' | 'title' | 'reason' | 'steps' | 'category' | 'primaryAction'>>;
  /** Optional Sentry event id for support correlation. */
  eventId?: string;
  /** 'fullscreen' for root/blocking errors; 'inline' when rendered inside AppLayout. */
  variant?: 'fullscreen' | 'inline';
}

const CATEGORY_VISUAL: Record<
  ErrorCategory,
  {
    Icon: React.ComponentType<{ className?: string }>;
    ring: string;
    iconBg: string;
    iconColor: string;
    pill: string;
  }
> = {
  offline: {
    Icon: WifiOff,
    ring: 'bg-amber-500/20',
    iconBg: 'bg-amber-500/12 border-amber-500/25',
    iconColor: 'text-amber-600 dark:text-amber-400',
    pill: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20',
  },
  timeout: {
    Icon: Clock,
    ring: 'bg-amber-500/20',
    iconBg: 'bg-amber-500/12 border-amber-500/25',
    iconColor: 'text-amber-600 dark:text-amber-400',
    pill: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20',
  },
  network: {
    Icon: WifiOff,
    ring: 'bg-orange-500/20',
    iconBg: 'bg-orange-500/12 border-orange-500/25',
    iconColor: 'text-orange-600 dark:text-orange-400',
    pill: 'bg-orange-500/10 text-orange-700 dark:text-orange-300 border-orange-500/20',
  },
  chunk: {
    Icon: Sparkles,
    ring: 'bg-[#0463CA]/20',
    iconBg: 'bg-[#0463CA]/12 border-[#0463CA]/25',
    iconColor: 'text-[#0463CA] dark:text-sky-400',
    pill: 'bg-[#0463CA]/10 text-[#0463CA] dark:text-sky-300 border-[#0463CA]/20',
  },
  auth: {
    Icon: LogIn,
    ring: 'bg-rose-500/20',
    iconBg: 'bg-rose-500/12 border-rose-500/25',
    iconColor: 'text-rose-600 dark:text-rose-400',
    pill: 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/20',
  },
  permission: {
    Icon: ShieldAlert,
    ring: 'bg-rose-500/20',
    iconBg: 'bg-rose-500/12 border-rose-500/25',
    iconColor: 'text-rose-600 dark:text-rose-400',
    pill: 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/20',
  },
  storage: {
    Icon: HardDrive,
    ring: 'bg-amber-500/20',
    iconBg: 'bg-amber-500/12 border-amber-500/25',
    iconColor: 'text-amber-600 dark:text-amber-400',
    pill: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20',
  },
  server: {
    Icon: ServerCrash,
    ring: 'bg-destructive/20',
    iconBg: 'bg-destructive/10 border-destructive/25',
    iconColor: 'text-destructive',
    pill: 'bg-destructive/10 text-destructive border-destructive/20',
  },
  validation: {
    Icon: AlertTriangle,
    ring: 'bg-amber-500/20',
    iconBg: 'bg-amber-500/12 border-amber-500/25',
    iconColor: 'text-amber-600 dark:text-amber-400',
    pill: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20',
  },
  runtime: {
    Icon: Wrench,
    ring: 'bg-destructive/20',
    iconBg: 'bg-destructive/10 border-destructive/25',
    iconColor: 'text-destructive',
    pill: 'bg-destructive/10 text-destructive border-destructive/20',
  },
  unknown: {
    Icon: AlertTriangle,
    ring: 'bg-destructive/20',
    iconBg: 'bg-destructive/10 border-destructive/25',
    iconColor: 'text-destructive',
    pill: 'bg-destructive/10 text-destructive border-destructive/20',
  },
};

const LABELS = {
  en: {
    whyTitle: 'Why this happened',
    fixTitle: 'How to fix it',
    supportTitle: 'Need help? Contact Support on Viber',
    supportSubtitle: 'Tap below to open Viber directly to our support team.',
    viberButton: `Chat on Viber · ${SUPPORT_PHONE_DISPLAY}`,
    copyReport: 'Copy Error Info',
    copied: 'Copied',
    technicalDetails: 'Technical details',
    tryAgain: 'Try Again',
    refreshPage: 'Refresh Page',
    loadLatest: 'Load Latest Version',
    signInAgain: 'Sign In Again',
    goDashboard: 'Go to Dashboard',
    pageLabel: 'Page',
    buildLabel: 'Build',
    statusLabel: 'Network',
    online: 'Online',
    offline: 'Offline',
  },
  mm: {
    whyTitle: 'ဘာကြောင့် ဖြစ်ရသလဲ',
    fixTitle: 'ဘယ်လို ဖြေရှင်းမလဲ',
    supportTitle: 'အကူအညီ လိုအပ်ပါသလား? Viber မှ ဆက်သွယ်ပါ',
    supportSubtitle: 'အောက်ပါခလုတ်ကို နှိပ်ပြီး Support Viber သို့ တိုက်ရိုက်စာပို့နိုင်ပါသည်။',
    viberButton: `Viber ဖြင့် ဆက်သွယ်မည် · ${SUPPORT_PHONE_DISPLAY}`,
    copyReport: 'အချက်အလက် ကူးယူမည်',
    copied: 'ကူးယူပြီးပါပြီ',
    technicalDetails: 'နည်းပညာဆိုင်ရာ အသေးစိတ်',
    tryAgain: 'ပြန်ကြိုးစားမည်',
    refreshPage: 'စာမျက်နှာ ပြန်ဖွင့်မည်',
    loadLatest: 'ဗားရှင်းအသစ် ဖွင့်မည်',
    signInAgain: 'ပြန်လည်ဝင်ရောက်မည်',
    goDashboard: 'Dashboard သို့ သွားမည်',
    pageLabel: 'စာမျက်နှာ',
    buildLabel: 'ဗားရှင်း',
    statusLabel: 'အင်တာနက်',
    online: 'ချိတ်ဆက်ထားသည်',
    offline: 'ပြတ်တောက်နေသည်',
  },
} as const;

/**
 * Full-featured, calm, Apple/Google-inspired error recovery screen.
 * Designed to work BOTH inside the app shell AND standalone at the root
 * Sentry.ErrorBoundary (zero dependency on Router or TranslationProvider).
 */
export default function ErrorFallbackView({
  error,
  onRetry,
  overrideDiagnosis,
  eventId,
  variant = 'fullscreen',
}: ErrorFallbackViewProps) {
  const [lang, setLang] = useState<Lang>(() => getStoredLang());
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const diagnosis = useMemo(() => {
    const base = diagnoseError(error, lang, { eventId });
    return overrideDiagnosis ? { ...base, ...overrideDiagnosis } : base;
  }, [error, lang, eventId, overrideDiagnosis]);

  const copy = LABELS[lang];
  const visual = CATEGORY_VISUAL[diagnosis.category] ?? CATEGORY_VISUAL.unknown;
  const StatusIcon = visual.Icon;

  const handlePrimaryAction = () => {
    switch (diagnosis.primaryAction) {
      case 'update':
      case 'reload':
        window.location.reload();
        return;
      case 'relogin':
        window.location.assign('/login');
        return;
      case 'home':
        window.location.assign('/dashboard');
        return;
      case 'retry':
      default:
        if (onRetry) {
          onRetry();
        } else {
          window.location.reload();
        }
    }
  };

  const primaryLabel = (() => {
    switch (diagnosis.primaryAction) {
      case 'update':
        return copy.loadLatest;
      case 'reload':
        return copy.refreshPage;
      case 'relogin':
        return copy.signInAgain;
      case 'home':
        return copy.goDashboard;
      case 'retry':
      default:
        return onRetry ? copy.tryAgain : copy.refreshPage;
    }
  })();

  const handleCopyReport = async () => {
    const report = formatSupportReport(diagnosis);
    try {
      await navigator.clipboard.writeText(report);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2400);
    } catch {
      // Fallback for older WebViews without Clipboard API
      const textarea = document.createElement('textarea');
      textarea.value = report;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      try {
        document.execCommand('copy');
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2400);
      } finally {
        document.body.removeChild(textarea);
      }
    }
  };

  const toggleLang = (next: Lang) => {
    setLang(next);
    try {
      localStorage.setItem('crm-lang', next);
    } catch {
      /* ignore */
    }
  };

  const wrapperClass =
    variant === 'fullscreen'
      ? 'relative min-h-screen w-full flex items-center justify-center overflow-hidden bg-[#F8FAFC] dark:bg-[#0B1220] px-4 py-8'
      : 'relative w-full flex items-center justify-center px-4 py-8 sm:py-12';

  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;

  return (
    <div role="alert" aria-live="assertive" className={wrapperClass}>
      {variant === 'fullscreen' && (
        <div className="pointer-events-none absolute inset-0 overflow-hidden">
          <div className="absolute -top-28 -left-24 w-96 h-96 rounded-full bg-[#0A2540]/8 dark:bg-[#D4AF37]/10 blur-3xl" />
          <div className="absolute -bottom-32 -right-20 w-[26rem] h-[26rem] rounded-full bg-[#7360F2]/10 dark:bg-[#7360F2]/15 blur-3xl" />
        </div>
      )}

      <div className="relative w-full max-w-lg animate-fade-in-up">
        <div className="rounded-3xl border border-border/60 bg-white/95 dark:bg-[#111927]/95 backdrop-blur-xl shadow-elevated overflow-hidden">
          {/* Top bar: error code badge + language switcher */}
          <div className="flex items-center justify-between gap-3 px-6 pt-5 pb-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-mono font-semibold tracking-wide ${visual.pill}`}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-current" />
              {diagnosis.code}
            </span>

            <div className="inline-flex items-center rounded-full border border-border/70 bg-muted/50 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => toggleLang('en')}
                className={`min-h-0 rounded-full px-2.5 py-1 font-medium transition-colors ${
                  lang === 'en'
                    ? 'bg-background text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                EN
              </button>
              <button
                type="button"
                onClick={() => toggleLang('mm')}
                className={`min-h-0 rounded-full px-2.5 py-1 font-medium transition-colors ${
                  lang === 'mm'
                    ? 'bg-background text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                မြန်မာ
              </button>
            </div>
          </div>

          <div className="px-6 pt-3 pb-6 space-y-5">
            {/* Hero icon + calm headline */}
            <div className="flex flex-col items-center text-center">
              <div className="relative mb-4">
                <div className={`absolute -inset-2 rounded-2xl blur-xl opacity-70 ${visual.ring}`} />
                <div
                  className={`relative flex h-14 w-14 items-center justify-center rounded-2xl border ${visual.iconBg}`}
                >
                  <StatusIcon className={`h-7 w-7 ${visual.iconColor}`} />
                </div>
              </div>
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-foreground">
                {diagnosis.title}
              </h1>
            </div>

            {/* Diagnostic Panel 1: WHY this happened */}
            <div className="rounded-2xl border border-border/60 bg-muted/35 dark:bg-muted/20 p-4 space-y-1.5">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                {copy.whyTitle}
              </p>
              <p className="text-sm leading-relaxed text-foreground">{diagnosis.reason}</p>
            </div>

            {/* Diagnostic Panel 2: HOW to fix it */}
            <div className="rounded-2xl border border-border/60 bg-background/60 p-4 space-y-2.5">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                {copy.fixTitle}
              </p>
              <ol className="space-y-2">
                {diagnosis.steps.map((step, idx) => (
                  <li key={idx} className="flex items-start gap-2.5 text-sm leading-relaxed text-foreground">
                    <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#0A2540]/10 dark:bg-[#D4AF37]/15 text-[11px] font-bold text-[#0A2540] dark:text-[#D4AF37]">
                      {idx + 1}
                    </span>
                    <span className="flex-1">{step}</span>
                  </li>
                ))}
              </ol>
            </div>

            {/* Primary & Secondary Actions */}
            <div className="flex flex-col sm:flex-row gap-2.5">
              <button
                type="button"
                onClick={handlePrimaryAction}
                className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl gradient-primary hover:gradient-primary-hover text-white font-semibold text-sm px-4 h-12 shadow-card transition-all active:scale-[0.98]"
              >
                <RefreshCw className="h-4 w-4" />
                {primaryLabel}
              </button>

              {diagnosis.primaryAction !== 'home' && (
                <button
                  type="button"
                  onClick={() => window.location.assign('/dashboard')}
                  className="inline-flex items-center justify-center gap-2 rounded-xl border border-border bg-background hover:bg-muted/60 text-foreground font-medium text-sm px-4 h-12 transition-colors active:scale-[0.98]"
                >
                  <Home className="h-4 w-4" />
                  {copy.goDashboard}
                </button>
              )}
            </div>

            {/* Direct Viber Support Card */}
            <div className="rounded-2xl border border-[#7360F2]/25 bg-[#7360F2]/[0.06] dark:bg-[#7360F2]/[0.12] p-4 space-y-3">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#7360F2] text-white shadow-sm">
                  <ViberIcon className="h-5 w-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-foreground leading-snug">
                    {copy.supportTitle}
                  </p>
                  <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">
                    {copy.supportSubtitle}
                  </p>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row gap-2">
                <a
                  href={SUPPORT_VIBER_URL}
                  className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-[#7360F2] hover:bg-[#5F4CD6] text-white font-semibold text-sm px-4 h-11 min-h-[44px] shadow-sm transition-all active:scale-[0.98]"
                >
                  <ViberIcon className="h-4 w-4 shrink-0" />
                  <span>{copy.viberButton}</span>
                </a>

                <button
                  type="button"
                  onClick={handleCopyReport}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#7360F2]/30 bg-white/80 dark:bg-background/60 hover:bg-white dark:hover:bg-background text-foreground font-medium text-xs px-3.5 h-11 min-h-[44px] transition-colors shrink-0"
                >
                  {copied ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                      <span className="text-emerald-700 dark:text-emerald-400">{copy.copied}</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5 text-[#7360F2]" />
                      <span>{copy.copyReport}</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Collapsible Technical Details (calm by default, informative when expanded) */}
            <div className="border-t border-border/60 pt-3">
              <button
                type="button"
                onClick={() => setDetailsOpen((o) => !o)}
                className="w-full min-h-0 flex items-center justify-between py-1 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
                aria-expanded={detailsOpen}
              >
                <span>{copy.technicalDetails}</span>
                <ChevronDown
                  className={`h-4 w-4 transition-transform duration-200 ${detailsOpen ? 'rotate-180' : ''}`}
                />
              </button>

              {detailsOpen && (
                <div className="mt-2.5 rounded-xl bg-muted/50 border border-border/60 p-3 text-[11px] font-mono text-muted-foreground space-y-1.5 break-words">
                  <div className="text-foreground font-medium">{diagnosis.technicalDetail}</div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1 border-t border-border/50 text-[10px]">
                    <span>
                      {copy.pageLabel}: {diagnosis.route}
                    </span>
                    <span>
                      {copy.buildLabel}: v{diagnosis.version} ({diagnosis.buildId})
                    </span>
                    <span>
                      {copy.statusLabel}: {isOnline ? copy.online : copy.offline}
                    </span>
                    {diagnosis.eventId && <span>Event: {diagnosis.eventId}</span>}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
