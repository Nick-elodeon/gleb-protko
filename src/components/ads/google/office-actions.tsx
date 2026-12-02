"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, errorMessage } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";

type Biz = "polar" | "homestory";

/** «Запустить офис» / «Пересчитать»: the same numbers return the stored report; a new run opens its page with progress. */
export function OfficeRunButton({ business, p, force = false, label }: { business: Biz; p: string; force?: boolean; label?: string }) {
  const router = useRouter(); const toast = useToast(); const [busy, setBusy] = useState(false);
  async function go() {
    if (busy) return; setBusy(true);
    try {
      const r = await api<{ id: string; cached: boolean; reused: boolean }>("/api/ads/google/office", { method: "POST", body: { business, p, force } });
      if (r.cached) toast.ok("Цифры не менялись: открыт готовый отчёт");
      router.push(`/ads/google/office/${r.id}`);
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  }
  return <button type="button" className={force ? "btn-ghost" : "btn-primary"} disabled={busy} aria-busy={busy} onClick={go}>{busy ? "Запускаю…" : label ?? (force ? "Пересчитать" : "Запустить анализ")}</button>;
}

/** While the office works: refresh the page every few seconds (the server draws the progress). Stops itself when done. */
export function OfficePoller({ id, active }: { id: string; active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    let stop = false;
    const tick = async () => {
      try {
        const r = await api<{ status: string }>(`/api/ads/google/office/${id}`);
        if (!stop) router.refresh();
        if (r.status === "done" || r.status === "failed") stop = true;
      } catch { /* the next tick tries again */ }
    };
    const t = setInterval(() => { if (!stop) void tick(); }, 4000);
    return () => { stop = true; clearInterval(t); };
  }, [id, active, router]);
  return null;
}

/**
 * «Предложить минус-слово»: prepares a decision (`ads.negative`), nothing reaches the cabinet here. The change goes through the
 * usual approval, the emergency stop and the test mode; when cabinet actions are off the server says so.
 */
export function NegativeButton({ objectId, text, why }: { objectId: string; text: string; why: string }) {
  const toast = useToast(); const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  async function go() {
    if (state !== "idle") return; setState("busy");
    try {
      await api("/api/ads/actions", { method: "POST", body: { objectId, kind: "negative_add", text, matchType: "EXACT", level: "campaign", why: why.slice(0, 300) } });
      toast.ok("Отправлено на решение"); setState("done");
    } catch (e) { toast.error(errorMessage(e)); setState("idle"); }
  }
  if (state === "done") return <span className="chip bg-ok/10 text-xs text-ok-text">ждёт решения</span>;
  return <button type="button" className="btn-ghost min-h-[36px] px-2 text-xs" disabled={state === "busy"} onClick={go}>Предложить минус-слово</button>;
}
