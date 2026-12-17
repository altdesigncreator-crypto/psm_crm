import { APP_BUILD } from '@/lib/appUpdate';
import type { Lang } from '@/lib/translations';

export const SUPPORT_PHONE_DISPLAY = '09787950760';
export const SUPPORT_PHONE_E164 = '+959787950760';
/** Opens the Viber app directly to a 1-on-1 chat with PSM CRM Support. */
export const SUPPORT_VIBER_URL = 'viber://chat?number=%2B959787950760';
export const SUPPORT_TEL_URL = 'tel:+959787950760';

export type ErrorCategory =
  | 'offline'
  | 'chunk'
  | 'timeout'
  | 'network'
  | 'auth'
  | 'permission'
  | 'validation'
  | 'storage'
  | 'server'
  | 'runtime'
  | 'unknown';

export type PrimaryActionKind = 'retry' | 'reload' | 'update' | 'relogin' | 'home';

export interface ErrorDiagnosis {
  code: string;
  category: ErrorCategory;
  title: string;
  /** Plain-language explanation of WHY the error occurred. */
  reason: string;
  /** Ordered, actionable steps explaining HOW to fix it. */
  steps: string[];
  primaryAction: PrimaryActionKind;
  /** True when the error is a system/transport/server fault rather than a simple form reminder. */
  isSystemError: boolean;
  /** Raw diagnostic context for engineers & support. */
  technicalDetail: string;
  route: string;
  timestamp: string;
  buildId: string;
  version: string;
  eventId?: string;
}

export function getStoredLang(): Lang {
  try {
    return localStorage.getItem('crm-lang') === 'mm' ? 'mm' : 'en';
  } catch {
    return 'en';
  }
}

/** Routes the user directly to the Viber chat with support (+959787950760). */
export function openViberSupport(): void {
  const link = document.createElement('a');
  link.href = SUPPORT_VIBER_URL;
  link.rel = 'noopener noreferrer';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

/** Extracts the most informative raw message + code from any thrown value. */
export function extractRawError(error: unknown): {
  name: string;
  message: string;
  code: string;
  status?: number;
} {
  if (typeof error === 'string') {
    return { name: 'Error', message: error.trim(), code: '' };
  }
  if (error instanceof Error) {
    const anyErr = error as Error & { code?: string | number; status?: number; details?: string; hint?: string };
    const extra = [anyErr.details, anyErr.hint].filter(Boolean).join(' — ');
    return {
      name: error.name || 'Error',
      message: extra ? `${error.message} (${extra})` : error.message || error.name,
      code: anyErr.code != null ? String(anyErr.code) : '',
      status: typeof anyErr.status === 'number' ? anyErr.status : undefined,
    };
  }
  if (error && typeof error === 'object') {
    const obj = error as Record<string, unknown>;
    const msg =
      (typeof obj.message === 'string' && obj.message) ||
      (typeof obj.error_description === 'string' && obj.error_description) ||
      (typeof obj.error === 'string' && obj.error) ||
      (typeof obj.msg === 'string' && obj.msg) ||
      '';
    return {
      name: typeof obj.name === 'string' ? obj.name : 'Error',
      message: msg.trim(),
      code: obj.code != null ? String(obj.code) : '',
      status: typeof obj.status === 'number' ? obj.status : undefined,
    };
  }
  return { name: 'Error', message: '', code: '' };
}

interface BilingualTemplate {
  code: string;
  category: ErrorCategory;
  primaryAction: PrimaryActionKind;
  isSystemError: boolean;
  en: { title: string; reason: string; steps: string[] };
  mm: { title: string; reason: string; steps: string[] };
}

const TEMPLATES = {
  offline: {
    code: 'NET_OFFLINE',
    category: 'offline',
    primaryAction: 'retry',
    isSystemError: true,
    en: {
      title: 'No internet connection',
      reason: 'Your device is currently offline, so the CRM could not communicate with the server.',
      steps: [
        'Turn on Wi-Fi or mobile data and check that Airplane Mode is off.',
        'Wait a few seconds for signal to return, then tap Try Again.',
      ],
    },
    mm: {
      title: 'အင်တာနက် ချိတ်ဆက်မှု မရှိပါ',
      reason: 'သင့်ဖုန်း သို့မဟုတ် ကွန်ပျူတာတွင် အင်တာနက် ပြတ်တောက်နေသောကြောင့် ဆာဗာနှင့် ချိတ်ဆက်၍ မရပါ။',
      steps: [
        'Wi-Fi သို့မဟုတ် Mobile Data ဖွင့်ထားကြောင်းနှင့် Airplane Mode ပိတ်ထားကြောင်း စစ်ဆေးပါ။',
        'လိုင်းပြန်ကောင်းလာပါက “ပြန်ကြိုးစားမည်” ကို နှိပ်ပါ။',
      ],
    },
  },
  chunk: {
    code: 'APP_OUTDATED',
    category: 'chunk',
    primaryAction: 'update',
    isSystemError: true,
    en: {
      title: 'New app version available',
      reason: 'A newer version of PSM CRM was just published while this page was open, so the previous screen file is no longer available.',
      steps: [
        'Tap "Load Latest Version" below to refresh into the newest release.',
        'Your signed-in session is preserved — you will not lose access.',
      ],
    },
    mm: {
      title: 'App ဗားရှင်းအသစ် ထွက်ရှိထားပါသည်',
      reason: 'သင်အသုံးပြုနေစဉ် PSM CRM ဗားရှင်းအသစ် တင်လိုက်သောကြောင့် ယခင်စာမျက်နှာဖိုင်ကို ဖွင့်၍ မရတော့ပါ။',
      steps: [
        'အောက်ပါ “ဗားရှင်းအသစ် ဖွင့်မည်” ခလုတ်ကို နှိပ်ပြီး အသစ်ပြန်ဖွင့်ပါ။',
        'သင့်အကောင့် ဝင်ရောက်မှု မပျောက်ဘဲ ဆက်လက်အသုံးပြုနိုင်ပါသည်။',
      ],
    },
  },
  timeout: {
    code: 'NET_TIMEOUT',
    category: 'timeout',
    primaryAction: 'retry',
    isSystemError: true,
    en: {
      title: 'Connection timed out',
      reason: 'The server took too long to respond. This usually happens on weak mobile signal or when switching between Wi-Fi and mobile data.',
      steps: [
        'Check your internet speed or switch between Wi-Fi and mobile data.',
        'Tap Try Again — if it keeps timing out, contact support on Viber.',
      ],
    },
    mm: {
      title: 'ချိတ်ဆက်မှု အချိန်ကုန်သွားပါသည်',
      reason: 'ဆာဗာမှ တုံ့ပြန်ချိန် ကြာမြင့်သွားပါသည်။ အင်တာနက်လိုင်း အားနည်းချိန် သို့မဟုတ် Wi-Fi နှင့် Data ပြောင်းချိန်တွင် ဖြစ်တတ်ပါသည်။',
      steps: [
        'အင်တာနက်လိုင်းကို စစ်ဆေးပါ သို့မဟုတ် Wi-Fi နှင့် Mobile Data ပြောင်းသုံးကြည့်ပါ။',
        '“ပြန်ကြိုးစားမည်” ကို နှိပ်ပါ။ ဆက်ဖြစ်နေပါက Viber မှ ဆက်သွယ်ပါ။',
      ],
    },
  },
  network: {
    code: 'NET_UNREACHABLE',
    category: 'network',
    primaryAction: 'retry',
    isSystemError: true,
    en: {
      title: 'Cannot reach the server',
      reason: 'The request could not reach our server due to an unstable network, firewall/ISP filtering, or a brief connection drop.',
      steps: [
        'Confirm you have a working internet connection and tap Try Again.',
        'If using office Wi-Fi, try switching to mobile data or reload the page.',
        'If this persists across networks, tap Contact Support on Viber below.',
      ],
    },
    mm: {
      title: 'ဆာဗာနှင့် ချိတ်ဆက်၍ မရပါ',
      reason: 'အင်တာနက်လိုင်း မတည်ငြိမ်ခြင်း၊ ကွန်ရက်ကန့်သတ်ချက် သို့မဟုတ် ခေတ္တချိတ်ဆက်မှု ပြတ်တောက်ခြင်းကြောင့် ဆာဗာသို့ မရောက်နိုင်ပါ။',
      steps: [
        'အင်တာနက် ကောင်းမွန်ကြောင်း စစ်ဆေးပြီး “ပြန်ကြိုးစားမည်” ကို နှိပ်ပါ။',
        'Wi-Fi သုံးနေပါက Mobile Data သို့ ပြောင်းကြည့်ပါ သို့မဟုတ် စာမျက်နှာကို ပြန်ဖွင့်ပါ။',
        'ဆက်လက်ဖြစ်ပွားနေပါက အောက်ပါ Viber ခလုတ်မှ ဆက်သွယ်ပါ။',
      ],
    },
  },
  authInvalid: {
    code: 'AUTH_INVALID',
    category: 'auth',
    primaryAction: 'retry',
    isSystemError: false,
    en: {
      title: 'Incorrect email or password',
      reason: 'The email address or password you entered does not match an active PSM CRM staff account.',
      steps: [
        'Check for typos, extra spaces, or Caps Lock in your email and password.',
        'If you forgot your password, contact support on Viber for a password reset.',
      ],
    },
    mm: {
      title: 'အီးမေးလ် သို့မဟုတ် စကားဝှက် မှားနေပါသည်',
      reason: 'သင်ထည့်သွင်းလိုက်သော အီးမေးလ် သို့မဟုတ် စကားဝှက်သည် ဝန်ထမ်းအကောင့်နှင့် မကိုက်ညီပါ။',
      steps: [
        'အီးမေးလ်နှင့် စကားဝှက် စာလုံးပေါင်း၊ Space ပိုနှင့် Caps Lock တို့ကို ပြန်စစ်ပါ။',
        'စကားဝှက် မေ့နေပါက အောက်ပါ Viber မှတစ်ဆင့် ပြန်လည်သတ်မှတ်ရန် ဆက်သွယ်ပါ။',
      ],
    },
  },
  authExpired: {
    code: 'AUTH_EXPIRED',
    category: 'auth',
    primaryAction: 'relogin',
    isSystemError: true,
    en: {
      title: 'Your session has expired',
      reason: 'For security, your sign-in session expired or was signed out from another device.',
      steps: [
        'Tap "Sign In Again" to refresh your session.',
        'Enable "Remember me" on the login screen to stay signed in longer.',
      ],
    },
    mm: {
      title: 'အကောင့်ဝင်ရောက်မှု သက်တမ်းကုန်သွားပါသည်',
      reason: 'လုံခြုံရေးအရ သင့်အကောင့် ဝင်ရောက်မှု သက်တမ်းကုန်သွားခြင်း သို့မဟုတ် အခြားစက်မှ ထွက်လိုက်ခြင်း ဖြစ်နိုင်ပါသည်။',
      steps: [
        '“ပြန်လည်ဝင်ရောက်မည်” ကို နှိပ်ပြီး အကောင့်ထဲ ပြန်ဝင်ပါ။',
        'Login စာမျက်နှာတွင် “Remember me” ကို ဖွင့်ထားပါက ပိုမိုကြာရှည်စွာ ဝင်နေနိုင်ပါသည်။',
      ],
    },
  },
  authInactive: {
    code: 'AUTH_ACCOUNT_INACTIVE',
    category: 'auth',
    primaryAction: 'relogin',
    isSystemError: true,
    en: {
      title: 'Account unavailable',
      reason: 'Your staff profile is either deactivated or not yet set up in the CRM directory.',
      steps: [
        'Verify you are signing in with your official work email.',
        'Contact your administrator or tap Viber Support below to activate your account.',
      ],
    },
    mm: {
      title: 'အကောင့်ကို အသုံးပြု၍ မရပါ',
      reason: 'သင့်ဝန်ထမ်းအကောင့်ကို ပိတ်ထားခြင်း သို့မဟုတ် CRM စနစ်ထဲတွင် မထည့်သွင်းရသေးခြင်း ဖြစ်နိုင်ပါသည်။',
      steps: [
        'သင့်လုပ်ငန်းသုံး အီးမေးလ်မှန်ကန်ကြောင်း စစ်ဆေးပါ။',
        'အကောင့်ပြန်ဖွင့်ရန် Admin သို့မဟုတ် အောက်ပါ Viber Support သို့ ဆက်သွယ်ပါ။',
      ],
    },
  },
  permission: {
    code: 'PERM_DENIED',
    category: 'permission',
    primaryAction: 'home',
    isSystemError: true,
    en: {
      title: 'Access not permitted',
      reason: 'Your current role does not have permission to view or modify this record, or access rules were recently updated.',
      steps: [
        'Refresh the page if your role was recently changed by an admin.',
        'If you need access for your work, message support on Viber.',
      ],
    },
    mm: {
      title: 'ဝင်ရောက်ခွင့် မရှိပါ',
      reason: 'သင့်လက်ရှိရာထူး (Role) တွင် ဤအချက်အလက်ကို ကြည့်ရှုရန် သို့မဟုတ် ပြင်ဆင်ရန် ခွင့်ပြုချက် မရှိပါ။',
      steps: [
        'Admin မှ သင့်ရာထူးကို မကြာသေးမီက ပြောင်းပေးထားပါက စာမျက်နှာကို ပြန်ဖွင့်ကြည့်ပါ။',
        'လုပ်ငန်းအတွက် ခွင့်ပြုချက် လိုအပ်ပါက Viber Support သို့ ဆက်သွယ်ပါ။',
      ],
    },
  },
  duplicate: {
    code: 'DATA_DUPLICATE',
    category: 'validation',
    primaryAction: 'retry',
    isSystemError: false,
    en: {
      title: 'This record already exists',
      reason: 'A matching entry (such as the same phone number, email, or code) is already saved in the database.',
      steps: [
        'Search existing records first to see if it was already created.',
        'Update the existing entry instead of creating a duplicate.',
      ],
    },
    mm: {
      title: 'ဤအချက်အလက် ရှိနှင့်ပြီးသား ဖြစ်နေပါသည်',
      reason: 'တူညီသော ဖုန်းနံပါတ်၊ အီးမေးလ် သို့မဟုတ် ကုဒ်ဖြင့် အချက်အလက်တစ်ခု စနစ်ထဲတွင် ရှိနှင့်ပြီးသား ဖြစ်ပါသည်။',
      steps: [
        'ရှိပြီးသားစာရင်းထဲတွင် ဦးစွာ ရှာဖွေစစ်ဆေးပါ။',
        'အသစ်ထပ်မထည့်ဘဲ ရှိပြီးသားအချက်အလက်ကို ပြင်ဆင်အသုံးပြုပါ။',
      ],
    },
  },
  validation: {
    code: 'DATA_VALIDATION',
    category: 'validation',
    primaryAction: 'retry',
    isSystemError: false,
    en: {
      title: 'Invalid or incomplete data',
      reason: 'One or more fields contain an invalid format or are missing required information.',
      steps: [
        'Review highlighted fields and verify numbers, dates, and required inputs.',
        'Correct the entry and submit again.',
      ],
    },
    mm: {
      title: 'ထည့်သွင်းထားသော အချက်အလက် မပြည့်စုံပါ',
      reason: 'လိုအပ်သောအကွက်တစ်ခုခု လွတ်နေခြင်း သို့မဟုတ် ပုံစံမမှန်ကန်ခြင်း ဖြစ်နေပါသည်။',
      steps: [
        'အနီရောင်ပြထားသော အကွက်များ၊ ကိန်းဂဏန်းနှင့် ရက်စွဲများကို ပြန်လည်စစ်ဆေးပါ။',
        'ပြင်ဆင်ပြီးနောက် ထပ်မံသိမ်းဆည်းပါ။',
      ],
    },
  },
  rateLimit: {
    code: 'RATE_LIMITED',
    category: 'server',
    primaryAction: 'retry',
    isSystemError: true,
    en: {
      title: 'Too many requests',
      reason: 'Too many attempts were made in a short time, so the server temporarily paused requests to protect your account.',
      steps: [
        'Wait 30–60 seconds before trying again.',
        'If this blocks urgent work, contact support on Viber.',
      ],
    },
    mm: {
      title: 'တောင်းဆိုမှု အကြိမ်ရေ များလွန်းနေပါသည်',
      reason: 'အချိန်တိုအတွင်း အကြိမ်ရေများစွာ ကြိုးစားမိသောကြောင့် လုံခြုံရေးအရ ဆာဗာမှ ခေတ္တကန့်သတ်ထားပါသည်။',
      steps: [
        'စက္ကန့် ၃၀ မှ ၆၀ ခန့် စောင့်ပြီးမှ ထပ်မံကြိုးစားပါ။',
        'အရေးကြီးလုပ်ငန်းအတွက် အကူအညီလိုပါက Viber မှ ဆက်သွယ်ပါ။',
      ],
    },
  },
  storage: {
    code: 'STORAGE_ERROR',
    category: 'storage',
    primaryAction: 'retry',
    isSystemError: true,
    en: {
      title: 'File upload failed',
      reason: 'The image or file could not be uploaded because it may be too large, an unsupported format, or interrupted by the network.',
      steps: [
        'Use a JPG, PNG, or WebP image under 5 MB.',
        'Check your internet connection and try uploading again.',
      ],
    },
    mm: {
      title: 'ဖိုင်တင်၍ မရပါ',
      reason: 'ဖိုင်အရွယ်အစား ကြီးလွန်းခြင်း၊ ဖိုင်အမျိုးအစား မကိုက်ညီခြင်း သို့မဟုတ် အင်တာနက်ပြတ်တောက်ခြင်းကြောင့် ဖြစ်နိုင်ပါသည်။',
      steps: [
        '5 MB အောက်ရှိသော JPG, PNG သို့မဟုတ် WebP ပုံဖိုင်ကို အသုံးပြုပါ။',
        'အင်တာနက်လိုင်း စစ်ဆေးပြီး ထပ်မံတင်ကြည့်ပါ။',
      ],
    },
  },
  browserStorage: {
    code: 'BROWSER_STORAGE',
    category: 'runtime',
    primaryAction: 'reload',
    isSystemError: true,
    en: {
      title: 'Browser storage is full or restricted',
      reason: 'Your browser blocked local data storage (common in Private/Incognito mode or when device storage is nearly full).',
      steps: [
        'Exit Private/Incognito browsing mode or free up device storage.',
        'Reload the page and try again.',
      ],
    },
    mm: {
      title: 'Browser သိုလှောင်မှု ပြည့်နေ သို့မဟုတ် ပိတ်ထားပါသည်',
      reason: 'Private/Incognito mode သုံးနေခြင်း သို့မဟုတ် ဖုန်းသိုလှောင်မှု ပြည့်နေခြင်းကြောင့် အချက်အလက် သိမ်း၍မရပါ။',
      steps: [
        'Private/Incognito mode မှ ထွက်ပါ သို့မဟုတ် ဖုန်း storage အနည်းငယ် ရှင်းလင်းပါ။',
        'စာမျက်နှာကို ပြန်ဖွင့်ပြီး ထပ်ကြိုးစားပါ။',
      ],
    },
  },
  server: {
    code: 'SERVER_ERROR',
    category: 'server',
    primaryAction: 'retry',
    isSystemError: true,
    en: {
      title: 'Server encountered an issue',
      reason: 'Our backend service returned an unexpected error while processing your request.',
      steps: [
        'Wait a few seconds and tap Try Again.',
        'If the error repeats, copy the error report and send it to support on Viber.',
      ],
    },
    mm: {
      title: 'ဆာဗာတွင် ယာယီအမှား ဖြစ်ပေါ်နေပါသည်',
      reason: 'သင့်တောင်းဆိုမှုကို လုပ်ဆောင်နေစဉ် ဆာဗာဘက်မှ မမျှော်လင့်ထားသော အမှားတစ်ခု ဖြစ်ပေါ်သွားပါသည်။',
      steps: [
        'စက္ကန့်အနည်းငယ်စောင့်ပြီး “ပြန်ကြိုးစားမည်” ကို နှိပ်ပါ။',
        'ထပ်မံဖြစ်ပွားနေပါက အမှားအချက်အလက်ကို ကူးယူပြီး Viber Support သို့ ပေးပို့ပါ။',
      ],
    },
  },
  runtime: {
    code: 'RUNTIME_CRASH',
    category: 'runtime',
    primaryAction: 'reload',
    isSystemError: true,
    en: {
      title: 'This screen ran into an unexpected error',
      reason: 'An unexpected application error occurred while displaying this page. Your saved CRM data is completely safe.',
      steps: [
        'Tap "Refresh Page" or return to the Dashboard to continue working.',
        'If this keeps happening on the same screen, send the error info to support on Viber.',
      ],
    },
    mm: {
      title: 'ဤစာမျက်နှာတွင် မမျှော်လင့်ထားသော အမှား ဖြစ်သွားပါသည်',
      reason: 'စာမျက်နှာကို ပြသနေစဉ် App အတွင်း အမှားတစ်ခု ဖြစ်ပေါ်သွားပါသည်။ သင့် CRM အချက်အလက်များ လုံးဝ လုံခြုံစွာ ရှိနေပါသည်။',
      steps: [
        '“စာမျက်နှာ ပြန်ဖွင့်မည်” ကို နှိပ်ပါ သို့မဟုတ် Dashboard သို့ ပြန်သွားပါ။',
        'ဤစာမျက်နှာတွင် ထပ်ခါတလဲလဲ ဖြစ်နေပါက အမှားအချက်အလက်ကို Viber Support သို့ ပေးပို့ပါ။',
      ],
    },
  },
  unknown: {
    code: 'UNKNOWN_ERROR',
    category: 'unknown',
    primaryAction: 'retry',
    isSystemError: true,
    en: {
      title: 'Something went wrong',
      reason: 'An unexpected error prevented this action from completing.',
      steps: [
        'Tap Try Again or refresh the page.',
        'If the issue continues, contact support directly on Viber and share the error details.',
      ],
    },
    mm: {
      title: 'အမှားတစ်ခု ဖြစ်ပေါ်သွားပါသည်',
      reason: 'မမျှော်လင့်ထားသော အကြောင်းရင်းတစ်ခုကြောင့် ဤလုပ်ဆောင်ချက် မအောင်မြင်ပါ။',
      steps: [
        '“ပြန်ကြိုးစားမည်” ကို နှိပ်ပါ သို့မဟုတ် စာမျက်နှာကို ပြန်ဖွင့်ပါ။',
        'ဆက်လက်ဖြစ်ပွားနေပါက Viber Support သို့ တိုက်ရိုက်ဆက်သွယ်ပါ။',
      ],
    },
  },
} satisfies Record<string, BilingualTemplate>;

function selectTemplate(error: unknown, raw: ReturnType<typeof extractRawError>): BilingualTemplate {
  const hay = `${raw.name} ${raw.code} ${raw.message}`.toLowerCase();

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return TEMPLATES.offline;
  }

  // Lazy-loaded JS/CSS chunk missing after a fresh deploy
  if (
    hay.includes('chunkloaderror') ||
    hay.includes('dynamically imported module') ||
    hay.includes('importing a module script failed') ||
    hay.includes('failed to load module script') ||
    hay.includes('loading chunk')
  ) {
    return TEMPLATES.chunk;
  }

  // Timeouts / aborted fetches
  if (
    raw.name === 'TimeoutError' ||
    raw.name === 'AbortError' ||
    hay.includes('timed out') ||
    hay.includes('timeout') ||
    hay.includes('signal is aborted')
  ) {
    return TEMPLATES.timeout;
  }

  // Connectivity / DNS / TLS / proxy unreachable
  if (
    hay.includes('failed to fetch') ||
    hay.includes('load failed') ||
    hay.includes('networkerror') ||
    hay.includes('network request failed') ||
    hay.includes("can't reach the server") ||
    hay.includes('err_connection') ||
    hay.includes('err_internet') ||
    hay.includes('err_name_not_resolved')
  ) {
    return TEMPLATES.network;
  }

  // Auth credentials
  if (
    hay.includes('invalid login credentials') ||
    hay.includes('incorrect email or password') ||
    hay.includes('invalid_credentials')
  ) {
    return TEMPLATES.authInvalid;
  }

  // Account deactivated / missing profile
  if (
    hay.includes('deactivated') ||
    hay.includes('could not load your staff profile') ||
    raw.code === 'PGRST116'
  ) {
    return TEMPLATES.authInactive;
  }

  // Expired session / JWT
  if (
    raw.status === 401 ||
    hay.includes('jwt expired') ||
    hay.includes('session expired') ||
    hay.includes('refresh_token') ||
    hay.includes('invalid_grant') ||
    hay.includes('not authenticated') ||
    hay.includes('unauthorized')
  ) {
    return TEMPLATES.authExpired;
  }

  // Permissions / RLS
  if (
    raw.status === 403 ||
    raw.code === '42501' ||
    hay.includes('permission denied') ||
    hay.includes('row-level security') ||
    hay.includes('forbidden') ||
    hay.includes('not authorized') ||
    hay.includes('couldn\'t load your access')
  ) {
    return TEMPLATES.permission;
  }

  // Rate limit
  if (raw.status === 429 || hay.includes('rate limit') || hay.includes('too many requests')) {
    return TEMPLATES.rateLimit;
  }

  // Duplicate key / conflict
  if (
    raw.status === 409 ||
    raw.code === '23505' ||
    hay.includes('duplicate key') ||
    hay.includes('unique constraint') ||
    hay.includes('already exists')
  ) {
    return TEMPLATES.duplicate;
  }

  // File / storage errors
  if (
    raw.status === 413 ||
    hay.includes('payload too large') ||
    hay.includes('mime type') ||
    hay.includes('storage') ||
    hay.includes('bucket') ||
    hay.includes('upload failed')
  ) {
    return TEMPLATES.storage;
  }

  // Browser localStorage / quota errors
  if (raw.name === 'QuotaExceededError' || raw.name === 'SecurityError' || hay.includes('quotaexceeded')) {
    return TEMPLATES.browserStorage;
  }

  // Database constraint / validation errors
  if (
    raw.code === '23502' ||
    raw.code === '23503' ||
    raw.code === '22P02' ||
    hay.includes('check constraint') ||
    hay.includes('invalid input syntax') ||
    hay.includes('violates not-null') ||
    hay.includes('violates foreign key')
  ) {
    return TEMPLATES.validation;
  }

  // Server / Gateway / Edge function 5xx
  if (
    (raw.status !== undefined && raw.status >= 500) ||
    hay.includes('edge function') ||
    hay.includes('internal server error') ||
    hay.includes('bad gateway') ||
    hay.includes('service unavailable') ||
    hay.includes('gateway timeout') ||
    raw.code.startsWith('PGRST')
  ) {
    return TEMPLATES.server;
  }

  // JS runtime crash
  if (
    error instanceof TypeError ||
    error instanceof ReferenceError ||
    error instanceof RangeError ||
    error instanceof SyntaxError ||
    hay.includes('cannot read properties') ||
    hay.includes('is not a function') ||
    hay.includes('is not defined')
  ) {
    return TEMPLATES.runtime;
  }

  return TEMPLATES.unknown;
}

/** Classifies any thrown error, Supabase error, or error message into a
 * structured, bilingual diagnosis with clear cause + fix steps. */
export function diagnoseError(
  error: unknown,
  lang: Lang = getStoredLang(),
  context?: { route?: string; eventId?: string },
): ErrorDiagnosis {
  const raw = extractRawError(error);
  const template = selectTemplate(error, raw);
  const copy = template[lang];

  const route =
    context?.route ||
    (typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : '/');

  const detailParts = [
    raw.name && raw.name !== 'Error' ? raw.name : '',
    raw.status ? `HTTP ${raw.status}` : '',
    raw.code ? `[${raw.code}]` : '',
    raw.message || 'No additional error message provided.',
  ].filter(Boolean);

  // For unknown/server errors with a specific non-empty message, include it in
  // the reason if it's concise and human-readable so users always know WHY.
  const isConciseReadableMsg =
    raw.message.length > 0 &&
    raw.message.length <= 160 &&
    !raw.message.includes('TypeError') &&
    !raw.message.includes('ReferenceError') &&
    !raw.message.includes('undefined');

  const reason =
    template.code === 'UNKNOWN_ERROR' && isConciseReadableMsg
      ? `${copy.reason} (${raw.message})`
      : copy.reason;

  return {
    code: template.code,
    category: template.category,
    title: copy.title,
    reason,
    steps: copy.steps,
    primaryAction: template.primaryAction,
    isSystemError: template.isSystemError,
    technicalDetail: detailParts.join(' '),
    route,
    timestamp: new Date().toISOString(),
    buildId: APP_BUILD.buildId,
    version: APP_BUILD.version,
    eventId: context?.eventId,
  };
}

/** Formats a clean, compact diagnostic block ready to paste into Viber support chat. */
export function formatSupportReport(diagnosis: ErrorDiagnosis): string {
  const lines = [
    'PSM Sale CRM — Error Report',
    `Code: ${diagnosis.code}`,
    `Issue: ${diagnosis.title}`,
    `Page: ${diagnosis.route}`,
    `Version: v${diagnosis.version} (${diagnosis.buildId})`,
    `Time: ${new Date(diagnosis.timestamp).toLocaleString()}`,
    `Details: ${diagnosis.technicalDetail}`,
  ];
  if (diagnosis.eventId) lines.push(`Event ID: ${diagnosis.eventId}`);
  return lines.join('\n');
}
