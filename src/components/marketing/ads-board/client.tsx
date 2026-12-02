"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, errorMessage } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";

export type FunnelView = { key: string; label: string; value: number; pctOfStart: number; height: number; detail: string[] };
const n0 = (v: number) => v.toLocaleString("ru-RU");
const pct = (v: number) => `${v >= 1 ? v.toFixed(1) : v >= 0.1 ? v.toFixed(2) : v.toFixed(3)} %`.replace(".", ",");

/** «Путь от показа до покупки» (SA GlassFunnel): шаги с полосами в логарифмической шкале; нажатие на шаг — подробности. */
export function Funnel({ title, lead, steps }: { title: string; lead: string; steps: FunnelView[] }) {
  const [open, setOpen] = useState<string | null>(steps[1]?.key ?? null);
  const last = steps[steps.length - 1];
  const sel = steps.find((s) => s.key === open);
  return (
    <section className="card space-y-3 p-4" aria-label={title}>
      <header><h2 className="text-base font-semibold">{title}</h2><p className="text-sm text-muted">{lead}</p></header>
      <ol className="grid gap-3" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
        {steps.map((s, i) => (
          <li key={s.key} className="min-w-0">
            <button type="button" onClick={() => setOpen(open === s.key ? null : s.key)} aria-expanded={open === s.key} className={`block w-full rounded-xl p-2 text-left ${open === s.key ? "ring-2 ring-primary" : ""}`}>
              <span className="block text-xs text-muted">{i + 1}. {s.label}</span>
              <span className="block text-xl font-semibold tabular-nums sm:text-2xl">{n0(s.value)}</span>
              <span className="block text-xs text-muted">{pct(s.pctOfStart)} от старта</span>
              <span className="mt-2 flex h-28 items-end overflow-hidden rounded-lg bg-stone-2 sm:h-36" aria-hidden="true">
                <span className="block w-full rounded-lg bg-primary" style={{ height: `${Math.round(s.height * 100)}%`, opacity: 0.55 + 0.45 * s.height }} />
              </span>
            </button>
          </li>
        ))}
      </ol>
      <p className="flex flex-wrap justify-between gap-2 rounded-lg bg-stone-2 px-3 py-2 text-xs">
        <span><b>Итог воронки</b> {last ? pct(last.pctOfStart) : "—"} · полосы в логарифмической шкале, иначе малые шаги не видны</span><span className="text-muted">Нажмите на шаг — подробности</span>
      </p>
      {sel && <div className="rounded-lg border border-line p-3 text-sm" role="region" aria-label={sel.label}><b>{sel.label}</b>{sel.detail.map((d) => <p key={d}>{d}</p>)}</div>}
    </section>
  );
}

/** «Подготовить паузу» → решение в «Решениях» (сервис панели: права, потолки, стоп). В кабинет здесь ничего не уходит. */
export function PrepareButton({ objectId, kind = "pause", label = "Подготовить паузу" }: { objectId: string; kind?: "pause" | "resume"; label?: string }) {
  const router = useRouter(); const toast = useToast(); const [busy, setBusy] = useState(false);
  return <button type="button" className="btn-ghost min-h-11" disabled={busy} onClick={async () => {
    setBusy(true);
    try { await api("/api/ads/actions", { method: "POST", body: { objectId, kind } }); toast.ok("Решение в «Решениях»"); router.refresh(); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  }}>{label}</button>;
}

/** «Сделать похожее»: короткое задание для студии (только имя и цифры карточки). */
export function CopyBrief({ brief }: { brief: string }) {
  const toast = useToast();
  return <button type="button" className="btn-ghost min-h-11" onClick={() => { (navigator.clipboard?.writeText(brief) ?? Promise.reject(new Error("no clipboard"))).then(() => { toast.ok("Задание скопировано"); window.location.href = "/content/studio"; }, () => toast.error("Не скопировалось")); }}>Сделать похожее</button>;
}

/** «Готово» / «Не подходит» у шага: помним в этом браузере (как в Social Assist), в базу ничего не пишем. */
export function StepAnswer({ id }: { id: string }) {
  const key = "gp:ads-board-answers";
  const read = (): Record<string, string> => { try { return JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, string>; } catch { return {}; } };
  const [v, setV] = useState<string | null>(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { setV(read()[id] ?? null); }, [id]);
  const save = (x: string | null) => { const all = read(); if (x) all[id] = x; else delete all[id]; try { localStorage.setItem(key, JSON.stringify(all)); } catch { /* storage off */ } setV(x); };
  if (v) return <span className="text-xs text-muted">{v === "done" ? "Отмечено: сделано" : "Отмечено: не подходит"} <button type="button" className="underline" onClick={() => save(null)}>вернуть</button></span>;
  return <span className="flex gap-2"><button type="button" className="btn-ghost min-h-11" onClick={() => save("done")}>Сделано</button><button type="button" className="btn-ghost min-h-11" onClick={() => save("no")}>Не подходит</button></span>;
}
