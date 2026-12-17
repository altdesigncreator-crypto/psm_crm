import { useEffect } from 'react';
import { useNavigate, useLocation, matchPath } from 'react-router-dom';
import ErrorFallbackView from '@/components/ErrorFallbackView';
import { useAuth } from '@/contexts/AuthContext';
import { useTranslation } from '@/contexts/TranslationContext';
import { canAccessRoute } from '@/lib/permissions';
import { routes } from '@/routes';

interface RouteGuardProps {
  children: React.ReactNode;
}

const SYSTEM_PUBLIC_ROUTES = ['/login', '/403', '/404'];
const routePublicPaths = routes.filter((r) => r.public).map((r) => r.path);
const PUBLIC_ROUTES = [...SYSTEM_PUBLIC_ROUTES, ...routePublicPaths];

function matchPublicRoute(path: string, patterns: string[]) {
  return patterns.some((pattern) => matchPath(pattern, path) !== null || path === pattern);
}

/** The real UX-level route access check — RLS in Postgres is the actual
 * security boundary, but this stops staff from ever *seeing* pages their
 * role has no business in (previously there was no route-level check at all). */
function findBlockedRoute(pathname: string, role: ReturnType<typeof useAuth>['role']) {
  const matched = routes.find((r) => !r.public && matchPath(r.path, pathname));
  if (!matched?.routeKey) return false;
  return !canAccessRoute(role, matched.routeKey);
}

export function RouteGuard({ children }: RouteGuardProps) {
  const { user, role, loading, rbac, retryRbac } = useAuth();
  const { t, lang } = useTranslation();
  // Without the role catalog every permission check fails closed. That means
  // "not known yet", not "denied" — so never redirect (or render pages that
  // would wrongly show "access denied") until it's here.
  const awaitingAccess = !!user && !rbac.loaded;
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    if (loading) return;

    const isPublic = matchPublicRoute(location.pathname, PUBLIC_ROUTES);

    if (!user && !isPublic) {
      navigate('/login', { state: { from: location.pathname }, replace: true });
      return;
    }

    if (user && !isPublic && !awaitingAccess && findBlockedRoute(location.pathname, role)) {
      navigate('/dashboard', { replace: true });
    }
  }, [user, role, loading, awaitingAccess, location.pathname, navigate]);

  if (awaitingAccess && rbac.failed && !matchPublicRoute(location.pathname, PUBLIC_ROUTES)) {
    const isMm = lang === 'mm';
    return (
      <ErrorFallbackView
        error={new Error("Couldn't load your access")}
        onRetry={retryRbac}
        variant="fullscreen"
        overrideDiagnosis={{
          code: 'RBAC_LOAD_FAILED',
          category: 'network',
          primaryAction: 'retry',
          title: t('access.loadErrorTitle'),
          reason: isMm
            ? 'သင့်ရာထူးနှင့် ဝင်ရောက်ခွင့်စာရင်းကို ဆာဗာမှ ဖတ်ယူ၍ မရသေးပါ။ အင်တာနက်လိုင်း မတည်ငြိမ်ခြင်း သို့မဟုတ် ဆာဗာယာယီနှေးကွေးခြင်းကြောင့် ဖြစ်နိုင်ပါသည်။'
            : 'We could not load your role and permission catalog from the server yet. This usually happens when the network drops or the server is temporarily slow.',
          steps: isMm
            ? [
                'အင်တာနက်ချိတ်ဆက်မှု ကောင်းမွန်ကြောင်း စစ်ဆေးပြီး “ပြန်ကြိုးစားမည်” ကို နှိပ်ပါ။',
                'စနစ်ကလည်း အလိုအလျောက် ဆက်လက်ကြိုးစားနေပါသည်။ ဆက်ဖြစ်နေပါက Viber Support သို့ ဆက်သွယ်ပါ။',
              ]
            : [
                'Check your Wi-Fi or mobile data connection and tap "Try Again".',
                'The app is also retrying automatically in the background. If it stays stuck, contact support on Viber.',
              ],
        }}
      />
    );
  }

  if (loading || (awaitingAccess && !matchPublicRoute(location.pathname, PUBLIC_ROUTES))) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary" />
      </div>
    );
  }

  return <>{children}</>;
}
