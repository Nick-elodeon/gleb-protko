"use client";
/**
 * Блок «Распределение» (Channels.dc.html): как идёт заявка (1–5), по каждому бизнесу — рабочие часы по дням, автоответ ночью
 * и в выходной, напоминание о первом ответе и эскалация владельцу, переключатели. Сохранение — кнопкой «Сохранить» у бизнеса.
 */
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { useToast } from "@/components/ui/toast";
import { api as request } from "@/lib/api-client";
import { useSubmit } from "@/components/crm/use-submit";
import type { WeekHours } from "@/lib/db/schema";
import { t as tl } from "@/i18n";

type Biz = "polar" | "homestory";
export type RoutingForm = {
  business: Biz; hours: WeekHours; reminderMin: number; escalationMin: number; autoReplyOn: boolean; autoReply: { ru: string; lv: string };
  autoLead: boolean; skipOffShift: boolean; autoAccept: boolean;
};
const DAYS = ["1", "2", "3", "4", "5", "6", "7"] as const;
const BIZ_NAME: Record<Biz, string> = { homestory: "HomeStory", polar: "Polar Recovery Club" };
const DAY_LABEL: Record<(typeof DAYS)[number], () => string> = {
  "1": () => tl("inbox.day.1"), "2": () => tl("inbox.day.2"), "3": () => tl("inbox.day.3"), "4": () => tl("inbox.day.4"),
  "5": () => tl("inbox.day.5"), "6": () => tl("inbox.day.6"), "7": () => tl("inbox.day.7"),
};
const STEPS: [() => string, () => string][] = [
  [() => tl("inbox.routing.step1"), () => tl("inbox.routing.step1Hint")], [() => tl("inbox.routing.step2"), () => tl("inbox.routing.step2Hint")],
  [() => tl("inbox.routing.step3"), () => tl("inbox.routing.step3Hint")], [() => tl("inbox.routing.step4"), () => tl("inbox.routing.step4Hint")],
  [() => tl("inbox.routing.step5"), () => tl("inbox.routing.step5Hint")],
];

function Toggle({ on, onChange, label, hint, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; hint?: string; disabled?: boolean }) {
  return (
    <label className={clsx("flex min-h-[44px] items-start gap-3 py-1.5", disabled && "opacity-60")}>
      <input type="checkbox" className="mt-1 h-5 w-5 shrink-0 accent-[rgb(var(--brand,0_0_0))]" checked={on} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span><span className="block text-sm font-medium">{label}</span>{hint && <span className="block text-small text-muted">{hint}</span>}</span>
    </label>
  );
}

function BusinessBlock({ init }: { init: RoutingForm }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [f, setF] = useState(init);
  const set = <K extends keyof RoutingForm>(k: K, v: RoutingForm[K]) => setF((c) => ({ ...c, [k]: v }));
  const setDay = (d: (typeof DAYS)[number], v: { from: string; to: string } | null) => setF((c) => ({ ...c, hours: { ...c.hours, [d]: v } }));
  const save = () => run(async () => {
    try {
      const hours = Object.fromEntries(DAYS.map((d) => [d, f.hours[d] ?? null]));
      await request("/api/settings/routing", { method: "PUT", body: { ...f, hours } });
      toast.ok(tl("inbox.routing.saved")); router.refresh();
    } catch (e) { toast.error(e, tl("inbox.routing.failed")); }
  });
  return (
    <section className="card space-y-4 p-5" aria-label={BIZ_NAME[f.business]} data-routing={f.business}>
      <h2 className="text-lg font-semibold">{BIZ_NAME[f.business]}</h2>
      <div>
        <h3 className="mb-2 text-small font-semibold text-muted">{tl("inbox.routing.hours")}</h3>
        <ul className="space-y-1.5">
          {DAYS.map((d) => {
            const v = f.hours[d] ?? null;
            return (
              <li key={d} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="w-10 font-medium">{DAY_LABEL[d]()}</span>
                <label className="flex min-h-[40px] items-center gap-1.5"><input type="checkbox" checked={!v} onChange={(e) => setDay(d, e.target.checked ? null : { from: "09:00", to: "18:00" })} />{tl("inbox.routing.dayOff")}</label>
                {v && <>
                  <input type="time" aria-label={tl("inbox.routing.from")} className="input min-h-[40px] w-28" value={v.from} onChange={(e) => setDay(d, { ...v, from: e.target.value })} />
                  <span aria-hidden>–</span>
                  <input type="time" aria-label={tl("inbox.routing.to")} className="input min-h-[40px] w-28" value={v.to} onChange={(e) => setDay(d, { ...v, to: e.target.value })} />
                </>}
              </li>
            );
          })}
        </ul>
      </div>
      <div className="space-y-2">
        <Toggle on={f.autoReplyOn} onChange={(v) => set("autoReplyOn", v)} label={tl("inbox.routing.autoReply")} hint={tl("inbox.routing.timerHint")} />
        {f.autoReplyOn && (["ru", "lv"] as const).map((l) => (
          <label key={l} className="block text-small"><span className="mb-1 block text-muted">{l.toUpperCase()}</span>
            <textarea className="input min-h-[72px] w-full" maxLength={600} value={f.autoReply[l]} onChange={(e) => set("autoReply", { ...f.autoReply, [l]: e.target.value })} />
          </label>
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm"><span className="mb-1 block font-medium">{tl("inbox.routing.reminder")}</span>
          <span className="flex items-center gap-2"><input type="number" min={1} max={1440} className="input num min-h-[40px] w-24" value={f.reminderMin} onChange={(e) => set("reminderMin", Math.max(1, Number(e.target.value) || 1))} />{tl("inbox.routing.min")}</span>
          <span className="mt-1 block text-small text-muted">{tl("inbox.routing.reminderHint")}</span></label>
        <label className="block text-sm"><span className="mb-1 block font-medium">{tl("inbox.routing.escalation")}</span>
          <span className="flex items-center gap-2"><input type="number" min={1} max={1440} className="input num min-h-[40px] w-24" value={f.escalationMin} onChange={(e) => set("escalationMin", Math.max(1, Number(e.target.value) || 1))} />{tl("inbox.routing.minOwner")}</span></label>
      </div>
      <div className="divide-y divide-line">
        <Toggle on={f.autoLead} onChange={(v) => set("autoLead", v)} label={tl("inbox.routing.autoLead")} hint={tl("inbox.routing.autoLeadHint")} />
        <Toggle on={f.skipOffShift} onChange={(v) => set("skipOffShift", v)} label={tl("inbox.routing.skipOffShift")} hint={tl("inbox.routing.skipOffShiftHint")} />
        <Toggle on={!f.autoAccept} onChange={() => undefined} disabled label={tl("inbox.routing.humanConfirms")} hint={tl("inbox.routing.humanConfirmsHint")} />
        <Toggle on={f.autoAccept} onChange={() => undefined} disabled label={tl("inbox.routing.autoAccept")} hint={tl("inbox.routing.autoAcceptHint")} />
      </div>
      <button disabled={busy} onClick={() => void save()} className="btn-primary min-h-[44px]">{tl("inbox.routing.save")}</button>
    </section>
  );
}

export function RoutingSettingsForm({ initial, noOwner }: { initial: RoutingForm[]; noOwner: number }) {
  return (
    <div className="space-y-4">
      <section className="card p-5">
        <p className="mb-3 text-sm">{tl("inbox.routing.intro")}</p>
        <ol className="grid gap-2 sm:grid-cols-5">
          {STEPS.map(([title, hint], i) => (
            <li key={i} className="rounded-lg bg-stone px-3 py-2 text-small">
              <span className="num mr-1 font-semibold text-muted">{i + 1}</span><span className="font-semibold">{title()}</span>
              <span className="block text-micro text-muted">{hint()}</span>
            </li>
          ))}
        </ol>
        {noOwner > 0 && <p className="mt-3 text-small">{tl("inbox.routing.noOwner", { n: noOwner })} <Link href="/inbox?view=new" className="font-semibold text-primary hover:underline">{tl("inbox.routing.openQueue")}</Link></p>}
      </section>
      {initial.map((r) => <BusinessBlock key={r.business} init={r} />)}
    </div>
  );
}
