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
const FETCH_TIMEOUT_MS = 15_000;

// Some networks block the *.supabase.co hostname itself (DNS/SNI-level
// filtering), not just connections generally — every request to it fails
// or hangs, on every device, on every network, and no retry to that same
// hostname ever helps. netlify.toml proxies /supabase-proxy/* to this same
// project server-side, so requests through our own origin reach Supabase
// even when the direct hostname is blocked client-side. This only ever
// carries REST/Auth HTTP traffic — Realtime's WebSocket connection isn't
// routed through fetch() at all, so it still dials the direct host and,
// for users on a blocking network, simply won't connect (live updates
// silently stop arriving; a normal page load/refetch is unaffected).
//
// That redirect is defined in netlify.toml, which only Netlify's own edge
// evaluates — `vite dev` has no idea it exists, so /supabase-proxy/* is a
// genuine 404 in local dev. Gated on PROD so a dev-mode network blip can
// never "commit" the session to a proxy path that doesn't exist there
// (which previously broke every request after the first failure — even
// login — with a raw "Unexpected end of JSON input" from parsing that
// 404's empty body as if it were a real API response).
const PROXY_BASE = `${window.location.origin}/supabase-proxy`;
const PROXY_FALLBACK_ENABLED = import.meta.env.PROD;

// Which way this device reaches Supabase: 'direct' (*.supabase.co) or
// 'proxy' (our own origin, see netlify.toml). Kept in localStorage so it
// survives closing the app: it used to live in sessionStorage, so every
// launch on a blocking network (no VPN) waited out FETCH_TIMEOUT_MS on a
// doomed direct request before falling back — a ~15 s blank start.
type Route = 'direct' | 'proxy';
const ROUTE_KEY = 'psm_supabase_route';
const LEGACY_ROUTE_KEY = 'psm_use_supabase_proxy';

function readStoredRoute(): Route | null {
  try {
    const v = localStorage.getItem(ROUTE_KEY);
    return v === 'direct' || v === 'proxy' ? v : null;
  } catch {
    return null;
  }
}

let route: Route | null = PROXY_FALLBACK_ENABLED ? readStoredRoute() : 'direct';

function setRoute(next: Route) {
  route = next;
  try { localStorage.setItem(ROUTE_KEY, next); } catch { /* private mode: in-memory only */ }
}

try { sessionStorage.removeItem(LEGACY_ROUTE_KEY); } catch { /* ignore */ }

function toProxyUrl(url: string): string {
  return PROXY_BASE + url.slice(supabaseUrl.length);
}

// Re-checked on every launch, because the right answer changes when someone
// turns a VPN on or off. Both routes are tried with a tiny request (direct
// gets a short head start, as it's the faster one when it works); whichever
// answers first wins. Any HTTP response counts — even an error status means
// the route is reachable. Only this probe is ever raced: real requests are
// sent once, so nothing is ever written twice.
const PROBE_HEAD_START_MS = 400;
const PROBE_TIMEOUT_MS = 6_000;

function probeRoutes(): Promise<Route> {
  return new Promise((resolve) => {
    const controller = new AbortController();
    let settled = false;
    let failures = 0;
    let proxyStarted = false;
    const finish = (r: Route) => {
      if (settled) return;
      settled = true;
      controller.abort();
      clearTimeout(headStart);
      clearTimeout(giveUp);
      resolve(r);
    };
    const failed = () => { if (++failures === 2) finish(route ?? 'direct'); };
    const tryProxy = () => {
      if (proxyStarted || settled) return;
      proxyStarted = true;
      fetch(`${PROXY_BASE}/auth/v1/health`, { cache: 'no-store', signal: controller.signal }).then(() => finish('proxy'), failed);
    };
    // no-cors: a plain GET with no custom headers, so no CORS preflight round trip.
    fetch(`${supabaseUrl}/auth/v1/health`, { mode: 'no-cors', cache: 'no-store', signal: controller.signal })
      .then(() => finish('direct'), () => { failed(); tryProxy(); });
    const headStart = setTimeout(tryProxy, PROBE_HEAD_START_MS);
    const giveUp = setTimeout(() => finish(route ?? 'direct'), PROBE_TIMEOUT_MS);
  });
}

/** Resolves once this launch's route check is done. A device that has been
 * here before doesn't wait for it: it starts on the remembered route. */
const routeReady: Promise<Route> = PROXY_FALLBACK_ENABLED
  ? probeRoutes().then((r) => { setRoute(r); return r; })
  : Promise.resolve('direct');

/** Same *.supabase.co blocking problem as above, but for plain <img> tags
 * (avatars, lead/check-in photos) — those are fetched by the browser's own
 * network stack, never through fetchWithTimeout below, so they need their
 * own proxy rewrite. Used by src/components/StorageImage.tsx. */
export function toProxyImageUrl(url: string): string {
  return PROXY_FALLBACK_ENABLED && url.startsWith(supabaseUrl) ? toProxyUrl(url) : url;
}

export function shouldUseImageProxy(): boolean {
  return PROXY_FALLBACK_ENABLED && route === 'proxy';
}

export function markImageProxyNeeded(): void {
  if (PROXY_FALLBACK_ENABLED) setRoute('proxy');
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

async function rawFetch(input: RequestInfo | URL, init: RequestInit | undefined): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(input, { ...init, signal: init?.signal ?? controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchWithTimeout(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (!PROXY_FALLBACK_ENABLED) return rawFetch(input, init);

  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  if (!url.startsWith(supabaseUrl)) return rawFetch(input, init);

  const first = route ?? await routeReady;
  try {
    return await rawFetch(first === 'proxy' ? toProxyUrl(url) : input, init);
  } catch (err) {
    // The caller cancelled: not a network problem, don't switch routes.
    if (init?.signal?.aborted) throw err;
    // The network changed under us (VPN switched on/off): try the other way once.
    const other: Route = first === 'proxy' ? 'direct' : 'proxy';
    const response = await rawFetch(other === 'proxy' ? toProxyUrl(url) : url, init);
    setRoute(other);
    return response;
  }
}

export const supabase = createClient(supabaseUrl, supabaseKey, {
  auth: {
    storage: rememberAwareStorage,
    persistSession: true,
    autoRefreshToken: true,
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
