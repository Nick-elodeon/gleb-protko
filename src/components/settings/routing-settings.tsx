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
import { useConfirm } from "@/components/ui/confirm";

type Biz = "polar" | "homestory";
export type RoutingForm = {
  business: Biz; hours: WeekHours; reminderMin: number; escalationMin: number; autoReplyOn: boolean; autoReply: { ru: string; lv: string };
  autoLead: boolean; skipOffShift: boolean; autoAccept: boolean;
  /** 0060: ИИ-ответ на первое сообщение. */
  aiReplyMode?: "off" | "approval" | "auto"; aiReply?: AiReplyInfo;
};
export type AiReplyInfo = {
  readiness: { total: number; sent: number; light: number; heavy: number; rejected: number; okShare: number; ready: boolean; need: number; window: number; min: number; share: number };
  rules: number; pending: number; forced: boolean;
};

const MODES = ["off", "approval", "auto"] as const;
const pct = (n: number, total: number) => (total ? Math.round((n / total) * 100) : 0);

/** «ИИ-ответ на первое сообщение»: режим по бизнесу и готовность к «Отправлять сам». Сохраняется сразу (одно нажатие). */
function AiReplyBlock({ business, mode: initMode, info }: { business: Biz; mode: "off" | "approval" | "auto"; info: AiReplyInfo }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const { ask, dialog } = useConfirm();
  const [mode, setMode] = useState(initMode);
  const r = info.readiness;
  const choose = (m: (typeof MODES)[number]) => run(async () => {
    if (m === mode) return;
    let force = false;
    if (m === "auto" && !r.ready) {
      if (!(await ask({ title: tl("common.confirm.aiForce.title"), text: tl("common.confirm.aiForce.text", { total: r.total, min: r.min, pct: Math.round(r.okShare * 100) }), ok: tl("common.confirm.aiForce.ok"), no: tl("common.confirm.aiForce.no") }))) return;
      force = true;
    }
    try {
      await request("/api/settings/routing", { method: "PUT", body: { business, aiReplyMode: m, force } });
      setMode(m); toast.ok(tl("aireply.settings.saved")); router.refresh();
    } catch (e) { toast.error(e, tl("inbox.routing.failed")); }
  });
  const ok = pct(r.sent + r.light, r.total);
  return (
    <div className="space-y-3 rounded-xl border border-line p-3" data-ai-reply-settings={business}>
      {dialog}
      <div>
        <h3 className="text-sm font-semibold"><span aria-hidden className="text-ai">✦ </span>{tl("aireply.settings.title")}</h3>
        <p className="text-small text-muted">{tl("aireply.settings.hint")}</p>
      </div>
      <div role="radiogroup" aria-label={tl("aireply.settings.title")} className="grid gap-2 sm:grid-cols-3">
        {MODES.map((m) => (
          <button key={m} type="button" role="radio" aria-checked={mode === m} disabled={busy} onClick={() => void choose(m)}
            className={clsx("min-h-[44px] rounded-lg border px-3 py-2 text-left text-small", mode === m ? "border-primary bg-primary/[0.06]" : "border-line hover:border-ink/30")}>
            <span className="block font-semibold">{tl(`aireply.mode.${m}`)}{m === "approval" ? <span className="font-normal text-muted"> · {tl("aireply.mode.default")}</span> : null}</span>
            <span className="block text-micro text-muted">{tl(`aireply.mode.${m}Hint`)}</span>
          </button>
        ))}
      </div>
      <div className="rounded-lg bg-stone px-3 py-2 text-small" data-readiness={r.ready ? "ready" : "learning"}>
        <p className="font-semibold">{r.ready ? tl("aireply.settings.ready") : tl("aireply.settings.learning", { total: r.total, min: r.min })}</p>
        {r.total > 0 ? (
          <>
            <div className="mt-1.5 flex h-2 overflow-hidden rounded-full bg-white" aria-hidden>
              <span className="bg-ok" style={{ width: `${pct(r.sent, r.total)}%` }} />
              <span className="bg-ok/50" style={{ width: `${pct(r.light, r.total)}%` }} />
              <span className="bg-warn/60" style={{ width: `${pct(r.heavy, r.total)}%` }} />
              <span className="bg-bad/60" style={{ width: `${pct(r.rejected, r.total)}%` }} />
            </div>
            <p className="mt-1 text-micro text-muted">{tl("aireply.settings.stats", { total: r.total, sent: pct(r.sent, r.total), light: pct(r.light, r.total), heavy: pct(r.heavy, r.total), rejected: pct(r.rejected, r.total) })}</p>
            <p className="text-micro text-muted">{tl("aireply.settings.goal", { ok, share: Math.round(r.share * 100), min: r.min })}</p>
          </>
        ) : <p className="text-micro text-muted">{tl("aireply.settings.noData", { min: r.min })}</p>}
        {mode === "auto" && info.forced && <p className="mt-1 text-micro text-warn-text">{tl("aireply.settings.forced")}</p>}
        <p className="mt-1 text-micro">
          <Link href="/autopilot?tab=lessons&sub=replies" className="font-semibold text-primary hover:underline">{tl("aireply.settings.rules", { n: info.rules })}</Link>
          {info.pending > 0 && <> · <Link href="/inbox?view=new" className="font-semibold text-primary hover:underline">{tl("aireply.settings.pending", { n: info.pending })}</Link></>}
        </p>
      </div>
      {mode === "auto" && <p className="text-micro text-muted">{tl("aireply.settings.autoGuards")}</p>}
    </div>
  );
}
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
      const { aiReply: _info, aiReplyMode: _mode, ...rest } = f;
      await request("/api/settings/routing", { method: "PUT", body: { ...rest, hours } });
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
      {f.aiReply && <AiReplyBlock business={f.business} mode={f.aiReplyMode ?? "approval"} info={f.aiReply} />}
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
