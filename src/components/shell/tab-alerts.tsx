"use client";
import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { playChime, soundMuted, titleWithCount } from "./sound-pref";

const EVERY_MS = 20_000;

/** Invisible: keeps «(12) Входящие · Gleb Protko» in the tab title and plays a short sound when a new inbound message arrives. */
export function TabAlerts({ initial }: { initial?: number }) {
  const path = usePathname() ?? "";
  const count = useRef<number>(initial ?? 0);
  const latest = useRef<string | null>(null);
  const first = useRef(true);

  useEffect(() => {
    const apply = () => {
      const inbox = path === "/inbox" || path.startsWith("/inbox/");
      const next = titleWithCount(document.title, count.current, inbox);
      if (next !== document.title) document.title = next;
    };
    let stop = false;
    // the service worker makes the panel installable and receives web push
    if ("serviceWorker" in navigator) void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    const poll = async () => {
      try {
        const r = await fetch("/api/inbox/unread", { credentials: "same-origin", cache: "no-store" });
        if (!r.ok || stop) return;
        const d = (await r.json()) as { count: number; latest: string | null };
        const fresh = !first.current && d.latest !== null && (latest.current === null || d.latest > latest.current) && d.count > 0;
        first.current = false;
        latest.current = d.latest;
        count.current = d.count;
        if (fresh && !soundMuted()) playChime();
        apply();
      } catch { /* offline: keep the last number */ }
    };
    void poll();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void poll(); }, EVERY_MS);
    const onVis = () => { if (document.visibilityState === "visible") void poll(); };
    document.addEventListener("visibilitychange", onVis);
    // pages set their own <title> after navigation: put the counter back
    const mo = new MutationObserver(apply);
    const el = document.querySelector("title");
    if (el) mo.observe(el, { childList: true, characterData: true, subtree: true });
    apply();
    return () => { stop = true; window.clearInterval(timer); document.removeEventListener("visibilitychange", onVis); mo.disconnect(); };
  }, [path]);
  return null;
}
