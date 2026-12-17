import { Link } from "react-router-dom";
import { Home } from "lucide-react";
import PageMeta from "@/components/common/PageMeta";
import { ViberIcon } from "@/components/ViberIcon";
import { useTranslation } from "@/contexts/TranslationContext";
import { SUPPORT_PHONE_DISPLAY, SUPPORT_VIBER_URL } from "@/lib/errorDiagnostics";

export default function NotFound() {
  const { t, lang } = useTranslation();
  const isMm = lang === "mm";

  return (
    <>
      <PageMeta title="Page Not Found" description="" />
      <div className="relative flex flex-col items-center justify-center min-h-screen p-6 overflow-hidden bg-[#F8FAFC] dark:bg-[#0B1220]">
        <div className="mx-auto w-full max-w-md rounded-3xl border border-border/60 bg-white/95 dark:bg-[#111927]/95 shadow-elevated p-6 sm:p-8 text-center space-y-5">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/25 bg-amber-500/10 px-3 py-1 font-mono text-xs font-semibold text-amber-700 dark:text-amber-300">
            HTTP_404
          </span>

          <h1 className="text-2xl font-bold text-foreground">
            {t("notFound.title")}
          </h1>

          <div className="rounded-2xl border border-border/60 bg-muted/35 p-4 text-left space-y-1">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              {isMm ? "ဘာကြောင့် ဖြစ်ရသလဲ" : "Why this happened"}
            </p>
            <p className="text-sm text-foreground leading-relaxed">
              {isMm
                ? "သင်ဖွင့်လိုက်သော လင့်ခ်သည် မှားယွင်းနေခြင်း သို့မဟုတ် ဤစာမျက်နှာကို ပြောင်းရွှေ့ဖယ်ရှားလိုက်ခြင်း ဖြစ်နိုင်ပါသည်။"
                : "The link you followed may be mistyped, outdated, or the page may have moved."}
            </p>
          </div>

          <div className="flex flex-col gap-2.5 pt-1">
            <Link
              to="/dashboard"
              className="inline-flex items-center justify-center gap-2 rounded-xl gradient-primary hover:gradient-primary-hover text-white px-5 h-12 text-sm font-semibold shadow-card transition-all"
            >
              <Home className="h-4 w-4" />
              {t("notFound.backToHome")}
            </Link>

            <a
              href={SUPPORT_VIBER_URL}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#7360F2] hover:bg-[#5F4CD6] text-white px-5 h-11 min-h-[44px] text-sm font-semibold shadow-sm transition-colors"
            >
              <ViberIcon className="h-4 w-4" />
              <span>
                {isMm
                  ? `Viber ဖြင့် ဆက်သွယ်မည် · ${SUPPORT_PHONE_DISPLAY}`
                  : `Contact Support on Viber · ${SUPPORT_PHONE_DISPLAY}`}
              </span>
            </a>
          </div>
        </div>
      </div>
    </>
  );
}
