"use client";
import { useState, useTransition } from "react";
import { useToast } from "@/components/ui/toast";
import type { ResolvedTargets, TargetField } from "@/lib/marketing/targets";
import { saveTargetsAction } from "@/app/(app)/marketing/settings/targets/actions";

type Kind = "eur" | "pct";
type FieldDef = { key: TargetField; label: string; hint: string; kind: Kind; only?: "polar" | "homestory" };

const eur = (c: number | null) => (c === null ? "" : String(c / 100).replace(".", ","));
function parse(raw: string, kind: Kind): number | null | "bad" {
  const t = raw.trim().replace(/\s/g, "").replace(",", ".");
  if (t === "") return null;
  const n = Number(t);
  if (!Number.isFinite(n) || n < 0) return "bad";
  return kind === "pct" ? n : Math.round(n * 100);
}

/** Форма целей и допущений бизнеса. Менеджер видит значения, но не меняет (`canEdit = false`). Допущения помечены «допущение», пока их не сохранили. */
export function TargetsForm({ initial, canEdit }: { initial: ResolvedTargets; canEdit: boolean }) {
  const toast = useToast();
  const [pending, start] = useTransition();
  const b = initial.business;
  const fields: FieldDef[] = [
    { key: "cplCents", label: "Цена заявки, цель", hint: "Сколько готовы платить за одну заявку, €", kind: "eur" },
    { key: "costPerResultCents", label: b === "polar" ? "Цена записи, цель" : "Цена проведённого замера, цель", hint: b === "polar" ? "Расход на одну запись в Altegio, €" : "Расход на один состоявшийся замер, €", kind: "eur" },
    { key: "monthlyBudgetCents", label: "Бюджет на месяц", hint: "Сколько всего можно потратить на рекламу за месяц, €", kind: "eur" },
    { key: "dailyCapCents", label: "Потолок в день", hint: "Сколько можно тратить в день на всю рекламу, €. Нужен, чтобы панель меняла рекламу", kind: "eur" },
    { key: "avgCheckCents", label: b === "polar" ? "Средняя цена сессии" : "Средний чек пошива", hint: b === "polar" ? "С PVN, € (A1)" : "С PVN, € (A5)", kind: "eur" },
    { key: "marginPct", label: "Маржа, %", hint: b === "polar" ? "После затрат на сессию (A3)" : "После ткани, пошива и монтажа (A6)", kind: "pct" },
    { key: "measureCostCents", label: "Стоимость выезда на замер", hint: "Время и бензин, € (A7)", kind: "eur", only: "homestory" },
  ];
  const shown = fields.filter((f) => !f.only || f.only === b);
  const [vals, setVals] = useState<Record<string, string>>(() => Object.fromEntries(shown.map((f) => [f.key, f.kind === "pct" ? (initial.values[f.key] === null ? "" : String(initial.values[f.key]).replace(".", ",")) : eur(initial.values[f.key])])));
  const [touched, setTouched] = useState<Set<string>>(new Set());
  const [err, setErr] = useState<string | null>(null);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    const out: Record<string, number | null> = {};
    for (const f of fields) {
      if (f.only && f.only !== b) { out[f.key] = null; continue; }
      const v = parse(vals[f.key] ?? "", f.kind);
      if (v === "bad") { setErr(`«${f.label}»: введите число, не меньше нуля.`); return; }
      out[f.key] = v;
    }
    start(async () => {
      const r = await saveTargetsAction(b, out);
      if (r.ok) toast.ok("Цели сохранены"); else setErr(r.error);
    });
  }

  return (
    <form onSubmit={submit} className="card space-y-4 p-4 md:p-5" aria-label="Цели и допущения">
      {shown.map((f) => {
        const assumed = initial.assumed[f.key] && !touched.has(f.key);
        return (
          <div key={f.key}>
            <label htmlFor={`t-${f.key}`} className="label">{f.label}{assumed && <span className="ml-1.5 rounded bg-stone-2 px-1.5 py-0.5 text-micro font-semibold text-muted">допущение</span>}</label>
            <div className="flex items-center gap-2">
              <input id={`t-${f.key}`} className="input max-w-[200px]" inputMode="decimal" autoComplete="off" disabled={!canEdit} value={vals[f.key] ?? ""}
                onChange={(e) => { setVals({ ...vals, [f.key]: e.target.value }); setTouched(new Set(touched).add(f.key)); }} aria-describedby={`t-${f.key}-h`} />
              <span className="text-sm text-muted">{f.kind === "pct" ? "%" : "€"}</span>
            </div>
            <p id={`t-${f.key}-h`} className="mt-1 text-xs text-muted">{f.hint}</p>
          </div>
        );
      })}
      {err && <p role="alert" className="text-sm text-bad-text">{err}</p>}
      {canEdit
        ? <button type="submit" className="btn-primary" disabled={pending}>{pending ? "Сохраняем…" : "Сохранить"}</button>
        : <p className="text-sm text-muted">Менять цели может владелец.</p>}
    </form>
  );
}
