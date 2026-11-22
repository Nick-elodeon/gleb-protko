"use client";
// lint-copy-disable-file: технические подсказки подключения (внутри «Для исполнителя»/«?»), длинные строки старые
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, errorMessage } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { DateInput } from "@/components/ui/date-input";
import { fmtMoney } from "@/lib/money";

function useCall() {
  const router = useRouter(); const toast = useToast(); const [busy, setBusy] = useState(false);
  return { busy, call: async (fn: () => Promise<unknown>, ok: string) => { if (busy) return; setBusy(true); try { await fn(); toast.ok(ok); router.refresh(); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); } } };
}

/** Google has no API yet: the weekly spend is typed in by hand (a period of up to a month, no overlaps, only past days). */
export function ManualSpendForm({ business, defaultFrom, defaultTo, rows }: { business: string; defaultFrom: string; defaultTo: string; rows: { id: string; periodFrom: string; periodTo: string; spendCents: number; note: string }[] }) {
  const { busy, call } = useCall();
  return (
    <section aria-label="Расход Google вручную" className="card space-y-3 p-4">
      <h3 className="font-semibold">Расход Google, введённый вручную</h3>
      <p className="text-sm text-muted">Пока кабинет Google не подключён, вводите расход за неделю из его отчёта. Период не должен пересекаться с уже введённым.</p>
      <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); call(() => api("/api/ads/manual-spend", { method: "POST", body: { business, platform: "google", periodFrom: f.get("from"), periodTo: f.get("to"), spendCents: Math.round(Number(String(f.get("eur")).replace(",", ".")) * 100), note: f.get("note") ?? "" } }), "Расход сохранён"); }}>
        <label className="text-xs text-muted">С<DateInput name="from"  required defaultValue={defaultFrom} className="input mt-0.5 block w-40" /></label>
        <label className="text-xs text-muted">По<DateInput name="to"  required defaultValue={defaultTo} className="input mt-0.5 block w-40" /></label>
        <label className="text-xs text-muted">Расход, €<input name="eur" inputMode="decimal" required placeholder="0,00" className="input mt-0.5 block w-28" /></label>
        <label className="min-w-0 flex-1 text-xs text-muted">Заметка<input name="note" maxLength={200} className="input mt-0.5 block w-full" /></label>
        <button type="submit" className="btn-primary" disabled={busy}>Сохранить</button>
      </form>
      {rows.length > 0 && (
        <ul className="divide-y divide-line text-sm">{rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
            <span className="num">{r.periodFrom} — {r.periodTo}</span><span className="num font-semibold">{fmtMoney(r.spendCents)}</span><span className="min-w-0 flex-1 truncate text-muted">{r.note}</span>
            <button type="button" className="btn-quiet" disabled={busy} onClick={() => call(() => api(`/api/ads/manual-spend?id=${r.id}`, { method: "DELETE" }), "Запись удалена")}>Удалить</button>
          </li>))}
        </ul>
      )}
    </section>
  );
}

/** «Это счёт платформы»: the invoice of Meta/Google itself is already inside the ad spend. */
export function PlatformInvoiceButton({ expenseId }: { expenseId: string }) {
  const { busy, call } = useCall();
  return <button type="button" className="btn-ghost" disabled={busy} onClick={() => call(() => api("/api/ads/money", { method: "PATCH", body: { expenseId, platformInvoice: true } }), "Отмечено: это счёт платформы")}>Это счёт платформы</button>;
}

/** Owner: the accountant's answers (VAT share, legal entity) and who pays Meta. */
export function MoneySettingsForm({ business, vatPct, same, entity, payer }: { business: string; vatPct: number | null; same: boolean | null; entity: string | null; payer: { payerEntity: string; vatIncludedInSpend: boolean | null } | null }) {
  const { busy, call } = useCall();
  return (
    <form className="card space-y-3 p-4" aria-label="Налоги и юрлицо" onSubmit={(e) => {
      e.preventDefault(); const f = new FormData(e.currentTarget); const pct = String(f.get("vat") ?? "").trim();
      const inc = String(f.get("inc"));
      call(() => api("/api/ads/money", { method: "PUT", body: {
        business, vatNonrecoverablePct: pct === "" ? null : Number(pct.replace(",", ".")), sameLegalEntity: f.get("same") === "yes" ? true : f.get("same") === "no" ? false : null, legalEntity: String(f.get("entity") ?? "").trim() || null,
        payer: { platform: "meta", payerEntity: String(f.get("payer") ?? "").trim(), vatIncludedInSpend: inc === "yes" ? true : inc === "no" ? false : null },
      } }), "Сохранено");
    }}>
      <h3 className="font-semibold">Налоги и юрлицо</h3>
      <p className="text-sm text-muted">Пока ответа бухгалтера нет, расход считается с НДС 21 % и помечается как допущение.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm">Невозмещаемый НДС, %<input name="vat" inputMode="decimal" defaultValue={vatPct ?? ""} placeholder="не знаю" className="input mt-1" /></label>
        <label className="text-sm">Юрлицо этого бизнеса<input name="entity" defaultValue={entity ?? ""} className="input mt-1" maxLength={120} /></label>
        <label className="text-sm">Все бизнесы — одно юрлицо?
          <select name="same" defaultValue={same === true ? "yes" : same === false ? "no" : ""} className="input mt-1"><option value="">не знаю</option><option value="yes">да</option><option value="no">нет</option></select></label>
        <label className="text-sm">Кто платит Meta<input name="payer" defaultValue={payer?.payerEntity ?? ""} className="input mt-1" maxLength={120} /></label>
        <label className="text-sm">НДС уже в цифрах Meta?
          <select name="inc" defaultValue={payer?.vatIncludedInSpend === true ? "yes" : payer?.vatIncludedInSpend === false ? "no" : ""} className="input mt-1"><option value="">не знаю</option><option value="yes">да, добавлять не надо</option><option value="no">нет, добавлять</option></select></label>
      </div>
      <button type="submit" className="btn-primary" disabled={busy}>Сохранить</button>
    </form>
  );
}
