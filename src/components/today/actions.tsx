"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api, ApiError } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { Dialog } from "@/components/ui/dialog";
import { useSubmit } from "@/components/crm/use-submit";
import { useConfirm, type AskSpec } from "@/components/ui/confirm";
import { t } from "@/i18n";

type Cls = { className?: string };

/** Кнопка одного POST-запроса: тост с итогом и обновление страницы. */
export function PostButton({ url, body, label, okText, className, confirm }: { url: string; body?: unknown; label: string; okText: (r: never) => string; confirm?: AskSpec } & Cls) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const { ask, dialog } = useConfirm();
  return (
    <>
    {dialog}
    <button type="button" disabled={busy} className={clsx("min-h-[44px]", className ?? "btn-ghost")}
      onClick={() => run(async () => {
        if (confirm && !(await ask(confirm))) return;
        try { const r = await api(url, { method: "POST", body: body ?? {} }); toast.ok(okText(r as never)); router.refresh(); } catch (e) { toast.error(e); }
      })}>{busy ? "…" : label}</button>
    </>
  );
}

export const RemindDebtsButton = ({ n, className }: { n: number } & Cls) => (
  <PostButton url="/api/today/remind-debts" label={t("today.todayActions.napomnit", { n })} className={className} okText={(r: { created: number; skipped: number }) => (r.created ? t("today.todayActions.podgotovlenoNapominaniyOniV", { created: r.created }) : t("today.todayActions.segodnyaVseNapominaniyaUzhe"))} />
);
export const WritePassesButton = ({ className }: Cls) => (
  <PostButton url="/api/today/write-passes" label={t("today.todayActions.napisatVsem")} className={className}
    okText={(r: { created: number; withoutAddress: number; skipped: number }) => (r.created ? t("today.todayActions.chernovikovProdleniya", { created: r.created, withoutAddress: r.withoutAddress ? t("today.todayActions.bezKontakta", { withoutAddress: r.withoutAddress }) : "" }) : r.skipped ? t("today.todayActions.chernovikiUzhePodgotovleny") : t("today.todayActions.nekomuPisatUKlientov"))} />
);
export const OpenShiftButton = ({ className }: Cls) => (
  <PostButton url="/api/today/open-shift" label={t("today.todayActions.otkrytSmenu")} className={className ?? "btn-primary"} okText={(r: { duplicate: boolean }) => (r.duplicate ? t("today.todayActions.smenaUzheOtkryta") : t("today.todayActions.smenaOtkrytaChekList"))} />
);

type ArriveRes = { status: "attended"; paymentCents: number; notes: string[]; suggestPass: boolean } | { status: "needs_payment"; suggestedCents: number | null; method: string };
const methods = () => [["cash", t("today.actions.nalichnye")], ["card", t("today.actions.karta")], ["transfer", t("today.actions.perevod")]] as const;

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
      toast.ok(t("today.todayActions.prishel", { name, paymentCents: r.paymentCents ? t("today.todayActions.oplata", { paymentCents: (r.paymentCents / 100).toFixed(2).replace(".", ",") }) : "", suggestPass: r.suggestPass ? t("today.todayActions.vtoroyVizitZaMesyac") : "" }));
      router.refresh();
    } catch (e) {
      if (e instanceof ApiError && e.code === "health_blocked") { setSheet(null); setHealth(e.message); return; }
      toast.error(e);
    }
  });
  const cents = Math.round(Number(amount.replace(",", ".")) * 100);
  return (
    <>
      <button type="button" disabled={busy} className={clsx("btn-primary min-h-[44px] px-4 text-sm", className)} onClick={() => go()}>{busy ? "…" : t("today.common.prishel")}</button>
      <Dialog open={health !== null} onClose={() => setHealth(null)} title={t("today.todayActions.anketa", { name })} description={health ?? ""}
        footer={<><button className="btn-quiet" onClick={() => setHealth(null)}>{t("today.todayActions.neOtmechat")}</button>
          <button className="btn-danger" disabled={busy} onClick={() => { setHealth(null); go({ confirmHealth: true }); }}>{t("today.todayActions.dopuskPodtverzhdenOtmetitPrishel")}</button></>}>
        <p className="text-sm text-muted">{t("today.todayActions.podtverzhdenieZapishetsyaVIstoriyu")}</p>
      </Dialog>
      <Dialog open={!!sheet} onClose={() => setSheet(null)} title={t("today.todayActions.oplata2", { name })} description={t("today.todayActions.summaUslugiNeizvestnaUkazhite")}
        footer={<><button className="btn-quiet" onClick={() => setSheet(null)}>{t("common.common.otmena")}</button>
          <button className="btn-primary" disabled={busy || !(cents > 0)} onClick={() => go({ amountCents: cents, method })}>{t("today.todayActions.prinyatIOtmetit")}</button></>}>
        <label className="block"><span className="label">{t("today.todayActions.summa")}</span><input inputMode="decimal" className="input" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus /></label>
        <div className="mt-3 flex gap-2" role="radiogroup" aria-label={t("today.todayActions.sposobOplaty")}>
          {methods().map(([k, l]) => <button key={k} type="button" role="radio" aria-checked={method === k} onClick={() => setMethod(k)} className={clsx("min-h-[44px] flex-1 rounded-xl border px-3 text-sm font-semibold", method === k ? "border-primary bg-primary/10 text-primary" : "border-line")}>{l}</button>)}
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
    <button type="button" disabled={busy} className={clsx("btn-primary min-h-[48px] flex-1 text-body", className)}
      onClick={() => run(async () => { try { await api("/api/today/trip", { method: "POST", body: { taskId, step } }); router.refresh(); } catch (e) { toast.error(e); } })}>{busy ? "…" : label}</button>
  );
}
