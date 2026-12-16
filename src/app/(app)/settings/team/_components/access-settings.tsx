"use client";
import clsx from "clsx";
import { createContext, useContext } from "react";
import { t } from "@/i18n";
import { SECTION_KEYS } from "@/lib/auth/sections";
import { DAY_KEYS, type Biz, type DayKey, type PresetInfo, type Sections, type ShiftCfg } from "./team-api";

const pick = (on: boolean) => clsx("min-h-[44px] rounded-xl border px-2 text-body font-semibold", on ? "border-primary bg-primary/10 text-ink" : "border-line bg-white text-muted hover:text-ink");

const SECTION_LABEL: Record<string, string> = {
  inbox: "team.menu.inbox", clients: "team.menu.clients", bookings: "team.menu.bookings", tasks: "team.menu.tasks", orders: "team.menu.orders",
  money: "team.menu.money", marketing: "team.menu.marketing", content: "team.menu.content", ads: "team.menu.ads", settings: "team.menu.settings",
};
const dayLabel = (d: DayKey): string => {
  switch (d) {
    case "mon": return t("team.day.mon");
    case "tue": return t("team.day.tue");
    case "wed": return t("team.day.wed");
    case "thu": return t("team.day.thu");
    case "fri": return t("team.day.fri");
    case "sat": return t("team.day.sat");
    case "sun": return t("team.day.sun");
  }
};

/** «Роль — готовый набор прав»: one tap fills the job, businesses, flags and sections; everything stays editable below. */
export function PresetChips({ presets, value, onPick }: { presets: PresetInfo[]; value: string | null; onPick: (p: PresetInfo) => void }) {
  return (
    <fieldset>
      <legend className="label">{t("team.preset.title")}</legend>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {presets.map((p) => <button key={p.id} type="button" aria-pressed={value === p.id} onClick={() => onPick(p)} className={pick(value === p.id)}>{p.label}</button>)}
      </div>
    </fieldset>
  );
}

/** Section toggles. `null` = «по роли»: all sections the role gives. A toggle can only switch a section OFF (or on again), never widen the role. */
export function SectionsFields({ value, onChange, disabled }: { value: Sections; onChange: (v: Sections) => void; disabled?: boolean }) {
  const allow = value ? new Set(value.allow) : new Set<string>(SECTION_KEYS);
  const flip = (k: string) => {
    const next = new Set(allow);
    if (next.has(k)) next.delete(k); else next.add(k);
    const list = SECTION_KEYS.filter((x) => next.has(x));
    onChange(list.length === SECTION_KEYS.length ? null : { allow: list, ...(value?.grant?.length ? { grant: value.grant.filter((g) => next.has(g)) } : {}) });
  };
  return (
    <fieldset disabled={disabled}>
      <legend className="label">{t("team.sections.title")}</legend>
      <div className="flex flex-wrap gap-2">
        {SECTION_KEYS.map((k) => <button key={k} type="button" aria-pressed={allow.has(k)} onClick={() => flip(k)} className={clsx(pick(allow.has(k)), "px-3")}>{t(SECTION_LABEL[k])}</button>)}
      </div>
      <p className="mt-1 text-small text-muted">{t("team.sections.hint")}</p>
    </fieldset>
  );
}

const todayIso = () => new Date().toISOString().slice(0, 10);

/** Hours of the businesses as the server read them (`inbox_routing`): `{ mon: ["09:00","18:00"] | null, … }`. */
export type BizWeeks = Partial<Record<Biz, Partial<Record<DayKey, [string, string] | null>>>>;
export const BizWeeksContext = createContext<BizWeeks | null>(null);

const hm = (v: string) => v.replace(/^0(\d)/, "$1").replace(/:00$/, "");
/** «Пн–Пт 9–18, Сб 10–14» / «каждый день 8–22» from a week of hours. */
export function weekSummary(w: Partial<Record<DayKey, [string, string] | null>>): string {
  const span = (d: DayKey) => { const v = w[d]; return v ? `${hm(v[0])}–${hm(v[1])}` : null; };
  if (DAY_KEYS.every((d) => span(d) && span(d) === span("mon"))) return `${t("team.shift.everyDay")} ${span("mon")}`;
  const parts: string[] = [];
  for (let i = 0; i < DAY_KEYS.length;) {
    const cur = span(DAY_KEYS[i]);
    let j = i;
    while (j + 1 < DAY_KEYS.length && span(DAY_KEYS[j + 1]) === cur) j++;
    if (cur) parts.push(`${dayLabel(DAY_KEYS[i])}${j > i ? `–${dayLabel(DAY_KEYS[j])}` : ""} ${cur}`);
    i = j + 1;
  }
  return parts.join(", ") || t("team.shift.dayOff");
}

/** Working hours: «Как у бизнеса» or own shifts per weekday, plus vacation ranges. */
export function ShiftFields({ value, onChange, businesses }: { value: ShiftCfg; onChange: (v: ShiftCfg) => void; businesses: Biz[] }) {
  const own = value.mode === "own";
  const weeks = useContext(BizWeeksContext);
  const bizHint = weeks
    ? (businesses.length ? businesses : (["homestory"] as Biz[])).filter((b) => weeks[b]).map((b) => `${b === "polar" ? "Polar" : "HomeStory"}: ${weekSummary(weeks[b]!)}.`).join(" ")
    : businesses.length >= 2 ? t("team.shift.bizBoth") : businesses[0] === "polar" ? t("team.shift.bizPolar") : t("team.shift.bizHome");
  const setDay = (d: DayKey, v: [string, string] | null) => onChange({ ...value, week: { ...value.week, [d]: v } });
  return (
    <fieldset>
      <legend className="label">{t("team.shift.title")}</legend>
      <div className="grid grid-cols-2 gap-2">
        <button type="button" aria-pressed={!own} onClick={() => onChange({ ...value, mode: "business" })} className={pick(!own)}>{t("team.shift.asBiz")}</button>
        <button type="button" aria-pressed={own} onClick={() => onChange({ ...value, mode: "own" })} className={pick(own)}>{t("team.shift.own")}</button>
      </div>
      {!own && <p className="mt-1 text-small text-muted">{bizHint}</p>}
      {own && (
        <ul className="mt-2 space-y-1">
          {DAY_KEYS.map((d) => {
            const v = value.week[d] ?? null;
            return (
              <li key={d} className="flex min-h-[44px] items-center gap-2 text-body">
                <span className="w-8 font-semibold">{dayLabel(d)}</span>
                {v ? (
                  <>
                    <input type="time" aria-label={t("team.shift.from")} className="input w-28" value={v[0]} onChange={(e) => e.target.value && setDay(d, [e.target.value, v[1]])} />
                    <span>–</span>
                    <input type="time" aria-label={t("team.shift.to")} className="input w-28" value={v[1]} onChange={(e) => e.target.value && setDay(d, [v[0], e.target.value])} />
                    <button type="button" className="btn-quiet text-small" onClick={() => setDay(d, null)}>{t("team.shift.dayOff")}</button>
                  </>
                ) : <button type="button" className="btn-quiet text-small font-semibold text-primary" onClick={() => setDay(d, ["09:00", "18:00"])}>{t("team.shift.dayOn")}</button>}
              </li>
            );
          })}
          <li className="text-small text-muted">{t("team.shift.nightHint")}</li>
        </ul>
      )}
      <div className="mt-3 space-y-2">
        {value.vacations.map((v, i) => (
          <div key={i} className="flex flex-wrap items-center gap-2">
            <span className="text-body">{t("team.shift.vacation")}</span>
            <input type="date" aria-label={t("team.shift.from")} className="input w-40" value={v.from} onChange={(e) => e.target.value && onChange({ ...value, vacations: value.vacations.map((x, j) => (j === i ? { from: e.target.value, to: x.to < e.target.value ? e.target.value : x.to } : x)) })} />
            <span>–</span>
            <input type="date" aria-label={t("team.shift.to")} min={v.from} className="input w-40" value={v.to} onChange={(e) => e.target.value && onChange({ ...value, vacations: value.vacations.map((x, j) => (j === i ? { ...x, to: e.target.value } : x)) })} />
            <button type="button" className="btn-quiet text-small text-bad-text" onClick={() => onChange({ ...value, vacations: value.vacations.filter((_, j) => j !== i) })}>{t("team.shift.removeVacation")}</button>
          </div>
        ))}
        <button type="button" className="min-h-[44px] text-body font-semibold text-primary hover:underline" onClick={() => onChange({ ...value, vacations: [...value.vacations, { from: todayIso(), to: todayIso() }] })}>{t("team.shift.addVacation")}</button>
        {value.vacations.length > 0 && <p className="text-small text-muted">{t("team.shift.vacationHint")}</p>}
      </div>
    </fieldset>
  );
}
