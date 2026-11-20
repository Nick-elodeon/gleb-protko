"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api as request } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { t } from "@/i18n";

/** Postpone a task: «завтра» / «на неделю». */
export function Postpone({ id, dueAt }: { id: string; dueAt: string | null }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const go = async (days: number) => {
    if (busy) return;
    setBusy(true);
    try {
      const base = dueAt && new Date(dueAt) > new Date() ? new Date(dueAt).getTime() : Date.now();
      await request(`/api/tasks/${id}`, { method: "PATCH", body: { dueAt: new Date(base + days * 86400_000).toISOString() } });
      toast.ok(days === 1 ? t("tasks.taskRow.perenesenoNaDen") : t("tasks.taskRow.perenesenoNaNedelyu")); router.refresh();
    } catch (x) { toast.error(x, t("tasks.taskRow.neUdalosPerenestiZadachu")); } finally { setBusy(false); }
  };
  return (
    <span className="flex shrink-0 gap-1 pr-3 text-xs">
      <button type="button" disabled={busy} className="min-h-[44px] px-2 font-semibold text-primary" onClick={() => go(1)}>{t("tasks.common.zavtra")}</button>
      <button type="button" disabled={busy} className="min-h-[44px] px-2 font-semibold text-primary" onClick={() => go(7)}>{t("tasks.taskRow.nedelya")}</button>
    </span>
  );
}
