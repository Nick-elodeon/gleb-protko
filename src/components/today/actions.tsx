"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api, ApiError } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { Dialog } from "@/components/ui/dialog";
import { useSubmit } from "@/components/crm/use-submit";

type Cls = { className?: string };

/** Кнопка одного POST-запроса: тост с итогом и обновление страницы. */
export function PostButton({ url, body, label, okText, className, confirm }: { url: string; body?: unknown; label: string; okText: (r: never) => string; confirm?: string } & Cls) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  return (
    <button type="button" disabled={busy} className={clsx("min-h-[44px]", className ?? "btn-ghost")}
      onClick={() => run(async () => {
        if (confirm && !window.confirm(confirm)) return;
        try { const r = await api(url, { method: "POST", body: body ?? {} }); toast.ok(okText(r as never)); router.refresh(); } catch (e) { toast.error(e); }
      })}>{busy ? "…" : label}</button>
  );
}

export const RemindDebtsButton = ({ n, className }: { n: number } & Cls) => (
  <PostButton url="/api/today/remind-debts" label={`Напомнить ${n}`} className={className} okText={(r: { created: number; skipped: number }) => (r.created ? `Подготовлено напоминаний: ${r.created}. Они в «Решениях → Отправить вручную»` : "Сегодня все напоминания уже подготовлены")} />
);
export const WritePassesButton = ({ className }: Cls) => (
  <PostButton url="/api/today/write-passes" label="Написать всем" className={className}
    okText={(r: { created: number; withoutAddress: number; skipped: number }) => (r.created ? `Черновиков продления: ${r.created}${r.withoutAddress ? `, без контакта: ${r.withoutAddress}` : ""}` : r.skipped ? "Черновики уже подготовлены" : "Некому писать: у клиентов нет телефона или почты")} />
);
export const OpenShiftButton = ({ className }: Cls) => (
  <PostButton url="/api/today/open-shift" label="Открыть смену" className={className ?? "btn-primary"} okText={(r: { duplicate: boolean }) => (r.duplicate ? "Смена уже открыта" : "Смена открыта: чек-лист в «Задачах»")} />
);

type ArriveRes = { status: "attended"; paymentCents: number; notes: string[]; suggestPass: boolean } | { status: "needs_payment"; suggestedCents: number | null; method: string };
const METHODS = [["cash", "Наличные"], ["card", "Карта"], ["transfer", "Перевод"]] as const;

/** «Пришёл» в один тап. Если сумма неизвестна, открывается лист оплаты: сумма и способ прошлой оплаты. */
export function ArriveButton({ bookingId, name, className }: { bookingId: string; name: string } & Cls) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [sheet, setSheet] = useState<{ suggested: number | null; method: string } | null>(null);
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("cash");
  /** Red questionnaire: the server refused; the text carries no health details. */
  const [health, setHealth] = useState<string | null>(null);
  const go = (extra: Record<string, unknown> = {}) => run(async () => {
    try {
      const r = await api<ArriveRes>("/api/today/arrive", { method: "POST", body: { bookingId, ...extra } });
      if (r.status === "needs_payment") { setSheet({ suggested: r.suggestedCents, method: r.method }); setMethod(r.method); setAmount(r.suggestedCents ? (r.suggestedCents / 100).toFixed(2) : ""); return; }
      setSheet(null);
      toast.ok(`${name}: пришёл${r.paymentCents ? `, оплата ${(r.paymentCents / 100).toFixed(2).replace(".", ",")} €` : ""}${r.suggestPass ? ". Второй визит за месяц: предложите абонемент" : ""}`);
      router.refresh();
    } catch (e) {
      if (e instanceof ApiError && e.code === "health_blocked") { setSheet(null); setHealth(e.message); return; }
      toast.error(e);
    }
  });
  const cents = Math.round(Number(amount.replace(",", ".")) * 100);
  return (
    <>
      <button type="button" disabled={busy} className={clsx("btn-primary min-h-[44px] px-4 text-sm", className)} onClick={() => go()}>{busy ? "…" : "Пришёл"}</button>
      <Dialog open={health !== null} onClose={() => setHealth(null)} title={`Анкета: ${name}`} description={health ?? ""}
        footer={<><button className="btn-quiet" onClick={() => setHealth(null)}>Не отмечать</button>
          <button className="btn-danger" disabled={busy} onClick={() => { setHealth(null); go({ confirmHealth: true }); }}>Допуск подтверждён, отметить «Пришёл»</button></>}>
        <p className="text-sm text-muted">Подтверждение запишется в историю: кто и когда его дал. Подтвердить может владелец или менеджер с правом «Здоровье».</p>
      </Dialog>
      <Dialog open={!!sheet} onClose={() => setSheet(null)} title={`Оплата: ${name}`} description="Сумма услуги неизвестна. Укажите, сколько заплатил гость: визит и оплата запишутся вместе."
        footer={<><button className="btn-quiet" onClick={() => setSheet(null)}>Отмена</button>
          <button className="btn-primary" disabled={busy || !(cents > 0)} onClick={() => go({ amountCents: cents, method })}>Принять и отметить</button></>}>
        <label className="block"><span className="label">Сумма, €</span><input inputMode="decimal" className="input" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus /></label>
        <div className="mt-3 flex gap-2" role="radiogroup" aria-label="Способ оплаты">
          {METHODS.map(([k, l]) => <button key={k} type="button" role="radio" aria-checked={method === k} onClick={() => setMethod(k)} className={clsx("min-h-[44px] flex-1 rounded-xl border px-3 text-sm font-semibold", method === k ? "border-primary bg-primary/10 text-primary" : "border-line")}>{l}</button>)}
        </div>
      </Dialog>
    </>
  );
}

/** Главная кнопка выезда по состоянию. */
export function TripButton({ taskId, step, label, className }: { taskId: string; step: "left" | "arrived" | "done"; label: string } & Cls) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  return (
    <button type="button" disabled={busy} className={clsx("btn-primary min-h-[48px] flex-1 text-[15px]", className)}
      onClick={() => run(async () => { try { await api("/api/today/trip", { method: "POST", body: { taskId, step } }); router.refresh(); } catch (e) { toast.error(e); } })}>{busy ? "…" : label}</button>
  );
}
