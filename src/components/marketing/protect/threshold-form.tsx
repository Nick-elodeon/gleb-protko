"use client";
/**
 * ThresholdForm (M4-7, F.10): plain-language thresholds, modes per campaign (F.1: уведомлять / предлагать паузу / автопауза N ч),
 * whitelists, the quiet-hours bypass, the LIA flag. Every save asks for the owner's code (step-up); the server checks the bounds again
 * (never below the platform floors, 20 clicks, k = 3) and refuses «автопауза» before calibration and 14 green days.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import { useStepUp } from "@/components/security/step-up";
import type { RulesVM } from "@/lib/ads/protect/view";
import { needsStepUp, postJson } from "./post";

const MODES: [string, string][] = [["off", "Выключена"], ["alert", "Только уведомлять"], ["propose", "Предлагать паузу"], ["auto", "Автопауза на N часов"]];
const SHOWN = ["minClicks", "spikeX", "ipClicks", "nightShare", "alarmWindowH", "alarmBudgetShare", "k", "overspendGoogle", "overspendMeta", "ipTtlDays"] as const;

export function ThresholdForm({ r }: { r: RulesVM }) {
  const router = useRouter(); const toast = useToast();
  const { guard, dialog } = useStepUp();
  const [th, setTh] = useState<Record<string, number>>({ ...r.thresholds });
  const [mode, setMode] = useState(r.mode);
  const [hours, setHours] = useState(r.autopauseHours);
  const [wl, setWl] = useState({ kind: "ip", value: "", note: "", from: "", to: "" });
  const [busy, setBusy] = useState(false);
  async function save(body: Record<string, unknown>, ok: string) {
    setBusy(true);
    const res = await guard(() => postJson("/api/ads/protect/settings", body), needsStepUp);
    setBusy(false);
    if (res.ok) { toast.ok(ok); router.refresh(); } else toast.error(res.data.error ?? "Не сохранено");
  }
  const id = (k: string) => `th-${r.business}-${k}`;
  return (
    <div className="space-y-4">
      <form className="card space-y-3 p-3" onSubmit={(e) => { e.preventDefault(); void save({ op: "business", business: r.business, mode: mode === "auto" ? "alert" : mode, thresholds: th, autopauseHours: hours }, "Пороги сохранены"); }}>
        <h3 className="font-semibold">Пороги</h3>
        <label className="block text-sm" htmlFor={id("mode")}>Режим по умолчанию для бизнеса</label>
        <select id={id("mode")} className="input min-h-[44px] w-full" value={mode} onChange={(e) => setMode(e.target.value as RulesVM["mode"])}>
          {MODES.filter(([m]) => m !== "auto").map(([m, l]) => <option key={m} value={m}>{l}</option>)}
        </select>
        <p className="text-sm text-muted">Предупреждать, если за {th.alarmWindowH} часов потрачено больше {Math.round((th.alarmBudgetShare ?? 0.4) * 100)} % дневного бюджета, нет заявок и потрачено не меньше {th.k} целей цены заявки.</p>
        {SHOWN.map((k) => (
          <div key={k} className="grid grid-cols-[1fr_6rem] items-center gap-2">
            <label className="text-sm" htmlFor={id(k)}>{r.texts[k]}</label>
            <input id={id(k)} className="input min-h-[44px]" type="number" step="any" value={th[k]} onChange={(e) => setTh({ ...th, [k]: Number(e.target.value) })} />
          </div>
        ))}
        <div className="grid grid-cols-[1fr_6rem] items-center gap-2">
          <label className="text-sm" htmlFor={id("hours")}>Автопауза: на сколько часов (1–12)</label>
          <input id={id("hours")} className="input min-h-[44px]" type="number" min={1} max={12} value={hours} onChange={(e) => setHours(Number(e.target.value))} />
        </div>
        <button className="btn-primary min-h-[44px]" disabled={busy}>Сохранить (нужен код)</button>
      </form>

      <section className="card space-y-2 p-3" aria-label="Режимы по кампаниям">
        <h3 className="font-semibold">Режим по кампании</h3>
        <p className="text-sm text-muted">«Автопауза» включается только по отдельной кампании, после калибровки и 14 дней зелёного трекинга; процесс «Защита: пауза» в Автопилоте сейчас на уровне {r.processLevel}.</p>
        {r.campaigns.length === 0 ? <p className="text-sm text-muted">Кампаний пока нет.</p> : r.campaigns.map((c) => (
          <div key={`${c.platform}${c.id}`} className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <label htmlFor={`cm-${c.platform}-${c.id}`} className="min-w-0 flex-1">{c.platform === "google" ? "Google" : "Meta"} «{c.name}» <span className="text-muted">(сейчас: {MODES.find(([m]) => m === c.effective)?.[1]})</span></label>
            <select id={`cm-${c.platform}-${c.id}`} className="input min-h-[44px]" defaultValue={c.mode ?? ""} disabled={busy} onChange={(e) => e.target.value && void save({ op: "campaign", business: r.business, platform: c.platform, campaignId: c.id, mode: e.target.value }, "Режим кампании сохранён")}>
              <option value="">как у бизнеса</option>
              {MODES.map(([m, l]) => <option key={m} value={m}>{l}</option>)}
            </select>
          </div>
        ))}
      </section>

      <section className="card space-y-2 p-3" aria-label="Белый список">
        <h3 className="font-semibold">Белый список</h3>
        <ul className="text-sm">{r.whitelist.map((w) => (
          <li key={w.id} className="flex items-center justify-between gap-2"><span>{w.kind}: {w.value}{w.note ? ` — ${w.note}` : ""}{w.validTo ? ` (до ${w.validTo.slice(0, 10)})` : ""}</span>
            <button type="button" className="btn-quiet min-h-[44px]" onClick={() => void save({ op: "whitelist_remove", id: w.id }, "Удалено")}>Удалить</button></li>
        ))}</ul>
        <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); void save({ op: "whitelist_add", business: r.business, kind: wl.kind, value: wl.value, note: wl.note, ...(wl.from ? { from: new Date(wl.from).toISOString() } : {}), ...(wl.to ? { to: new Date(wl.to).toISOString() } : {}) }, "Добавлено"); }}>
          <label className="sr-only" htmlFor={`wl-kind-${r.business}`}>Что добавить</label>
          <select id={`wl-kind-${r.business}`} className="input min-h-[44px]" value={wl.kind} onChange={(e) => setWl({ ...wl, kind: e.target.value })}>
            <option value="ip">свой IP</option><option value="cidr">подсеть офиса</option><option value="campaign">кампания «не трогать»</option><option value="period">период всплеска</option><option value="referrer">домен партнёра</option>
          </select>
          <label className="sr-only" htmlFor={`wl-val-${r.business}`}>Значение</label>
          <input id={`wl-val-${r.business}`} className="input min-h-[44px] flex-1" placeholder="85.254.10.17 / id кампании / partner.lv" value={wl.value} onChange={(e) => setWl({ ...wl, value: e.target.value })} />
          {wl.kind === "period" && <>
            <label className="sr-only" htmlFor={`wl-from-${r.business}`}>С</label><input id={`wl-from-${r.business}`} type="date" className="input min-h-[44px]" value={wl.from} onChange={(e) => setWl({ ...wl, from: e.target.value })} />
            <label className="sr-only" htmlFor={`wl-to-${r.business}`}>По</label><input id={`wl-to-${r.business}`} type="date" className="input min-h-[44px]" value={wl.to} onChange={(e) => setWl({ ...wl, to: e.target.value })} />
          </>}
          <label className="sr-only" htmlFor={`wl-note-${r.business}`}>Заметка</label>
          <input id={`wl-note-${r.business}`} className="input min-h-[44px]" placeholder="заметка" value={wl.note} onChange={(e) => setWl({ ...wl, note: e.target.value })} />
          <button className="btn-ghost min-h-[44px]" disabled={busy}>Добавить</button>
        </form>
      </section>

      <section className="card space-y-2 p-3 text-sm" aria-label="Уведомления и данные">
        <h3 className="font-semibold">Ночью будить при…</h3>
        <label className="flex min-h-[44px] items-center gap-2"><input type="checkbox" defaultChecked={r.bypass.mkt_alarm} onChange={(e) => void save({ op: "bypass", mkt_alarm: e.target.checked, mkt_autopause: r.bypass.mkt_autopause }, "Сохранено")} /> «Тревоге» (во время калибровки — никогда)</label>
        <label className="flex min-h-[44px] items-center gap-2"><input type="checkbox" defaultChecked={r.bypass.mkt_autopause} onChange={(e) => void save({ op: "bypass", mkt_alarm: r.bypass.mkt_alarm, mkt_autopause: e.target.checked }, "Сохранено")} /> «Автопаузе»</label>
        <h3 className="pt-2 font-semibold">Журнал визитов сайта</h3>
        <p className="text-muted">{r.lia.signed ? `Оценка законного интереса подписана (${r.lia.version}, ${r.lia.signedAt?.slice(0, 10)}): IP хранятся зашифрованными 30 дней.` : "Оценка законного интереса (LIA) не подписана: собираются только метки клика, UTM, путь и время — без IP."}</p>
        <button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={() => void save({ op: "lia", signed: !r.lia.signed, version: r.lia.version || "v1" }, r.lia.signed ? "Сбор IP выключен" : "LIA отмечена подписанной")}>{r.lia.signed ? "Отозвать LIA (перестать собирать IP)" : "LIA подписана юристом — включить сбор IP"}</button>
      </section>
      {dialog}
    </div>
  );
}
