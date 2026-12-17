import { toast, type ExternalToast } from 'sonner';
import {
  diagnoseError,
  getStoredLang,
  openViberSupport,
  SUPPORT_PHONE_DISPLAY,
} from '@/lib/errorDiagnostics';

let installed = false;
let rawToastError: typeof toast.error | null = null;

/** Heuristic: simple client-side form reminders ("Enter password", "Select a
 * category", "Password must be at least 6 characters") should stay short and
 * uncluttered, whereas actual failures get the full why + fix + Viber CTA. */
function looksLikeSimpleFormHint(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m.includes('please enter') ||
    m.includes('please select') ||
    m.includes('please fill') ||
    m.includes('must be at least') ||
    m.includes('do not match') ||
    m.includes('must be different') ||
    m.includes('is required') ||
    m.includes('ထည့်ပါ') ||
    m.includes('ရွေးပါ') ||
    m.includes('မတူညီပါ')
  );
}

/** Shows a rich diagnostic toast for any error: clear title, WHY it happened,
 * HOW to fix it, and a direct 1-tap Viber Support button (09787950760). */
export function showDiagnosticErrorToast(error: unknown, data?: ExternalToast) {
  const emit = rawToastError ?? toast.error;
  const lang = getStoredLang();
  const diagnosis = diagnoseError(error, lang);
  const firstStep = diagnosis.steps[0];
  const fixPrefix = lang === 'mm' ? 'ဖြေရှင်းနည်း:' : 'Fix:';
  const viberLabel = lang === 'mm' ? `Viber (${SUPPORT_PHONE_DISPLAY})` : `Viber Support`;

  return emit(diagnosis.title, {
    duration: 9000,
    ...data,
    description:
      data?.description ??
      (firstStep ? `${diagnosis.reason} ${fixPrefix} ${firstStep}` : diagnosis.reason),
    action: data?.action ?? {
      label: viberLabel,
      onClick: () => openViberSupport(),
    },
  });
}

/**
 * Enhances Sonner's `toast.error()` globally once at app startup so every
 * operational error across all pages automatically explains WHY it happened,
 * HOW to fix it, and offers a 1-tap Viber Support button (09787950760).
 */
export function installGlobalToastErrorEnhancer(): void {
  if (installed) return;
  installed = true;

  const original = toast.error.bind(toast);
  rawToastError = original;

  toast.error = ((message: Parameters<typeof toast.error>[0], data?: ExternalToast) => {
    // Only enrich plain string messages that haven't already customized description/action.
    if (typeof message !== 'string') {
      return original(message, data);
    }

    const lang = getStoredLang();
    const diagnosis = diagnoseError(message, lang);

    // Keep simple inline form validation reminders crisp.
    if (diagnosis.code === 'UNKNOWN_ERROR' && looksLikeSimpleFormHint(message)) {
      return original(message, data);
    }

    const isKnownSystemCase = diagnosis.code !== 'UNKNOWN_ERROR';
    const firstStep = diagnosis.steps[0];
    const fixPrefix = lang === 'mm' ? 'ဖြေရှင်းနည်း:' : 'Fix:';
    const viberLabel = lang === 'mm' ? `Viber (${SUPPORT_PHONE_DISPLAY})` : 'Viber Support';

    const title = isKnownSystemCase ? diagnosis.title : message;
    const defaultDescription = isKnownSystemCase
      ? `${diagnosis.reason}${firstStep ? ` ${fixPrefix} ${firstStep}` : ''}`
      : lang === 'mm'
        ? `ထပ်မံကြိုးစားကြည့်ပါ။ ဆက်ဖြစ်နေပါက Viber (${SUPPORT_PHONE_DISPLAY}) မှ ဆက်သွယ်ပါ။`
        : `Please try again. If this keeps happening, contact Support on Viber (${SUPPORT_PHONE_DISPLAY}).`;

    return original(title, {
      duration: 8500,
      ...data,
      description: data?.description ?? defaultDescription,
      action: data?.action ?? {
        label: viberLabel,
        onClick: () => openViberSupport(),
      },
    });
  }) as typeof toast.error;
}
