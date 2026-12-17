"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "@/i18n";

const EVERY_MS = 5 * 60_000;
const FLUSH_TIMEOUT_MS = 5_000;
export const FLUSH_EVENT = "panel:flush";

/** What an editor with unsaved changes listens to: `detail.wait(promise)` registers its save; the guard awaits all of them (max 5 s) before reloading. */
export type FlushDetail = { wait: (p: Promise<unknown>) => void };

/** Next.js messages of a page whose scripts or server actions belong to an older deploy. */
export const STALE_ERROR = /Failed to find Server Action|ChunkLoadError|Loading chunk [\w-]+ failed|Loading CSS chunk|Failed to fetch dynamically imported module/i;

const messageOf = (x: unknown): string => {
  if (typeof x === "string") return x;
  if (x && typeof x === "object") { const o = x as { name?: unknown; message?: unknown }; return `${typeof o.name === "string" ? o.name : ""} ${typeof o.message === "string" ? o.message : ""}`; }
  return "";
};

/** Asks open editors to save, waits for them (5 s at most), then reloads. */
export async function flushAndReload(reload: () => void = () => window.location.reload()): Promise<void> {
  const waits: Promise<unknown>[] = [];
  window.dispatchEvent(new CustomEvent<FlushDetail>(FLUSH_EVENT, { detail: { wait: (p) => { waits.push(p.catch(() => undefined)); } } }));
  if (waits.length) await Promise.race([Promise.all(waits), new Promise((r) => setTimeout(r, FLUSH_TIMEOUT_MS))]);
  reload();
}

/**
 * A tab left open across deploys talks to a newer server with old scripts and freezes. This checks /api/version every 5 minutes and when the
 * tab is shown again; on a different build (or a stale-chunk / server-action error) it shows a non-blocking bar. It never reloads by itself.
 */
export function StaleGuard({ build = process.env.NEXT_PUBLIC_BUILD_ID ?? "dev", reload }: { build?: string; reload?: () => void }) {
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const staleRef = useRef(false);
  const mark = useCallback(() => { staleRef.current = true; setStale(true); }, []);

  useEffect(() => {
    let off = false;
    const check = async () => {
      if (staleRef.current) return;
      try {
        const r = await fetch("/api/version", { credentials: "same-origin", cache: "no-store" });
        if (!r.ok || off) return;
        const d = (await r.json()) as { build?: unknown };
        if (typeof d.build === "string" && d.build && d.build !== build) mark();
      } catch { /* the endpoint fails: do nothing */ }
    };
    const onVisible = () => { if (document.visibilityState === "visible") void check(); };
    const onError = (e: ErrorEvent) => { if (STALE_ERROR.test(`${e.message ?? ""} ${messageOf(e.error)}`)) mark(); };
    const onRejection = (e: PromiseRejectionEvent) => { if (STALE_ERROR.test(messageOf(e.reason))) mark(); };
    const h = setInterval(() => void check(), EVERY_MS);
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      off = true; clearInterval(h);
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, [build, mark]);

  if (!stale) return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-warn/30 bg-warn/10 px-4 py-2 text-small text-ink md:px-6">
      <span className="min-w-0 flex-1">{t("shell.staleGuard.panelUpdated")}</span>
      <button type="button" disabled={busy} className="btn-ghost min-h-[44px] px-3 py-1 text-small focus-visible:ring-2 focus-visible:ring-ink" onClick={() => { setBusy(true); void flushAndReload(reload); }}>
        {t("shell.staleGuard.refresh")}
      </button>
    </div>
  );
}
