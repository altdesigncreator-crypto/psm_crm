import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import svgr from "vite-plugin-svgr";
import path from "path";
import { existsSync, readFileSync, writeFileSync } from "fs";
import { fileURLToPath } from "url";

// One id per production build, shared by the service-worker stamp below and
// the app bundle (__APP_BUILD_ID__), so Settings → About can show exactly
// which build a phone is running and support can match it to a deploy.
const BUILD_TIME = new Date();
const BUILD_ID = BUILD_TIME.getTime().toString(36);
const APP_VERSION: string = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version;

// public/sw.js's CACHE_VERSION used to be a hand-edited literal ('v106') —
// easy to forget bumping on a deploy that only touches app code, and the
// consequence wasn't a build warning, it was silent: the browser compares
// the service worker script byte-for-byte, so an unbumped sw.js looks
// identical to the one already installed, `updatefound` never fires, and
// UpdatePrompt (src/components/UpdatePrompt.tsx) never has anything to show
// — users keep running the old bundle indefinitely with no prompt to
// refresh. Stamping a fresh value into dist/sw.js on every production build
// guarantees the script's bytes differ from whatever's currently installed,
// so the update-available flow fires on every single deploy, not just the
// ones where someone remembered the manual step.
function stampServiceWorkerVersion(): Plugin {
  return {
    name: "stamp-service-worker-version",
    apply: "build",
    closeBundle() {
      const swPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "dist", "sw.js");
      if (!existsSync(swPath)) {
        this.warn("dist/sw.js not found — did public/sw.js get removed?");
        return;
      }
      const buildId = BUILD_ID;
      const source = readFileSync(swPath, "utf8");
      const stamped = source.replace(
        /const CACHE_VERSION = '[^']*';/,
        `const CACHE_VERSION = '${buildId}';`
      );
      if (stamped === source) {
        this.warn("Could not find CACHE_VERSION in dist/sw.js to stamp — pattern may have changed.");
      }
      // Precache exactly what index.html loads at start-up (entry JS,
      // modulepreloads, CSS), so a launch after install needs no network to
      // draw the app. Lazy page chunks are cached as they're first used.
      const html = readFileSync(path.join(path.dirname(swPath), "index.html"), "utf8");
      const startup = Array.from(new Set(html.match(/\/assets\/[^"']+\.(?:js|css)/g) ?? []));
      const withAssets = stamped.replace(
        "// __BUILD_ASSETS__ (the build inserts this release's start-up JS/CSS here)",
        startup.map((a) => `'${a}',`).join(" "),
      );
      if (startup.length === 0 || withAssets === stamped) {
        this.warn("Could not inject start-up assets into dist/sw.js precache list.");
      }
      writeFileSync(swPath, withAssets);
    },
  };
}

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const supabaseTarget = env.VITE_SUPABASE_URL || "https://oabubrdgmhohlaamsrel.supabase.co";

  return {
  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
    // Dev has no stamped service worker, so there's no build to match against.
    __APP_BUILD_ID__: JSON.stringify(command === "build" ? BUILD_ID : "dev"),
    __APP_BUILD_TIME__: JSON.stringify(BUILD_TIME.toISOString()),
  },
  server: {
    // Mirror Netlify's /supabase-proxy/* reverse proxy in local dev so
    // proxy-based endpoints (e.g. backup download, VITE_SUPABASE_USE_PROXY=true)
    // behave identically to production.
    proxy: {
      "/supabase-proxy": {
        target: supabaseTarget,
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/supabase-proxy/, ""),
      },
    },
  },
  plugins: [
    react(),
    svgr({
      svgrOptions: {
        icon: true,
        exportType: "named",
        namedExport: "ReactComponent",
      },
    }),
    stampServiceWorkerVersion(),
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "react": path.resolve(__dirname, "./node_modules/react"),
      "react-dom": path.resolve(__dirname, "./node_modules/react-dom"),
      "react-router-dom": path.resolve(__dirname, "./node_modules/react-router-dom"),
    },
    dedupe: ["react", "react-dom", "react-router-dom"],
  },
  optimizeDeps: {
    include: ["react", "react-dom", "@radix-ui/react-slider", "xlsx", "jspdf", "jspdf-autotable"],
  },
  build: {
    rollupOptions: {
      output: {
        // Stable vendor chunks: framework code changes rarely, so returning
        // visitors keep it cached while app-code chunks update.
        // (rolldown-vite only accepts the function form.)
        manualChunks(id: string) {
          if (!id.includes("node_modules")) return undefined;
          if (/[\\/]node_modules[\\/](react|react-dom|scheduler|react-router|react-router-dom)[\\/]/.test(id)) {
            return "vendor-react";
          }
          if (id.includes("@supabase")) return "vendor-supabase";
          return undefined;
        },
      },
    },
  },
  };
});
