"use client";
import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Icon } from "@/components/ui";
import { DateTimeField } from "@/components/ui/date-time-field";
import { ConfirmDialog } from "@/components/ui/confirm";
import { useToast } from "@/components/ui/toast";
import { rigaLocalToIso } from "@/components/ui/datetime";
import { tooSoon } from "@/components/content/post-when";
import { api } from "@/lib/api-client";
import { t } from "@/i18n";

export type CalPost = {
  id: string; format: "story" | "post" | "carousel" | "reel"; status: string; time: string; title: string; iso: string;
  /** colour of the status dot */
  dot: string; canApprove: boolean; chips: { id: string; label: string; word: string; tone: string }[];
};
const TONE_CLASS: Record<string, string> = { ok: "bg-ok", warn: "bg-warn", bad: "bg-bad", info: "bg-ink-2", muted: "bg-stone-3" };
const LIVE = ["approved", "scheduled"];
/** the planned time of these can be changed: live ones by the person who may approve, the rest by any editor */
const PLANNED = ["draft", "ready", "pending_approval", "rejected", "failed"];
const DELETABLE = ["draft", "ready", "rejected", "failed"];

/** approved/scheduled → take off the schedule, then schedule again at the new time. The server refuses a time in the past. */
function useMove() {
  const router = useRouter();
  const toast = useToast();
  return async (id: string, iso: string, status = "scheduled"): Promise<boolean> => {
    if (tooSoon(iso)) { toast.error(new Error(t("content.calendarView.etoVremyaUzheProshlo"))); return false; }
    if (!LIVE.includes(status)) {
      // not in the schedule yet (draft / ready / on approval): only the planned time changes
      try { await api(`/api/posts/${id}`, { method: "PATCH", body: { scheduledAt: iso } }); toast.ok(t("content.calendarView.pereneseno")); router.refresh(); return true; }
      catch (e) { toast.error(e); return false; }
    }
    try {
      await api(`/api/posts/${id}`, { method: "POST", body: { action: "unschedule" } });
      try { await api(`/api/posts/${id}`, { method: "POST", body: { action: "approve", when: iso } }); }
      catch (e) { toast.error(e); router.refresh(); return false; }
      toast.ok(t("content.calendarView.pereneseno"));
      router.refresh();
      return true;
    } catch (e) { toast.error(e); return false; }
  };
}

/** One day cell: posts of the plan can be dragged onto it (same time of day). */
export function DayDrop({ day, className, children }: { day: string; className?: string; children: ReactNode }) {
  const move = useMove();
  const [over, setOver] = useState(false);
  return (
    <div className={clsx(className, over && "ring-2 ring-primary")}
      onDragOver={(e) => { if (e.dataTransfer.types.includes("text/post")) { e.preventDefault(); setOver(true); } }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const raw = e.dataTransfer.getData("text/post");
        if (!raw) return;
        e.preventDefault();
        const { id, time, status } = JSON.parse(raw) as { id: string; time: string; status?: string };
        const iso = rigaLocalToIso(`${day}T${time}`);
        if (iso) void move(id, iso, status);
      }}>
      {children}
    </div>
  );
}

export function CalendarPost({ p }: { p: CalPost }) {
  const router = useRouter();
  const toast = useToast();
  const move = useMove();
  const [moveOpen, setMoveOpen] = useState(false);
  const [when, setWhen] = useState<string | null>(p.iso);
  const [delOpen, setDelOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const movable = (p.canApprove && LIVE.includes(p.status)) || PLANNED.includes(p.status);
  const deletable = DELETABLE.includes(p.status);
  const muted = p.status === "rejected";
  return (
    <div className={clsx("rounded-lg bg-stone-2 text-xs", muted && "opacity-60")} data-testid="cal-post" data-status={p.status}>
      <Link href={`/content/posts/${p.id}`} draggable={movable} onDragStart={(e) => e.dataTransfer.setData("text/post", JSON.stringify({ id: p.id, time: p.time, status: p.status }))}
        className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 hover:bg-primary/10">
        <span className={clsx("h-2 w-2 shrink-0 rounded-full", p.dot)} />
        <span className="num font-bold">{p.time}</span>
        <Icon name={p.format} className="h-3.5 w-3.5 shrink-0 text-ink" />
        <span className="truncate">{p.title}</span>
        {p.chips.map((c) => <span key={c.id} title={`${c.label}: ${c.word}`} aria-label={`${c.label}: ${c.word}`} className={clsx("ml-auto h-2 w-2 shrink-0 rounded-sm", TONE_CLASS[c.tone] ?? "bg-stone-3")} />)}
      </Link>
      <div className="flex flex-wrap gap-x-3 px-2 pb-1.5 text-micro font-bold text-primary">
        <Link href={`/content/posts/${p.id}`}>{t("content.calendarView.otkryt")}</Link>
        {movable && <button type="button" onClick={() => setMoveOpen((v) => !v)}>{t("content.calendarView.perenesti")}</button>}
        {deletable && <button type="button" className="text-bad-text" onClick={() => setDelOpen(true)}>{t("content.common.udalit")}</button>}
      </div>
      {moveOpen && (
        <div className="space-y-1.5 border-t border-line p-2">
          <DateTimeField value={when} onChange={setWhen} hint={false} />
          <div className="flex gap-2">
            <button type="button" className="btn-primary px-3 py-1" disabled={busy || !when || when === p.iso} onClick={async () => { setBusy(true); const ok = await move(p.id, when!, p.status); setBusy(false); if (ok) setMoveOpen(false); }}>{t("content.calendarView.perenesti")}</button>
            <button type="button" className="btn-quiet px-3 py-1" onClick={() => setMoveOpen(false)}>{t("content.common.otmena")}</button>
          </div>
        </div>
      )}
      <ConfirmDialog open={delOpen} onClose={() => setDelOpen(false)} danger title={t("content.editor.udalitPost2")} description={t("content.editor.postIEgoIstoriya")} confirmLabel={t("content.common.udalit")} busy={busy}
        onConfirm={async () => {
          setBusy(true);
          try { await api(`/api/posts/${p.id}`, { method: "DELETE" }); toast.ok(t("content.editor.postUdalen")); router.refresh(); } catch (e) { toast.error(e); }
          setBusy(false); setDelOpen(false);
        }} />
    </div>
  );
}
