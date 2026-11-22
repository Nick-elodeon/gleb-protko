"use client";
import { t } from "@/i18n";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/components/ui";
import { useToast } from "@/components/ui/toast";
import { api, errorMessage } from "@/lib/api-client";
import { parseMoney } from "@/lib/money";

type Res = { key: string; name: string; capacity: number };
type Svc = { key: string; name: string; resourceKey: string; durationMin: number; price: number | null };
type Pt = { key: string; title: string; sessions: number; validDays: number; price: number | null };
type Hours = Record<"mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun", [string, string] | null>;
export type ScheduleData = {
  resources: Res[]; hours: Hours; services: Svc[]; passTypes: Pt[]; noShowPolicy: { createTask: boolean; prepayRequired: boolean };
  confirmText: string; hoursConfirmed: boolean;
};

const DAYS: [keyof Hours, string][] = [["mon", "Понедельник"], ["tue", "Вторник"], ["wed", "Среда"], ["thu", "Четверг"], ["fri", "Пятница"], ["sat", "Суббота"], ["sun", "Воскресенье"]];
const rid = () => `k${Math.random().toString(36).slice(2, 8)}`;
const maskTime = (raw: string) => { const d = raw.replace(/\D/g, "").slice(0, 4); return d.length <= 2 ? d : `${d.slice(0, 2)}:${d.slice(2)}`; };
const priceStr = (p: number | null) => (p === null ? "" : String(p).replace(".", ","));
const toPrice = (s: string): number | null | "bad" => { if (!s.trim()) return null; const c = parseMoney(s); return c === null || c < 0 ? "bad" : c / 100; };

export function ScheduleForm({ initial, canEdit }: { initial: ScheduleData; canEdit: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [resources, setResources] = useState(initial.resources);
  const [hours, setHours] = useState(initial.hours);
  const [services, setServices] = useState(initial.services.map((s) => ({ ...s, priceText: priceStr(s.price) })));
  const [types, setTypes] = useState(initial.passTypes.map((t) => ({ ...t, priceText: priceStr(t.price) })));
  const [policy, setPolicy] = useState(initial.noShowPolicy);
  const [text, setText] = useState(initial.confirmText);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setErr(null);
    const svcs: Svc[] = [], pts: Pt[] = [];
    for (const s of services) { const p = toPrice(s.priceText); if (p === "bad") { setErr(`Цена услуги «${s.name || "без названия"}» указана неверно: введите число, например 25 или 25,50.`); return; } svcs.push({ key: s.key, name: s.name, resourceKey: s.resourceKey, durationMin: Number(s.durationMin) || 0, price: p }); }
    for (const t of types) { const p = toPrice(t.priceText); if (p === "bad") { setErr(`Цена пакета «${t.title || "без названия"}» указана неверно: введите число, например 180.`); return; } pts.push({ key: t.key, title: t.title, sessions: Number(t.sessions) || 0, validDays: Number(t.validDays) || 0, price: p }); }
    for (const [k, h] of Object.entries(hours)) {
      if (h && (!/^([01]\d|2[0-3]):[0-5]\d$/.test(h[0]) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(h[1]))) { setErr(`Часы работы (${DAYS.find((d) => d[0] === k)?.[1]}): время в формате ЧЧ:ММ, например 08:00.`); return; }
    }
    setBusy(true);
    try {
      await api("/api/bookings/schedule", { method: "POST", body: { resources, hours, services: svcs, passTypes: pts, noShowPolicy: policy, confirmText: text, hoursConfirmed: true } });
      toast.ok("Расписание сохранено");
      router.refresh();
    } catch (e2) { setErr(errorMessage(e2)); } finally { setBusy(false); }
  }

  const fs = !canEdit;
  return (
    <form onSubmit={save} className="space-y-6 pb-24 lg:pb-0" noValidate>
      {!canEdit && <p className="rounded-lg border border-warn/30 bg-warn/[0.06] px-3 py-2 text-sm text-ink-2">Расписание меняет только владелец. Вы можете его просматривать.</p>}
      <fieldset disabled={fs} className="space-y-6">
        <section className="card p-4 sm:p-5">
          <h2 className="h2">Ресурсы и вместимость</h2>
          <p className="sub mb-3">Сколько гостей одновременно. Если больше, форма предупредит, но не запретит.</p>
          <div className="space-y-2">
            {resources.map((r, i) => (
              <div key={r.key} className="grid grid-cols-[1fr_88px_40px] items-center gap-2">
                <input className="input" aria-label="Название ресурса" maxLength={60} value={r.name} onChange={(e) => setResources(resources.map((x, j) => j === i ? { ...x, name: e.target.value } : x))} />
                <input className="input num" aria-label={`Вместимость: ${r.name}`} inputMode="numeric" value={r.capacity} onChange={(e) => setResources(resources.map((x, j) => j === i ? { ...x, capacity: Number(e.target.value.replace(/\D/g, "")) || 0 } : x))} />
                <button type="button" className="btn-quiet px-0" aria-label={`Удалить ресурс ${r.name}`} disabled={resources.length < 2} onClick={() => { if (services.some((s) => s.resourceKey === r.key)) { setErr(`К ресурсу «${r.name}» привязаны услуги. Сначала измените у них ресурс.`); return; } setResources(resources.filter((_, j) => j !== i)); }}><Icon name="x" className="h-4 w-4" /></button>
              </div>
            ))}
          </div>
          <button type="button" className="mt-3 text-sm font-semibold text-primary" onClick={() => setResources([...resources, { key: rid(), name: "", capacity: 1 }])}>+ Добавить ресурс</button>
        </section>

        <section className="card p-4 sm:p-5">
          <h2 className="h2">Часы работы</h2>
          <p className="sub mb-3">Время по Риге, 24 часа. Запись вне часов возможна, но форма предупредит.</p>
          <div className="space-y-2">
            {DAYS.map(([k, label]) => {
              const h = hours[k];
              return (
                <div key={k} className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 sm:grid-cols-[150px_auto_1fr]">
                  <label className="flex min-h-[40px] items-center gap-2 text-sm font-medium"><input type="checkbox" checked={!!h} onChange={(e) => setHours({ ...hours, [k]: e.target.checked ? ["08:00", "22:00"] : null })} />{label}</label>
                  {h ? (
                    <div className="flex items-center gap-1.5">
                      <input className="input num w-[76px] text-center" aria-label={`${label}: открытие`} inputMode="numeric" maxLength={5} value={h[0]} onChange={(e) => setHours({ ...hours, [k]: [maskTime(e.target.value), h[1]] })} />
                      <span className="text-muted">—</span>
                      <input className="input num w-[76px] text-center" aria-label={`${label}: закрытие`} inputMode="numeric" maxLength={5} value={h[1]} onChange={(e) => setHours({ ...hours, [k]: [h[0], maskTime(e.target.value)] })} />
                    </div>
                  ) : <span className="text-sm text-muted">выходной</span>}
                </div>
              );
            })}
          </div>
          {!initial.hoursConfirmed && <p className="mt-4 rounded-lg bg-stone px-3 py-2.5 text-sm text-muted">Проверьте значения и нажмите «Сохранить расписание»: после этого напоминание исчезнет.</p>}
        </section>

        <section className="card p-4 sm:p-5">
          <h2 className="h2">Услуги</h2>
          <p className="sub mb-3">Длительность задаёт время окончания, цена подставляется в оплату.</p>
          {services.length > 0 && services.every((s) => toPrice(s.priceText) === null) && <p role="status" className="mb-3 rounded-xl border border-warn/30 bg-warn/[0.06] px-3 py-2 text-sm text-ink-2">{t("bookings.schedule.noPrices")}</p>}
          <div className="space-y-3">
            {services.map((s, i) => (
              <div key={s.key} className="relative grid grid-cols-2 gap-2 rounded-xl border border-line p-3 sm:grid-cols-[1.4fr_1fr_90px_90px_40px] sm:border-0 sm:p-0">
                <input className="input col-span-2 max-sm:pr-12 sm:col-span-1" aria-label="Название услуги" placeholder="Название" maxLength={80} value={s.name} onChange={(e) => setServices(services.map((x, j) => j === i ? { ...x, name: e.target.value } : x))} />
                <select className="input col-span-2 sm:col-span-1" aria-label={`Ресурс услуги ${s.name}`} value={s.resourceKey} onChange={(e) => setServices(services.map((x, j) => j === i ? { ...x, resourceKey: e.target.value } : x))}>
                  {resources.map((r) => <option key={r.key} value={r.key}>{r.name || "(без названия)"}</option>)}
                </select>
                <div className="relative"><input className="input num pr-9" aria-label={`Длительность, мин: ${s.name}`} inputMode="numeric" value={s.durationMin} onChange={(e) => setServices(services.map((x, j) => j === i ? { ...x, durationMin: Number(e.target.value.replace(/\D/g, "")) || 0 } : x))} /><span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-muted">мин</span></div>
                <div className="relative"><input className="input num pr-6" aria-label={`Цена, €: ${s.name}`} inputMode="decimal" placeholder="цена" value={s.priceText} onChange={(e) => setServices(services.map((x, j) => j === i ? { ...x, priceText: e.target.value } : x))} /><span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-muted">€</span></div>
                <button type="button" className="btn-quiet px-0 max-sm:absolute max-sm:right-1 max-sm:top-1 max-sm:min-h-[40px] max-sm:min-w-[40px] sm:col-span-1" aria-label={`Удалить услугу ${s.name}`} disabled={services.length < 2} onClick={() => setServices(services.filter((_, j) => j !== i))}><Icon name="x" className="h-4 w-4" /></button>
              </div>
            ))}
          </div>
          <button type="button" className="mt-3 text-sm font-semibold text-primary" onClick={() => setServices([...services, { key: rid(), name: "", resourceKey: resources[0]?.key ?? "", durationMin: 60, price: null, priceText: "" }])}>+ Добавить услугу</button>
        </section>

        <section className="card p-4 sm:p-5">
          <h2 className="h2">Типы абонементов</h2>
          <p className="sub mb-3">Шаблоны для кнопки «Продать абонемент». Цена может быть пустой: её введут при продаже.</p>
          <div className="space-y-3">
            {types.map((t, i) => (
              <div key={t.key} className="relative grid grid-cols-3 gap-2 rounded-xl border border-line p-3 sm:grid-cols-[1.4fr_90px_100px_90px_40px] sm:border-0 sm:p-0">
                <input className="input col-span-3 max-sm:pr-12 sm:col-span-1" aria-label="Название пакета" placeholder="Название" maxLength={80} value={t.title} onChange={(e) => setTypes(types.map((x, j) => j === i ? { ...x, title: e.target.value } : x))} />
                <div className="relative"><input className="input num pr-10" aria-label={`Сеансов: ${t.title}`} inputMode="numeric" value={t.sessions} onChange={(e) => setTypes(types.map((x, j) => j === i ? { ...x, sessions: Number(e.target.value.replace(/\D/g, "")) || 0 } : x))} /><span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted">сеанс.</span></div>
                <div className="relative"><input className="input num pr-8" aria-label={`Срок, дней: ${t.title}`} inputMode="numeric" value={t.validDays} onChange={(e) => setTypes(types.map((x, j) => j === i ? { ...x, validDays: Number(e.target.value.replace(/\D/g, "")) || 0 } : x))} /><span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted">дней</span></div>
                <div className="relative"><input className="input num pr-6" aria-label={`Цена, €: ${t.title}`} inputMode="decimal" placeholder="цена" value={t.priceText} onChange={(e) => setTypes(types.map((x, j) => j === i ? { ...x, priceText: e.target.value } : x))} /><span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-muted">€</span></div>
                <button type="button" className="btn-quiet px-0 max-sm:absolute max-sm:right-1 max-sm:top-1 max-sm:min-h-[40px] max-sm:min-w-[40px]" aria-label={`Удалить пакет ${t.title}`} onClick={() => setTypes(types.filter((_, j) => j !== i))}><Icon name="x" className="h-4 w-4" /></button>
              </div>
            ))}
          </div>
          <button type="button" className="mt-3 text-sm font-semibold text-primary" onClick={() => setTypes([...types, { key: rid(), title: "", sessions: 10, validDays: 90, price: null, priceText: "" }])}>+ Добавить тип пакета</button>
        </section>

        <section className="card space-y-3 p-4 sm:p-5">
          <h2 className="h2">Если гость не пришёл</h2>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5" checked={policy.createTask} onChange={(e) => setPolicy({ ...policy, createTask: e.target.checked })} /><span>После «Не пришёл» создавать задачу «написать гостю»</span></label>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5" checked={policy.prepayRequired} onChange={(e) => setPolicy({ ...policy, prepayRequired: e.target.checked })} /><span>Показывать бейдж «Предоплата» у гостей, которые уже пропускали записи</span></label>
        </section>

        <section className="card p-4 sm:p-5">
          <h2 className="h2">Текст подтверждения записи</h2>
          <p className="sub mb-3">Подставляется в задачу «Отправить подтверждение» после каждой записи. Переменные: {"{имя}"}, {"{услуга}"}, {"{дата}"}, {"{время}"}, {"{адрес}"}.</p>
          <textarea className="input" rows={5} maxLength={1500} aria-label="Текст подтверждения" value={text} onChange={(e) => setText(e.target.value)} />
        </section>
      </fieldset>

      {err && <p role="alert" className="rounded-lg border border-bad/30 bg-bad/5 px-3 py-2 text-sm font-semibold text-bad-text">{err}</p>}
      {canEdit && <div className="sticky bottom-[72px] z-20 -mx-1 flex justify-end border-t border-line bg-white/95 px-1 py-3 shadow-[0_-4px_12px_rgba(0,0,0,.05)] backdrop-blur lg:bottom-0"><button type="submit" disabled={busy} className="btn-primary min-h-[44px] w-full sm:w-auto sm:min-w-[200px]">{busy ? "Сохраняю…" : "Сохранить расписание"}</button></div>}
    </form>
  );
}
