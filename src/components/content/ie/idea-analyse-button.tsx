"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { t } from "@/i18n";

/**
 * «Разобрать идею» outside the plan board (calendar card, post page): queues the analysis of one plan idea, waits for it (polling the
 * idea) and refreshes the page so the three scores appear. Date, format and post are never touched.
 */
export function IdeaAnalyseButton({ ideaId, again, onDone, menuItem }: { ideaId: string; again?: boolean; onDone?: () => void; /** round 3: an item of the calendar's «⋯» (the same list as the plan's idea window) */ menuItem?: boolean }) {
  const toast = useToast();
  const router = useRouter();
  const [state, setState] = useState<"idle" | "sending" | "waiting">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  async function wait(left: number) {
    try {
      const r = await api<{ idea: { ieQueued?: string | null; ieError?: string | null; ie?: unknown } }>(`/api/content/plan?id=${ideaId}`);
      if (r.idea.ieQueued && left > 0) { timer.current = setTimeout(() => void wait(left - 1), 4000); return; }
      setState("idle");
      if (r.idea.ieError) toast.show({ text: r.idea.ieError, tone: "bad" });
      else if (r.idea.ie) toast.ok(t("content.ieAnalyse.done"));
      onDone?.();
      router.refresh();
    } catch (e) { setState("idle"); toast.error(e); }
  }
  async function go() {
    setState("sending");
    try {
      const r = await api<{ queued: string[] }>("/api/content/plan", { method: "POST", body: { action: "analyse", id: ideaId } });
      if (!r.queued.length) { setState("idle"); toast.show({ text: t("content.ieAnalyse.skipped"), tone: "neutral" }); return; }
      setState("waiting");
      timer.current = setTimeout(() => void wait(60), 4000);
    } catch (e) { setState("idle"); toast.error(e); }
  }
  const label = state === "idle" ? (again ? t("content.ieAnalyse.again") : t("content.ieAnalyse.button")) : t("content.ieAnalyse.working");
  if (menuItem) return <button type="button" role="menuitem" tabIndex={-1} className="cal-menu-item" disabled={state !== "idle"} onClick={go} data-testid="idea-analyse" aria-busy={state !== "idle" || undefined}>{label}</button>;
  return (
    <div className="space-y-1" data-testid="idea-analyse">
      <button type="button" className={again ? "btn-quiet" : "btn-ghost px-3"} disabled={state !== "idle"} onClick={go}>
        {state === "idle" ? (again ? t("content.ieAnalyse.again") : t("content.ieAnalyse.button")) : t("content.ieAnalyse.working")}
      </button>
      {state === "waiting" && <p role="status" className="flex items-center gap-2 text-micro text-muted"><span className="h-2 w-2 animate-pulse rounded-full bg-ink-2" />{t("content.ieAnalyse.wait")}</p>}
    </div>
  );
}
