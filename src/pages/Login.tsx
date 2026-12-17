import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { useTranslation } from '@/contexts/TranslationContext';
import { setRememberMe } from '@/db/supabase';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import SystemBanner from '@/components/SystemBanner';
import ErrorCallout from '@/components/ErrorCallout';
import { ViberIcon } from '@/components/ViberIcon';
import { SUPPORT_PHONE_DISPLAY, SUPPORT_VIBER_URL } from '@/lib/errorDiagnostics';
import { Eye, EyeOff } from 'lucide-react';
import { toast } from 'sonner';

export default function Login() {
  const navigate = useNavigate();
  const { login } = useAuth();
  const { t, lang } = useTranslation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      setRememberMe(remember);
      const staffUser = await login(email.toLowerCase().trim(), password);
      toast.success(`${t('login.welcomeToast')}, ${staffUser.name}`);
      // Replace, not push — otherwise /login stays in history and the
      // system back button lands back on it, where the route guard just
      // bounces you straight back to /dashboard (looks completely stuck).
      navigate('/dashboard', { replace: true });
    } catch (err: unknown) {
      setError(err || new Error(t('login.genericError')));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F8FAFC]">
      <SystemBanner />
      <div className="flex-1 flex items-center justify-center px-4">
      <div className="w-full max-w-md animate-fade-in-up space-y-3">
        <div className="bg-white rounded-2xl shadow-elevated border border-border/40 p-6 sm:p-8">
          <div className="flex flex-col items-center mb-8">
            <img src="/logo.png" alt="PSM Properties" className="h-20 w-auto mb-4" draggable={false} />
            <h1 className="text-xl font-semibold text-foreground">{t('login.welcomeBack')}</h1>
            <p className="text-sm text-muted-foreground mt-1">{t('login.subtitle')}</p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-5">
            <div className="space-y-2">
              <Label htmlFor="email" className="text-sm font-medium">{t('common.email')}</Label>
              <Input
                id="email"
                type="email"
                placeholder="you@company.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                className="h-12"
                autoComplete="username"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="password" className="text-sm font-medium">{t('common.password')}</Label>
              <div className="relative">
                <Input
                  id="password"
                  type={showPassword ? 'text' : 'password'}
                  placeholder={t('login.passwordPlaceholder')}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  className="h-12 pr-12"
                  autoComplete="current-password"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 w-9 h-9 flex items-center justify-center rounded-full text-muted-foreground"
                  aria-label={showPassword ? t('login.hidePassword') : t('login.showPassword')}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <label className="flex items-center gap-2 cursor-pointer select-none w-fit">
              <Checkbox checked={remember} onCheckedChange={(v) => setRemember(v === true)} />
              <span className="text-sm text-muted-foreground">{t('login.rememberMe')}</span>
            </label>

            {error != null && (
              <ErrorCallout error={error} lang={lang} />
            )}

            <Button
              type="submit"
              disabled={loading}
              className="w-full h-12 gradient-primary hover:gradient-primary-hover text-white font-medium transition-all duration-300 hover:shadow-card-hover active:scale-[0.98]"
            >
              {loading ? t('login.signingIn') : t('login.signIn')}
            </Button>
          </form>

          <div className="mt-6 pt-4 border-t border-border/50 flex flex-col items-center gap-2 text-center">
            <p className="text-xs text-muted-foreground">
              {t('login.footerNote')}
            </p>
            <a
              href={SUPPORT_VIBER_URL}
              className="inline-flex items-center gap-1.5 min-h-0 py-1 px-2.5 rounded-full text-xs font-medium text-[#7360F2] hover:bg-[#7360F2]/10 transition-colors"
            >
              <ViberIcon className="w-3.5 h-3.5" />
              <span>
                {lang === 'mm'
                  ? `အကူအညီလိုပါက Viber · ${SUPPORT_PHONE_DISPLAY}`
                  : `Need help? Support on Viber · ${SUPPORT_PHONE_DISPLAY}`}
              </span>
            </a>
          </div>
        </div>
      </div>
      </div>
    </div>
  );
}
