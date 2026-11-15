"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { Dialog } from "@/components/ui/dialog";
import { useSubmit } from "@/components/crm/use-submit";
import type { GoalLight } from "@/lib/metrics/index";

const DOT: Record<GoalLight["light"], string> = { green: "bg-ok", yellow: "bg-warn", red: "bg-bad", gray: "bg-line" };
const WORD: Record<GoalLight["light"], string> = { green: "на пути", yellow: "отстаём", red: "сильно отстаём", gray: "цель не задана" };

/** Одна плитка-светофор цели. Клик — задать или изменить цель (для серого — «Задать цель»). */
export function GoalTile({ g, canEdit }: { g: GoalLight; canEdit: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [open, setOpen] = useState(false);
  const [val, setVal] = useState(g.target === null ? "" : String(g.target));
  const unit = g.def.unit === "eur" ? "€" : g.def.unit === "ratio" ? "доля 0–1" : g.def.unit === "minutes" ? "мин" : "шт";
  const save = () => run(async () => {
    const target = Number(val.replace(",", "."));
    if (!val.trim() || !Number.isFinite(target) || target < 0) { toast.error(new Error("Введите число не меньше нуля.")); return; }
    try {
      await api("/api/goals", { method: "POST", body: { business: g.slot.business, key: g.slot.key, period: g.slot.kind === "month" ? "month" : "week", target } });
      toast.ok("Цель сохранена"); setOpen(false); router.refresh();
    } catch (e) { toast.error(e); }
  });
  const body = (
    <>
      <span className="flex items-center gap-2 text-xs font-semibold text-muted"><span aria-hidden className={clsx("h-2.5 w-2.5 rounded-full", DOT[g.light])} />{g.label}</span>
      <span className="mt-1 block text-lg font-bold leading-tight num">{g.valueText}{g.targetText !== null && <span className="text-sm font-semibold text-muted"> / {g.targetText}</span>}</span>
      <span className="block text-xs text-muted">{g.light === "gray" ? (canEdit ? "Задать цель" : WORD.gray) : `${WORD[g.light]} · ${g.periodText}${g.carried ? " · цель с прошлого периода" : ""}`}</span>
    </>
  );
  return (
    <>
      {canEdit ? (
        <button type="button" onClick={() => setOpen(true)} className="min-h-[44px] w-full rounded-lg px-2 py-2 text-left hover:bg-stone/50" aria-label={`${g.label}: ${g.valueText}, ${WORD[g.light]}. ${g.targetText === null ? "Задать цель" : "Изменить цель"}`}>{body}</button>
      ) : <div className="px-2 py-2">{body}</div>}
      <Dialog open={open} onClose={() => setOpen(false)} title={g.label} description={`Сейчас ${g.valueText}. Цель на ${g.slot.kind === "now" ? "сейчас" : g.slot.kind === "month" ? "месяц" : "неделю"} (${unit}).`} size="sm"
        footer={<div className="flex justify-end gap-2"><button type="button" className="btn-ghost min-h-[44px]" onClick={() => setOpen(false)}>Отмена</button><button type="button" className="btn-primary min-h-[44px]" disabled={busy} onClick={save}>{busy ? "…" : "Сохранить цель"}</button></div>}>
        <label className="block text-sm font-semibold">Цель ({unit})
          <input data-autofocus inputMode="decimal" className="input mt-1 w-full" value={val} onChange={(e) => setVal(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void save(); }} />
        </label>
        <p className="mt-2 text-xs text-muted">{g.def.how}</p>
      </Dialog>
    </>
  );
}
