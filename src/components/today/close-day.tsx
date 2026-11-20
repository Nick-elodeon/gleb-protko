"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import { t as tl, intlLocale } from "@/i18n";

export type PlanDTO = {
  day: string; business: "polar" | "homestory"; alreadyClosed: { taskId: string } | null;
  visits: { id: string; time: string; name: string; service: string; proposed: "attend" | "no_show"; reason: string; expectCents: number; paidCents: number; pass: boolean }[];
  cashExpectedCents: number;
  tasks: { id: string; title: string; dueAt: string | null; overdue: boolean; own?: boolean }[];
  outbox: { id: string; title: string; own?: boolean }[];
  tomorrow: { bookings: number; free: { resource: string; from: string; to: string }[] };
  hs: { stageNoMessage: { orderId: string; number: number; name: string; stage: string }[]; draftQuotes: { id: string; number: string }[]; installNoPhoto: { taskId: string; title: string }[] };
};
const eur = (c: number) => `${(c / 100).toFixed(2).replace(".", ",")} €`;
const hm = (iso: string) => new Date(iso).toLocaleTimeString(intlLocale(), { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Riga" });

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return <section className="card p-4"><h2 className="mb-3 flex items-center gap-2 text-base font-semibold"><span className="grid h-6 w-6 place-items-center rounded-full bg-primary/10 text-xs text-primary">{n}</span>{title}</h2>{children}</section>;
}

/** «Закрыть день» (SPEC §3.12): всё предзаполнено, меняются только исключения. */
export function CloseDayScreen({ plan }: { plan: PlanDTO }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const polar = plan.business === "polar";
  const [visits, setVisits] = useState<Record<string, "attend" | "no_show" | "skip">>(() => Object.fromEntries(plan.visits.map((v) => [v.id, v.proposed])));
  const [pay, setPay] = useState<Record<string, string>>({});
  const [tasks, setTasks] = useState(() => Object.fromEntries(plan.tasks.map((t) => [t.id, (t.own === false ? "keep" : "tomorrow") as "tomorrow" | "close" | "keep"])));
  const [why, setWhy] = useState<Record<string, string>>({});
  const [outbox, setOutbox] = useState(() => Object.fromEntries(plan.outbox.map((t) => [t.id, (t.own === false ? "keep" : "tomorrow") as "sent" | "tomorrow" | "keep"])));
  const [cash, setCash] = useState("");
  const [comment, setComment] = useState("");
  const [note, setNote] = useState("");
  const cashCents = cash.trim() === "" ? null : Math.round(Number(cash.replace(",", ".")) * 100);
  const diff = cashCents === null || Number.isNaN(cashCents) ? null : cashCents - plan.cashExpectedCents;
  const needComment = diff !== null && Math.abs(diff) > 500;

  if (plan.alreadyClosed) return (
    <div className="mx-auto max-w-xl py-10 text-center"><h1 className="h1">{tl("today.closeDay.denUzheZakryt")}</h1><p className="sub mt-2">{tl("today.closeDay.itogZapisanZadacheyPovtorno")}</p>
      <Link className="btn-primary mt-4 inline-flex" href={`/tasks?task=${plan.alreadyClosed.taskId}`}>{tl("today.closeDay.otkrytItog")}</Link></div>
  );

  const submit = () => run(async () => {
    try {
      const body = {
        business: plan.business, day: plan.day,
        visits: plan.visits.map((v) => ({ id: v.id, action: visits[v.id] as "attend" | "no_show" | "skip", ...(pay[v.id] ? { amountCents: Math.round(Number(pay[v.id].replace(",", ".")) * 100) } : {}) })),
        cashCents: polar ? cashCents : undefined, cashComment: comment || undefined,
        tasks: plan.tasks.map((t) => ({ id: t.id, action: tasks[t.id], reason: why[t.id] })),
        outbox: plan.outbox.map((t) => ({ id: t.id, action: outbox[t.id] })), note: note || undefined,
      };
      const r = await api<{ attended: number; noShows: number; moved: number; cashDiffCents: number | null }>("/api/today/close-day", { method: "POST", body });
      toast.ok(tl("today.closeDay.denZakrytPrishliNe", { attended: r.attended, noShows: r.noShows, moved: r.moved }));
      router.replace("/"); router.refresh();
    } catch (e) { toast.error(e); }
  });

  const taskRow = (t: PlanDTO["tasks"][number]) => (
    <li key={t.id} className="flex flex-wrap items-center gap-2 py-2.5">
      <span className={clsx("min-w-0 flex-1 basis-48 truncate text-sm", t.overdue && "text-bad-text")}>{t.title}</span>
      <select aria-label={tl("today.closeDay.chtoSdelat", { title: t.title })} className="input w-52" value={tasks[t.id]} onChange={(e) => setTasks({ ...tasks, [t.id]: e.target.value as "tomorrow" })}>
        <option value="tomorrow">{tl("today.closeDay.perenestiNaZavtra")}</option><option value="close">{tl("today.closeDay.zakrytSPrichinoy")}</option><option value="keep">{tl("today.closeDay.ostavitKakEst")}</option>
      </select>
      {tasks[t.id] === "close" && <input aria-label={tl("common.common.prichina")} placeholder={tl("common.common.prichina")} className="input w-44" value={why[t.id] ?? ""} onChange={(e) => setWhy({ ...why, [t.id]: e.target.value })} />}
    </li>);
  const outRow = (t: PlanDTO["outbox"][number]) => (
    <li key={t.id} className="flex flex-wrap items-center gap-2 py-2.5"><span className="min-w-0 flex-1 basis-48 truncate text-sm">{t.title}</span>
      <select aria-label={tl("today.closeDay.chtoSdelat", { title: t.title })} className="input w-52" value={outbox[t.id]} onChange={(e) => setOutbox({ ...outbox, [t.id]: e.target.value as "sent" })}>
        <option value="tomorrow">{tl("today.closeDay.perenestiNaZavtra")}</option><option value="sent">{tl("today.closeDay.otmetitOtpravlennym")}</option><option value="keep">{tl("today.closeDay.ostavit")}</option></select></li>);

  let n = 0;
  return (
    <div className="mx-auto max-w-2xl space-y-4 pb-24">
      <header><div className="sub">{plan.day.split("-").reverse().join(".")} · {polar ? "Polar" : "HomeStory"}</div><h1 className="h1 mt-1">{tl("today.common.zakrytDen")}</h1><p className="sub mt-1">{tl("today.closeDay.predlozhenoAvtomaticheskiMenyayteTol")}</p></header>

      {polar && (
        <Step n={++n} title={tl("today.closeDay.zapisiBezOtmetki", { length: plan.visits.length })}>
          {plan.visits.length === 0 ? <p className="text-sm text-muted">{tl("today.closeDay.vseVizityOtmecheny")}</p> : (
            <ul className="divide-y divide-line">{plan.visits.map((v) => (
              <li key={v.id} className="flex flex-wrap items-center gap-2 py-2.5">
                <div className="min-w-0 flex-1 basis-48"><div className="truncate text-sm font-semibold">{hm(v.time)} · {v.name}</div><div className="truncate text-xs text-muted">{v.service} · {v.reason}</div></div>
                <div className="flex gap-1" role="radiogroup" aria-label={tl("today.closeDay.otmetka", { name: v.name })}>
                  {([["attend", tl("today.common.prishel")], ["no_show", tl("today.common.nePrishel")], ["skip", tl("common.common.propustit")]] as const).map(([k, l]) => (
                    <button key={k} type="button" role="radio" aria-checked={visits[v.id] === k} onClick={() => setVisits({ ...visits, [v.id]: k })}
                      className={clsx("min-h-[44px] rounded-lg border px-2.5 text-xs font-semibold", visits[v.id] === k ? "border-primary bg-primary/10 text-primary" : "border-line text-muted")}>{l}</button>))}
                </div>
                {visits[v.id] === "attend" && !v.pass && v.paidCents <= 0 && v.expectCents <= 0 && (
                  <input aria-label={tl("today.closeDay.oplata", { name: v.name })} placeholder={tl("today.closeDay.oplata2")} inputMode="decimal" className="input w-28" value={pay[v.id] ?? ""} onChange={(e) => setPay({ ...pay, [v.id]: e.target.value })} />)}
              </li>))}</ul>)}
        </Step>
      )}

      {polar && (
        <Step n={++n} title={tl("today.closeDay.nalichnyeVKasse")}>
          <p className="text-sm text-muted">{tl("today.closeDay.ozhidaetsyaNalichnymi")}<b className="text-ink">{eur(plan.cashExpectedCents)}</b></p>
          <label className="mt-2 block"><span className="label">{tl("today.closeDay.nalichnyhVKasse")}</span><input inputMode="decimal" className="input w-40" value={cash} onChange={(e) => setCash(e.target.value)} /></label>
          {diff !== null && <p className={clsx("mt-2 text-sm font-semibold", needComment ? "text-bad-text" : Math.abs(diff) > 0 ? "text-warn-text" : "text-ok-text")}>{diff === 0 ? tl("today.closeDay.shoditsya") : tl("today.closeDay.rashozhdenie", { diff: diff > 0 ? "+" : "−", diff2: eur(Math.abs(diff)) })}</p>}
          {needComment && <label className="mt-2 block"><span className="label">{tl("today.closeDay.kommentariyKRashozhdeniyuObyazatelen")}</span><input className="input" value={comment} onChange={(e) => setComment(e.target.value)} /></label>}
        </Step>
      )}

      {!polar && (plan.hs.stageNoMessage.length + plan.hs.draftQuotes.length + plan.hs.installNoPhoto.length) > 0 && (
        <Step n={++n} title={tl("today.closeDay.chtoOstalosNedodelannym")}>
          <ul className="space-y-1.5 text-sm">
            {plan.hs.stageNoMessage.map((o) => <li key={o.orderId}><Link className="text-primary hover:underline" href={`/orders/${o.orderId}`}>№{o.number} {o.name}</Link> <span className="text-muted">{tl("today.closeDay.etapSmenilsyaKlientuNichego")}</span></li>)}
            {plan.hs.draftQuotes.map((q) => <li key={q.id}>{tl("today.closeDay.kp", { number: q.number })}<span className="text-muted">{tl("today.closeDay.chernovikStarsheSutok")}</span></li>)}
            {plan.hs.installNoPhoto.map((t) => <li key={t.taskId}><Link className="text-primary hover:underline" href={`/tasks?task=${t.taskId}`}>{t.title}</Link> <span className="text-muted">{tl("today.closeDay.netFotoPosle")}</span></li>)}
          </ul>
        </Step>
      )}

      <Step n={++n} title={tl("today.closeDay.vashiZadachi", { length: plan.tasks.filter((t) => t.own !== false).length })}>
        {plan.tasks.filter((t) => t.own !== false).length === 0 ? <p className="text-sm text-muted">{tl("today.closeDay.otkrytyhZadachNet")}</p> : (
          <ul className="divide-y divide-line">{plan.tasks.filter((t) => t.own !== false).map((t) => taskRow(t))}</ul>)}
      </Step>

      <Step n={++n} title={tl("today.closeDay.otpravitVruchnuyuVashi", { length: plan.outbox.filter((t) => t.own !== false).length })}>
        {plan.outbox.filter((t) => t.own !== false).length === 0 ? <p className="text-sm text-muted">{tl("today.closeDay.neotpravlennogoNet")}</p> : (
          <ul className="divide-y divide-line">{plan.outbox.filter((t) => t.own !== false).map((t) => outRow(t))}</ul>)}
      </Step>

      {(plan.tasks.some((t) => t.own === false) || plan.outbox.some((t) => t.own === false)) && (
        <Step n={++n} title={tl("today.closeDay.chuzhoeIliBezIspolnitelya", { length: plan.tasks.filter((t) => t.own === false).length + plan.outbox.filter((t) => t.own === false).length })}>
          <p className="mb-2 text-sm text-muted">{tl("today.closeDay.ostaetsyaKakEstPerenosit")}</p>
          <ul className="divide-y divide-line">
            {plan.tasks.filter((t) => t.own === false).map((t) => taskRow(t))}
            {plan.outbox.filter((t) => t.own === false).map((t) => outRow(t))}
          </ul>
        </Step>
      )}

      {polar && (
        <Step n={++n} title={tl("today.closeDay.zavtra")}>
          <p className="text-sm">{tl("today.closeDay.zapisey")}<b>{plan.tomorrow.bookings}</b></p>
          {plan.tomorrow.free.length > 0 && <p className="mt-1 text-sm text-muted">{tl("today.closeDay.pustyeOkna", { w: plan.tomorrow.free.slice(0, 6).map((w) => `${w.resource} ${w.from}–${w.to}`).join(" · ") })}</p>}
        </Step>
      )}

      <Step n={++n} title={tl("today.closeDay.kakProshelDenPo")}><textarea rows={2} className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder={tl("today.closeDay.paraSlovChtoBylo")} /></Step>

      <div className="fixed inset-x-0 bottom-0 z-sheet-phone border-t border-line bg-white/95 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur md:left-auto md:right-8 md:max-w-2xl md:rounded-t-xl">
        <button type="button" disabled={busy || (polar && cashCents === null) || (needComment && !comment.trim())} className="btn-primary min-h-[48px] w-full text-base" onClick={submit}>{busy ? tl("today.closeDay.zakryvaem") : tl("today.closeDay.podtverditIZakryt")}</button>
      </div>
    </div>
  );
}
