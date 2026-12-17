import * as Sentry from "@sentry/react";
import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import ErrorFallbackView from "./components/ErrorFallbackView";
import { AppWrapper } from "./components/common/PageMeta.tsx";
import { installGlobalToastErrorEnhancer } from "./lib/errorToast";
import { initPwaInstall } from "./lib/pwaInstall";
import { registerServiceWorker } from "./lib/serviceWorker";
import "./index.css";

// Read variable safely without TS inline keyword type assertion
const sentryDsn = import.meta.env['VITE_SENTRY_DSN'];

Sentry.init({
  dsn: typeof sentryDsn === 'string' ? sentryDsn : undefined,
  environment: import.meta.env.MODE,
});

installGlobalToastErrorEnhancer();
registerServiceWorker();
initPwaInstall();

createRoot(document.getElementById("root")!).render(
  <Sentry.ErrorBoundary
    fallback={({ error, resetError, eventId }) => (
      <ErrorFallbackView
        error={error}
        onRetry={resetError}
        eventId={eventId}
        variant="fullscreen"
      />
    )}
  >
    <AppWrapper>
      <App />
    </AppWrapper>
  </Sentry.ErrorBoundary>
);