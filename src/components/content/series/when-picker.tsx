"use client";
/**
 * «Когда выйдет» (stage 2, Metricool / Publer pattern): Один раз · Несколько дат · Повторять, in the publish dialog of a carousel and in the
 * schedule block of a photo / story / Reels post, and in the calendar «Повторить на другие дни…». The dates are made by the same pure rule the
 * server uses (`lib/content/series/rule.ts`), so the count on the button is the count of posts that will exist.
 */
import { useMemo, useState } from "react";
import clsx from "clsx";
import { t as tl } from "@/i18n";
import { DateTimeField } from "@/components/ui/date-time-field";
import { SCHEDULE_MIN_LEAD_MIN, SCHEDULE_MIN_LEAD_MS } from "@/lib/content/schedule-min";
import {
  addDaysYmd, expandSeries, instantToWall, isoWeekday, seriesProblem, wallToInstant, SERIES_MAX_DAYS,
  type SeriesFreq, type SeriesSpec,
} from "@/lib/content/series/rule";
import { dayShort, seriesSummary, weekdayShort } from "./series-text";

export type WhenMode = "once" | "dates" | "repeat";
export type StickerState = { on: boolean; link: string; note: string };
export type WhenPlan = {
  mode: WhenMode;
  /** «Один раз»: the moment (ISO). */
  when: string | null;
  freq: SeriesFreq; every2: boolean; byWeekday: number[]; time: string; start: string; until: string;
  dates: string[]; times: Record<string, string>; exdates: string[];
  sticker: StickerState;
};

/** One minimum lead for every screen and the server (`schedule-min.ts`, 10 min). */
const MIN_LEAD_MS = SCHEDULE_MIN_LEAD_MS;
const PROBLEM: Record<NonNullable<ReturnType<typeof seriesProblem>>, () => string> = {
  noDates: () => tl("series.problem.noDates"), badDate: () => tl("series.problem.badDate"), badTime: () => tl("series.problem.badTime"),
  untilBeforeStart: () => tl("series.problem.untilBeforeStart"), tooLong: () => tl("series.problem.tooLong"), tooMany: () => tl("series.problem.tooMany"),
  noWeekdays: () => tl("series.problem.noWeekdays"), badInterval: () => tl("series.problem.badInterval"),
};
const tomorrowAt8 = () => wallToInstant(addDaysYmd(instantToWall(new Date()).date, 1), "08:00").toISOString();

/** The starting plan: the post's planned moment (or tomorrow 08:00); «Повторять» every week on its weekday until four weeks later. */
export function initialPlan(when: string | null, sticker?: { link?: string; note?: string } | null): WhenPlan {
  const base = when && Date.parse(when) > Date.now() ? when : null;
  const first = instantToWall(new Date(base ?? tomorrowAt8()));
  return {
    mode: "once", when: base, freq: "weekly", every2: false, byWeekday: [isoWeekday(first.date)], time: base ? first.time : "08:00",
    start: first.date, until: addDaysYmd(first.date, 28), dates: [], times: {}, exdates: [],
    sticker: { on: !!sticker, link: sticker?.link ?? "", note: sticker?.note ?? "" },
  };
}

/** The series the plan describes, or null for «Один раз». */
export function planSpec(p: WhenPlan): SeriesSpec | null {
  if (p.mode === "once") return null;
  if (p.mode === "dates") return { mode: "dates", dates: p.dates, time: p.time, times: p.times, exdates: p.exdates };
  return { mode: "rule", rule: { freq: p.freq, interval: p.freq === "weekdays" ? 1 : p.every2 ? 2 : 1, byWeekday: p.freq === "weekly" ? p.byWeekday : [], time: p.time, startDate: p.start, untilDate: p.until }, exdates: p.exdates };
}

/** How many posts the plan makes, and what is wrong (a text) when it cannot be confirmed. */
export function planCheck(p: WhenPlan, now = Date.now()): { n: number; problem: string | null; first: Date | null } {
  if (p.mode === "once") {
    if (!p.when) return { n: 0, problem: null, first: null };
    return { n: 1, problem: Date.parse(p.when) < now + MIN_LEAD_MS ? tl("content.editor.vybertiteVremyaPozzhe") : null, first: new Date(p.when) };
  }
  const spec = planSpec(p)!;
  const bad = seriesProblem(spec);
  if (bad) return { n: 0, problem: PROBLEM[bad](), first: null };
  const all = expandSeries(spec);
  if (!all.length) return { n: 0, problem: tl("series.problem.noDates"), first: null };
  const first = wallToInstant(all[0].date, all[0].time);
  return { n: all.length, problem: first.getTime() < now + MIN_LEAD_MS ? tl("series.problem.past", { min: SCHEDULE_MIN_LEAD_MIN }) : null, first };
}

/** Confirm button words: «Одобрить и запланировать» / «… 9 публикаций». */
export const confirmLabel = (n: number) => (n > 1 ? tl("series.go.many", { n }) : tl("series.go.one"));

/** The sticker part of the request (null = an ordinary story). */
export const stickerOf = (s: StickerState) => (s.on ? { ...(s.link.trim() ? { link: s.link.trim() } : {}), ...(s.note.trim() ? { note: s.note.trim() } : {}) } : null);

function Segmented<T extends string>({ value, options, onChange, label, disabled }: { value: T; options: { v: T; label: string }[]; onChange: (v: T) => void; label: string; disabled?: boolean }) {
  return (
    <div className="inline-flex flex-wrap rounded-xl border border-line bg-stone-2 p-1" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.v} type="button" role="radio" aria-checked={value === o.v} disabled={disabled} onClick={() => onChange(o.v)}
          className={clsx("min-h-[40px] rounded-lg px-3 text-sm font-semibold disabled:opacity-40", value === o.v ? "bg-white text-ink shadow-sm" : "text-muted")}>{o.label}</button>
      ))}
    </div>
  );
}

/** A small month calendar where days are ticked on and off (past days are closed). */
function MultiMonth({ picked, onToggle, today }: { picked: readonly string[]; onToggle: (ymd: string) => void; today: string }) {
  const [month, setMonth] = useState(() => `${(picked[0] ?? today).slice(0, 7)}-01`);
  const shift = (n: number) => { const d = new Date(`${month}T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); setMonth(d.toISOString().slice(0, 7) + "-01"); };
  const first = month;
  const lead = isoWeekday(first) - 1;
  const daysIn = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).getUTCDate();
  const cells = [...Array.from({ length: lead }, () => null), ...Array.from({ length: daysIn }, (_, i) => addDaysYmd(first, i))];
  const title = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}T12:00:00Z`));
  const set = new Set(picked);
  return (
    <div className="w-full max-w-[320px] rounded-xl border border-line p-2" data-testid="series-month">
      <div className="mb-1 flex items-center justify-between">
        <button type="button" className="btn-ghost min-h-[36px] px-2" aria-label={tl("series.cal.prev")} onClick={() => shift(-1)}>‹</button>
        <span className="text-sm font-semibold capitalize">{title}</span>
        <button type="button" className="btn-ghost min-h-[36px] px-2" aria-label={tl("series.cal.next")} onClick={() => shift(1)}>›</button>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center text-xs">
        {[1, 2, 3, 4, 5, 6, 7].map((d) => <span key={d} className="text-muted" aria-hidden>{weekdayShort(d)}</span>)}
        {cells.map((d, i) => d ? (
          <button key={d} type="button" aria-pressed={set.has(d)} disabled={d < today} onClick={() => onToggle(d)} aria-label={dayShort(d)}
            className={clsx("min-h-[36px] rounded-lg text-sm disabled:opacity-30", set.has(d) ? "bg-primary font-bold text-white" : "hover:bg-stone-2")}>{+d.slice(8)}</button>
        ) : <span key={`x${i}`} />)}
      </div>
    </div>
  );
}

/**
 * The picker. `allowSeries` false (a post that already is one of a series) shows only «Один раз».
 * `story` shows the sticker switch (owner 13.12: stickers / links / polls / music → a Telegram reminder instead of the API).
 */
export function WhenPicker({ plan, setPlan, allowSeries = true, story = false, disabled, modes = ["once", "dates", "repeat"] }: {
  plan: WhenPlan; setPlan: (fn: (p: WhenPlan) => WhenPlan) => void; allowSeries?: boolean; story?: boolean; disabled?: boolean;
  /** Which choices the segmented control offers (the calendar «Повторить» has no «Один раз»). */
  modes?: WhenMode[];
}) {
  const [showDates, setShowDates] = useState(false);
  const today = instantToWall(new Date()).date;
  const set = (patch: Partial<WhenPlan>) => setPlan((p) => ({ ...p, ...patch }));
  const spec = planSpec(plan);
  // every day the rule makes, removed ones included (so a removed day can be put back)
  const listed = useMemo(() => (spec ? expandSeries({ ...spec, exdates: [] } as SeriesSpec) : []), [spec]);
  const check = planCheck(plan);
  const shownDates = listed.map((o) => o.date).filter((d) => !plan.exdates.includes(d));
  const toggleDate = (d: string) => set({ dates: plan.dates.includes(d) ? plan.dates.filter((x) => x !== d) : [...plan.dates, d].sort() });
  const changeMode = (mode: WhenMode) => setPlan((p) => {
    if (mode === "once" || !p.when) return { ...p, mode };
    // the picked moment becomes the first day and the time of the series
    const w = instantToWall(new Date(p.when));
    return { ...p, mode, start: w.date, time: w.time, byWeekday: p.mode === "once" ? [isoWeekday(w.date)] : p.byWeekday, until: p.until < w.date ? addDaysYmd(w.date, 28) : p.until, dates: p.dates.length ? p.dates : [w.date] };
  });

  return (
    <div className="space-y-3" data-testid="when-picker">
      <div>
        <span className="label" id="when-mode">{tl("series.mode.label")}</span>
        {allowSeries
          ? <Segmented label={tl("series.mode.label")} value={plan.mode} disabled={disabled} onChange={changeMode}
              options={([{ v: "once", label: tl("series.mode.once") }, { v: "dates", label: tl("series.mode.dates") }, { v: "repeat", label: tl("series.mode.repeat") }] as { v: WhenMode; label: string }[]).filter((o) => modes.includes(o.v))} />
          : null}
      </div>

      {plan.mode === "once" && <DateTimeField value={plan.when} onChange={(when) => set({ when })} hint={false} disabled={disabled} className="w-full" />}

      {plan.mode === "repeat" && (
        <div className="space-y-3">
          <div>
            <span className="label">{tl("series.freq.label")}</span>
            <Segmented label={tl("series.freq.label")} value={plan.freq} disabled={disabled} onChange={(freq) => set({ freq })}
              options={[{ v: "weekly", label: tl("series.freq.weekly") }, { v: "daily", label: tl("series.freq.daily") }, { v: "weekdays", label: tl("series.freq.weekdays") }]} />
            {plan.freq !== "weekdays" && (
              <label className="mt-2 flex items-center gap-2 text-sm">
                <input type="checkbox" className="h-4 w-4" checked={plan.every2} disabled={disabled} onChange={(e) => set({ every2: e.target.checked })} />
                {plan.freq === "weekly" ? tl("series.every2.weekly") : tl("series.every2.daily")}
              </label>
            )}
          </div>
          {plan.freq === "weekly" && (
            <div>
              <span className="label" id="series-days">{tl("series.days.label")}</span>
              <div className="flex flex-wrap gap-1.5" role="group" aria-labelledby="series-days">
                {[1, 2, 3, 4, 5, 6, 7].map((d) => {
                  const on = plan.byWeekday.includes(d);
                  return <button key={d} type="button" aria-pressed={on} disabled={disabled} data-testid={`series-day-${d}`}
                    onClick={() => set({ byWeekday: on ? plan.byWeekday.filter((x) => x !== d) : [...plan.byWeekday, d].sort() })}
                    className={clsx("min-h-[40px] min-w-[44px] rounded-full border px-3 text-sm font-semibold", on ? "border-primary bg-primary text-white" : "border-line text-ink")}>{weekdayShort(d)}</button>;
                })}
              </div>
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block text-sm"><span className="label">{tl("series.start")}</span>
              <input type="date" className="input" value={plan.start} min={today} disabled={disabled} onChange={(e) => e.target.value && set({ start: e.target.value, ...(plan.until < e.target.value ? { until: addDaysYmd(e.target.value, 28) } : {}) })} /></label>
            <label className="block text-sm"><span className="label">{tl("series.time")}</span>
              <input type="time" className="input" value={plan.time} disabled={disabled} onChange={(e) => e.target.value && set({ time: e.target.value })} /></label>
            <label className="block text-sm"><span className="label">{tl("series.until")}</span>
              <input type="date" className="input" required value={plan.until} min={plan.start} max={addDaysYmd(plan.start, SERIES_MAX_DAYS)} disabled={disabled} onChange={(e) => e.target.value && set({ until: e.target.value })} />
              <span className="mt-1 block text-xs text-muted">{tl("series.until.hint")}</span></label>
          </div>
        </div>
      )}

      {plan.mode === "dates" && (
        <div className="flex flex-wrap items-start gap-3">
          <MultiMonth picked={plan.dates} onToggle={toggleDate} today={today} />
          <div className="min-w-[160px] flex-1 space-y-2">
            <label className="block text-sm"><span className="label">{tl("series.time")}</span>
              <input type="time" className="input" value={plan.time} disabled={disabled} onChange={(e) => e.target.value && set({ time: e.target.value })} /></label>
            <p className="text-xs text-muted">{tl("series.dates.pick")}</p>
          </div>
        </div>
      )}

      {spec && check.n > 0 && (
        <p className="rounded-xl bg-stone-2 px-3 py-2 text-sm font-semibold" role="status" data-testid="series-summary">{seriesSummary(spec, check.n, shownDates)}</p>
      )}
      {check.problem && <p className="text-sm text-bad-text" role="alert">{check.problem}</p>}

      {spec && listed.length > 0 && (
        <div>
          <button type="button" className="text-sm font-bold text-primary" aria-expanded={showDates} onClick={() => setShowDates((x) => !x)} data-testid="series-show-dates">
            {showDates ? tl("series.hide") : tl("series.show", { n: check.n })}
          </button>
          {showDates && (
            <ul className="mt-2 max-h-64 space-y-1 overflow-y-auto pr-1" data-testid="series-dates">
              {listed.map((o) => {
                const gone = plan.exdates.includes(o.date);
                return (
                  <li key={o.date} className={clsx("flex min-h-[40px] items-center gap-2 rounded-lg border border-line px-2 text-sm", gone && "opacity-50")}>
                    <span className="num flex-1">{weekdayShort(isoWeekday(o.date))}, {dayShort(o.date)}{gone ? ` · ${tl("series.removed")}` : ""}</span>
                    {plan.mode === "dates" && !gone
                      ? <input type="time" className="input num w-[110px] py-1" aria-label={tl("series.dates.timeFor", { date: dayShort(o.date) })} value={plan.times[o.date] ?? plan.time}
                          onChange={(e) => e.target.value && set({ times: { ...plan.times, [o.date]: e.target.value } })} />
                      : <span className="num text-muted">{o.time}</span>}
                    {gone
                      ? <button type="button" className="btn-ghost min-h-[36px] px-2 text-xs" onClick={() => set({ exdates: plan.exdates.filter((x) => x !== o.date) })}>{tl("series.restore")}</button>
                      : <button type="button" className="btn-ghost min-h-[36px] px-2" aria-label={tl("series.remove", { date: dayShort(o.date) })}
                          onClick={() => plan.mode === "dates" ? toggleDate(o.date) : set({ exdates: [...plan.exdates, o.date] })}>×</button>}
                  </li>
                );
              })}
            </ul>
          )}
          <p className="mt-2 text-xs text-muted">{tl("series.window")}</p>
        </div>
      )}

      {story && (
        <div className="space-y-2 rounded-xl border border-line p-3" data-testid="story-sticker">
          <label className="flex items-start gap-2 text-sm font-semibold">
            <input type="checkbox" className="mt-0.5 h-5 w-5" checked={plan.sticker.on} disabled={disabled} onChange={(e) => set({ sticker: { ...plan.sticker, on: e.target.checked } })} />
            {tl("series.sticker.toggle")}
          </label>
          {plan.sticker.on && (
            <>
              <p className="text-xs text-muted">{tl("series.sticker.hint")}</p>
              <label className="block text-sm"><span className="label">{tl("series.sticker.link")}</span>
                <input type="url" className="input" placeholder="https://" value={plan.sticker.link} maxLength={500} disabled={disabled} onChange={(e) => set({ sticker: { ...plan.sticker, link: e.target.value } })} /></label>
              <label className="block text-sm"><span className="label">{tl("series.sticker.note")}</span>
                <input type="text" className="input" placeholder={tl("series.sticker.notePh")} value={plan.sticker.note} maxLength={500} disabled={disabled} onChange={(e) => set({ sticker: { ...plan.sticker, note: e.target.value } })} /></label>
            </>
          )}
        </div>
      )}
    </div>
  );
}
