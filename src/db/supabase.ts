import {createClient} from "@supabase/supabase-js";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

const REMEMBER_ME_FLAG = 'psm_remember_me';

const rememberAwareStorage = {
  getItem: (key: string) => {
    const remembered = localStorage.getItem(REMEMBER_ME_FLAG) === 'true';
    const primary = remembered ? localStorage : sessionStorage;
    const secondary = remembered ? sessionStorage : localStorage;
    const value = primary.getItem(key);
    if (value !== null) return value;
    const fallback = secondary.getItem(key);
    if (fallback !== null) {
      primary.setItem(key, fallback);
      secondary.removeItem(key);
    }
    return fallback;
  },
  setItem: (key: string, value: string) => {
    const remembered = localStorage.getItem(REMEMBER_ME_FLAG) === 'true';
    (remembered ? localStorage : sessionStorage).setItem(key, value);
  },
  removeItem: (key: string) => {
    localStorage.removeItem(key);
    sessionStorage.removeItem(key);
  },
};

// Mobile networks routinely stall a request mid-flight (switching towers,
// weak signal, a backgrounded tab throttled by the OS) without the browser
// ever surfacing an error — fetch() just hangs. Left unbounded, that hangs
// every screen gated on this client (splash screen, route guard, etc.)
// forever. Aborting after a timeout turns "hung forever" into "failed
// fast," which every caller already has to handle anyway.
const FETCH_TIMEOUT_MS = 12_000;
const FALLBACK_TIMEOUT_MS = 8_000;

// In production, ALL Supabase HTTP traffic (Auth, PostgREST, Storage, Edge
// Functions) routes through our own same-origin reverse proxy at
// `/supabase-proxy/*` (configured in netlify.toml + public/_redirects).
//
// Why same-origin proxy is PRIMARY (not a fallback after probing *.supabase.co):
// 1. Networks/ISPs that block *.supabase.co via DNS poisoning, SNI DPI drop,
//    or HTTP block pages will either hang a direct request for the full timeout
//    or fool a `mode: 'no-cors'` probe with an opaque block-page response.
// 2. Same-origin requests reuse the already-open HTTP/2 / HTTP/3 connection to
//    Netlify Edge and require ZERO CORS preflight (`OPTIONS`) round-trips.
// 3. The user's device never needs to resolve or connect to *.supabase.co for
//    any REST, Auth, Storage, or Edge Function call — zero VPN required.
//
// We still pass the canonical `supabaseUrl` to `createClient()` so:
//  - Auth storage keys (`sb-<ref>-auth-token`) stay 100% compatible with
//    existing signed-in sessions (nobody gets unexpectedly logged out).
//  - `storage.getPublicUrl()` continues returning canonical URLs to store in DB.
//
// Local dev (`vite dev`) also mounts `/supabase-proxy` in vite.config.ts, and
// can opt into proxy-first mode with `VITE_SUPABASE_USE_PROXY=true`.
const PROXY_BASE = `${window.location.origin}/supabase-proxy`;
const USE_PROXY_PRIMARY =
  import.meta.env.PROD || import.meta.env.VITE_SUPABASE_USE_PROXY === 'true';

// Optional dedicated Realtime endpoint (e.g. a custom domain / Lightsail or
// Cloudflare WebSocket reverse proxy) for networks where wss://*.supabase.co
// is blocked. When unset, Realtime uses Supabase's default WebSocket URL with
// capped exponential backoff so blocked networks don't hammer reconnect loops.
const CUSTOM_REALTIME_URL = import.meta.env.VITE_SUPABASE_REALTIME_URL as string | undefined;

// Clean up legacy route-probing keys from earlier versions so stale 'direct'
// entries in localStorage can never override proxy-first routing.
try {
  localStorage.removeItem('psm_supabase_route');
  sessionStorage.removeItem('psm_use_supabase_proxy');
} catch {
  /* ignore storage errors in restricted contexts */
}

function toProxyUrl(url: string): string {
  return PROXY_BASE + url.slice(supabaseUrl.length);
}

/** Resolves a Supabase API path (e.g. '/functions/v1/trigger-db-backup') to the
 * active HTTP origin (same-origin proxy in production, canonical URL in dev). */
export function getSupabaseHttpUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return USE_PROXY_PRIMARY ? `${PROXY_BASE}${normalizedPath}` : `${supabaseUrl}${normalizedPath}`;
}

/** Rewrites a canonical Supabase Storage URL to the same-origin proxy path so
 * plain <img> tags (avatars, lead/check-in photos) load without touching
 * *.supabase.co on networks where that hostname is blocked. */
export function toProxyImageUrl(url: string): string {
  return USE_PROXY_PRIMARY && url.startsWith(supabaseUrl) ? toProxyUrl(url) : url;
}

export function shouldUseImageProxy(): boolean {
  return USE_PROXY_PRIMARY;
}

/** Kept as a no-op export for backwards compatibility with callers. */
export function markImageProxyNeeded(): void {
  // Proxy is already the primary transport in production.
}

/** The signed-in user's id from the stored session, read synchronously —
 * no network, no token refresh. Lets the app open on cached data while
 * Supabase refreshes an expired token in the background. */
export function peekSessionUserId(): string | null {
  try {
    const ref = new URL(supabaseUrl).hostname.split('.')[0];
    const raw = rememberAwareStorage.getItem(`sb-${ref}-auth-token`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { user?: { id?: string }; refresh_token?: string };
    return parsed.refresh_token && parsed.user?.id ? parsed.user.id : null;
  } catch {
    return null;
  }
}

/** Combines an optional caller AbortSignal with a hard timeout AbortSignal so
 * caller cancellation AND timeout enforcement both work simultaneously
 * (even on older iOS Safari builds without AbortSignal.any). */
function createTimeoutSignal(timeoutMs: number, externalSignal?: AbortSignal | null) {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new DOMException(`Request timed out after ${timeoutMs}ms`, 'TimeoutError'));
  }, timeoutMs);

  const onExternalAbort = () => controller.abort(externalSignal?.reason);
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

/** True when a response clearly came from the reverse proxy failing to reach
 * upstream (e.g. Netlify 502/503/504 or 404 without Supabase gateway headers),
 * NOT an application-level response from Supabase itself. */
function isProxyGatewayFailure(response: Response): boolean {
  const isSupabaseResponse =
    response.headers.has('sb-gateway-version') ||
    response.headers.has('sb-project-ref') ||
    response.headers.has('sb-request-id');
  if (isSupabaseResponse) return false;
  return response.status === 404 || response.status === 502 || response.status === 503 || response.status === 504;
}

function buildRequestTarget(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  targetUrl: string,
  signal: AbortSignal,
): [RequestInfo | URL, RequestInit] {
  if (input instanceof Request) {
    // Re-wrap Request to preserve method/headers/credentials while rewriting URL.
    const cloned = new Request(targetUrl, input);
    return [cloned, { ...init, signal }];
  }
  return [targetUrl, { ...init, signal }];
}

async function fetchOnce(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  targetUrl: string,
  timeoutMs: number,
): Promise<Response> {
  const { signal, cleanup } = createTimeoutSignal(timeoutMs, init?.signal);
  try {
    const [req, reqInit] = buildRequestTarget(input, init, targetUrl, signal);
    return await fetch(req, reqInit);
  } finally {
    cleanup();
  }
}

async function fetchWithTimeout(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const originalUrl =
    typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

  if (!USE_PROXY_PRIMARY || !originalUrl.startsWith(supabaseUrl)) {
    return fetchOnce(input, init, originalUrl, FETCH_TIMEOUT_MS);
  }

  const proxyUrl = toProxyUrl(originalUrl);
  const canSafelyFallback =
    !(input instanceof Request && input.bodyUsed) && !(init?.body instanceof ReadableStream);
  // Clone Request upfront before the first fetch can consume its body stream.
  const fallbackInput: RequestInfo | URL =
    canSafelyFallback && input instanceof Request ? input.clone() : input;

  try {
    const response = await fetchOnce(input, init, proxyUrl, FETCH_TIMEOUT_MS);
    // Only fail over to direct if the proxy itself returned a non-Supabase
    // gateway error (e.g. misconfigured redirect or edge outage).
    if (isProxyGatewayFailure(response) && canSafelyFallback) {
      try {
        return await fetchOnce(fallbackInput, init, originalUrl, FALLBACK_TIMEOUT_MS);
      } catch {
        return response;
      }
    }
    return response;
  } catch (err) {
    // Caller intentionally aborted — never retry.
    if (init?.signal?.aborted) throw err;
    if (!canSafelyFallback) throw err;
    // Proxy transport failed (e.g. transient edge failure): try direct once
    // with a tight timeout so users on non-blocking networks stay resilient.
    try {
      return await fetchOnce(fallbackInput, init, originalUrl, FALLBACK_TIMEOUT_MS);
    } catch {
      // Re-throw the original proxy error (more relevant when direct is blocked).
      throw err;
    }
  }
}

export const supabase = createClient(supabaseUrl, supabaseKey, {
  auth: {
    storage: rememberAwareStorage,
    persistSession: true,
    autoRefreshToken: true,
  },
  realtime: {
    ...(CUSTOM_REALTIME_URL ? { endpoint: CUSTOM_REALTIME_URL } : {}),
    // Capped exponential backoff prevents battery/console storms on networks
    // where wss://*.supabase.co is blocked while HTTP goes through our proxy.
    reconnectAfterMs: (tries: number) => Math.min(60_000, 1_500 * Math.pow(2, Math.min(tries, 6))),
  },
  global: {
    fetch: fetchWithTimeout,
  },
});

/** Call before login() with the state of the "Remember me" checkbox — it
 * decides where the resulting session gets written (see storage above). */
export function setRememberMe(remember: boolean) {
  localStorage.setItem(REMEMBER_ME_FLAG, remember ? 'true' : 'false');
}
