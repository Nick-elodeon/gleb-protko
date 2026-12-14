"use client";
/**
 * «Когда выйдет» (stage 2, Metricool / Publer pattern): Один раз · Несколько дат · Повторять, in the publish dialog of a carousel and in the
 * schedule block of a photo / story / Reels post, and in the calendar «Повторить на другие дни…». The dates are made by the same pure rule the
 * server uses (`lib/content/series/rule.ts`), so the count on the button is the count of posts that will exist.
 */
import { useMemo, useState } from "react";
import clsx from "clsx";
import { t as tl } from "@/i18n";
import { DateTimeField, DateField, TimeField } from "@/components/ui/date-time-field";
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
  /** «Повторять → Показать даты»: a day of the rule moved to another day (old → new). With any shift the series is sent as its list of dates. */
  shifts: Record<string, string>;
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
/** «Повторять → До» by default: four weeks after the first date. */
export const UNTIL_DEFAULT_DAYS = 28;

/**
 * The first date of «Повторять»: the nearest day from today that the rule takes (a picked weekday, a weekday for «По будням», any day for
 * «Каждый день») whose moment at `time` is still at least the minimum lead ahead. Choosing «пн» moves the first date to the next Monday.
 */
export function nearestStart(freq: SeriesFreq, byWeekday: readonly number[], time: string, now = Date.now(), fromDate?: string): string {
  const today = instantToWall(new Date(now)).date;
  const from = fromDate && fromDate > today ? fromDate : today;
  for (let i = 0; i < 21; i++) {
    const d = addDaysYmd(from, i);
    const wd = isoWeekday(d);
    const fits = freq === "daily" || (freq === "weekdays" ? wd <= 5 : byWeekday.includes(wd));
    if (fits && wallToInstant(d, /^\d{2}:\d{2}$/.test(time) ? time : "00:00").getTime() >= now + MIN_LEAD_MS) return d;
  }
  return addDaysYmd(today, 1);
}

/**
 * The starting plan. «Один раз» stands on the post's own planned moment when it is still ahead, else on the brand's nearest free time
 * (`slotAt`, the same rule as «В ближайшее свободное время»), else tomorrow 08:00 — the person sees a ready moment, never an empty field.
 * «Повторять»: every week on that weekday, until four weeks later.
 */
export function initialPlan(when: string | null, sticker?: { link?: string; note?: string } | null, slotAt?: string | null, now = Date.now()): WhenPlan {
  const ahead = (x: string | null | undefined) => (x && Date.parse(x) >= now + MIN_LEAD_MS ? x : null);
  const base = ahead(when) ?? ahead(slotAt) ?? tomorrowAt8();
  const first = instantToWall(new Date(base));
  return {
    mode: "once", when: base, freq: "weekly", every2: false, byWeekday: [isoWeekday(first.date)], time: first.time,
    start: first.date, until: addDaysYmd(first.date, UNTIL_DEFAULT_DAYS), dates: [], times: {}, exdates: [], shifts: {},
    // round 4: the sticker box starts OFF; only a story that already has a sticker (a link or a note) opens with it on
    sticker: { on: !!(sticker?.link?.trim() || sticker?.note?.trim()), link: sticker?.link ?? "", note: sticker?.note ?? "" },
  };
}

/**
 * A weekday chip / frequency change: the first date goes to the nearest day the rule takes. Round 4: «До» stays as it is (a weekday never
 * resets it); only a «До» that would fall before the new first date moves to four weeks after it.
 */
export function withRule(p: WhenPlan, patch: Partial<Pick<WhenPlan, "freq" | "byWeekday" | "time">>, now = Date.now(), fromDate?: string): WhenPlan {
  const next = { ...p, ...patch, shifts: {}, exdates: [] };
  if (next.freq === "weekly" && !next.byWeekday.length) return next;
  const start = nearestStart(next.freq, next.byWeekday, next.time, now, fromDate);
  return { ...next, start, until: p.until < start ? addDaysYmd(start, UNTIL_DEFAULT_DAYS) : p.until };
}

/** «пт 18 дек, 18:00» — the moment on the confirm button. */
export function momentLabel(at: Date | string): string {
  const w = instantToWall(new Date(at));
  return `${weekdayShort(isoWeekday(w.date))} ${dayShort(w.date)}, ${w.time}`;
}

/** The rule alone (no shifted days): what «Повторять» lists. */
function ruleSpec(p: WhenPlan): SeriesSpec {
  return { mode: "rule", rule: { freq: p.freq, interval: p.freq === "weekdays" ? 1 : p.every2 ? 2 : 1, byWeekday: p.freq === "weekly" ? p.byWeekday : [], time: p.time, startDate: p.start, untilDate: p.until }, exdates: p.exdates };
}

/** The series the plan describes, or null for «Один раз». */
export function planSpec(p: WhenPlan): SeriesSpec | null {
  if (p.mode === "once") return null;
  if (p.mode === "dates") return { mode: "dates", dates: p.dates, time: p.time, times: p.times, exdates: p.exdates };
  const rule = ruleSpec(p);
  if (!Object.keys(p.shifts).length) return rule;
  // a moved day: the series goes as its list of dates (each still its own post), the moved one on its new day
  const dates = expandSeries(rule).map((o) => p.shifts[o.date] ?? o.date);
  return { mode: "dates", dates: [...new Set(dates)].sort(), time: p.time, times: {}, exdates: [] };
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

/** Confirm button words: «Одобрить и запланировать на пт 18 дек, 18:00» / «Одобрить и запланировать 9 публикаций с пт 18 дек, 18:00». */
export const confirmLabel = (n: number, first?: Date | null) => {
  if (!first) return n > 1 ? tl("series.go.many", { n }) : tl("series.go.one");
  return n > 1 ? tl("series.go.manyFrom", { n, when: momentLabel(first) }) : tl("series.go.oneAt", { when: momentLabel(first) });
};

/**
 * «Пост выйдет сам в Instagram и Facebook в это время» — from the channels the post really goes to (`instagram`, `manual:facebook`, …).
 * Round 3: a story with a sticker never goes to Instagram by itself (posts.ts `stickerChannels`): «В это время пришлём сторис в Telegram —
 * добавьте стикер и выложите», and the other networks (Facebook) keep their own line.
 */
export function channelsNote(channels: readonly string[], opts: { sticker?: boolean } = {}): string {
  const name = (n: string) => (n === "facebook" ? "Facebook" : n === "threads" ? "Threads" : "Instagram");
  const join = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} ${tl("series.and")} ${xs[xs.length - 1]}`);
  const net = (c: string) => (c.startsWith("manual:") ? c.slice(7) : c);
  const viaTelegram = !!opts.sticker && channels.some((c) => net(c) === "instagram");
  const rest = viaTelegram ? channels.filter((c) => net(c) !== "instagram") : channels;
  const auto = [...new Set(rest.filter((c) => !c.startsWith("manual:")).map(name))];
  const manual = [...new Set(rest.filter((c) => c.startsWith("manual:")).map((c) => name(c.slice(7))))];
  // round 6: with a sticker each network gets its own short line — «Instagram: пришлём в Telegram… Facebook: выйдет сам.» — never
  // «Пост выйдет сам в Facebook» right after the Telegram sentence (read as if the whole story went by itself)
  if (viaTelegram) {
    const lines = [tl("series.note.stickerIg"), ...auto.map((where) => tl("series.note.netAuto", { where })), ...manual.map((where) => tl("series.note.netManual", { where }))];
    return lines.join(" ");
  }
  const parts = [auto.length ? tl("series.note.auto", { where: join(auto) }) : "", manual.length ? tl("series.note.manual", { where: join(manual) }) : ""].filter(Boolean);
  return parts.length ? parts.join(" ") : tl("series.note.none");
}

/** Round 6: the sticker block takes space only for a story (a feed post has no sticker), unless a caller still asks to reserve it. */
export const stickerBlockShown = (story: boolean, reserve = false): boolean => story || reserve;

/** Round 6: a 4:5 or 1:1 carousel sent as a story is shown with margins (the story is 9:16) — say so before it goes. */
export const storyMargins = (format: "feed" | "story", slideFormat?: string): boolean => format === "story" && !!slideFormat && slideFormat !== "9:16";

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
export function WhenPicker({ plan, setPlan, allowSeries = true, story = false, reserveSticker = false, disabled, modes = ["once", "dates", "repeat"], slotAt = null }: {
  plan: WhenPlan; setPlan: (fn: (p: WhenPlan) => WhenPlan) => void; allowSeries?: boolean; story?: boolean; disabled?: boolean;
  /**
   * Round 4: kept the sticker block's place for a feed post. Round 6: that empty place pushed «Одобрить…» below a ~780 px screen —
   * the dialogs now have a fixed footer, so the block is there only for a story (`stickerBlockShown`); the prop is no longer passed.
   */
  reserveSticker?: boolean;
  /** The brand's nearest free time: «Один раз» says so when it stands on it. */
  slotAt?: string | null;
  /** Which choices the segmented control offers (the calendar «Повторить» has no «Один раз»). */
  modes?: WhenMode[];
}) {
  const [showDates, setShowDates] = useState(false);
  const today = instantToWall(new Date()).date;
  const set = (patch: Partial<WhenPlan>) => setPlan((p) => ({ ...p, ...patch }));
  const spec = planSpec(plan);
  // every day the rule makes, removed ones included (so a removed day can be put back); «Повторять» lists its rule, moved days shown moved
  const listed = useMemo(() => (plan.mode === "once" ? [] : expandSeries(plan.mode === "repeat" ? { ...ruleSpec(plan), exdates: [] } : { ...spec!, exdates: [] } as SeriesSpec)),
    [plan, spec]); // eslint-disable-line react-hooks/exhaustive-deps
  const check = planCheck(plan);
  const shownDates = listed.map((o) => plan.shifts[o.date] ?? o.date).filter((d) => !plan.exdates.includes(d));
  const toggleDate = (d: string) => set({ dates: plan.dates.includes(d) ? plan.dates.filter((x) => x !== d) : [...plan.dates, d].sort() });
  /** «Показать даты»: one day moved to another (a chosen date keeps its own time). */
  const shiftDate = (from: string, to: string) => setPlan((p) => {
    if (to === from || to < today) return p;
    if (p.mode === "dates") {
      const { [from]: time, ...rest } = p.times;
      return { ...p, dates: [...new Set(p.dates.map((x) => (x === from ? to : x)))].sort(), times: time ? { ...rest, [to]: time } : rest };
    }
    return { ...p, shifts: { ...p.shifts, [from]: to } };
  });
  const changeMode = (mode: WhenMode) => setPlan((p) => {
    if (mode === "once" || !p.when) return { ...p, mode };
    // the picked moment becomes the time of the series; «Повторять» starts on the nearest day its weekdays take
    const w = instantToWall(new Date(p.when));
    if (mode === "repeat") {
      const byWeekday = p.mode === "once" ? [isoWeekday(w.date)] : p.byWeekday;
      return withRule({ ...p, mode, start: w.date, until: addDaysYmd(w.date, UNTIL_DEFAULT_DAYS) }, { byWeekday, time: w.time }, Date.now(), w.date);
    }
    return { ...p, mode, time: w.time, dates: p.dates.length ? p.dates : [w.date] };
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
      {/* round 4: the line keeps its place when the time is changed (the buttons below never move under the cursor) */}
      {plan.mode === "once" && slotAt && <p className={clsx("min-h-[1.25rem] text-xs text-muted", !(plan.when && Date.parse(plan.when) === Date.parse(slotAt)) && "invisible")} aria-hidden={!(plan.when && Date.parse(plan.when) === Date.parse(slotAt)) || undefined} data-testid="when-slot-hint">{tl("series.slotHint")}</p>}

      {plan.mode === "repeat" && (
        <div className="space-y-3">
          <div>
            <span className="label">{tl("series.freq.label")}</span>
            <Segmented label={tl("series.freq.label")} value={plan.freq} disabled={disabled} onChange={(freq) => setPlan((p) => withRule(p, { freq }))}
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
                    onClick={() => setPlan((p) => withRule(p, { byWeekday: on ? p.byWeekday.filter((x) => x !== d) : [...p.byWeekday, d].sort() }))}
                    className={clsx("min-h-[40px] min-w-[44px] rounded-full border px-3 text-sm font-semibold", on ? "border-primary bg-primary text-white" : "border-line text-ink")}>{weekdayShort(d)}</button>;
                })}
              </div>
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-3">
            <DateField label={tl("series.start")} value={plan.start} disabled={disabled} className="text-sm"
              onChange={(v) => v >= today && set({ start: v, shifts: {}, exdates: [], ...(plan.until < v || plan.until === addDaysYmd(plan.start, UNTIL_DEFAULT_DAYS) ? { until: addDaysYmd(v, UNTIL_DEFAULT_DAYS) } : {}) })} />
            <TimeField label={tl("series.time")} value={plan.time} disabled={disabled} className="text-sm" onChange={(v) => set({ time: v })} />
            <div className="text-sm">
              <DateField label={tl("series.until")} value={plan.until} disabled={disabled}
                onChange={(v) => v >= plan.start && v <= addDaysYmd(plan.start, SERIES_MAX_DAYS) && set({ until: v, shifts: {}, exdates: [] })} />
              <span className="mt-1 block text-xs text-muted">{tl("series.until.hint")}</span>
            </div>
          </div>
        </div>
      )}

      {plan.mode === "dates" && (
        <div className="flex flex-wrap items-start gap-3">
          <MultiMonth picked={plan.dates} onToggle={toggleDate} today={today} />
          <div className="min-w-[160px] flex-1 space-y-2">
            <TimeField label={tl("series.time")} value={plan.time} disabled={disabled} className="text-sm" onChange={(v) => set({ time: v })} />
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
            // round 3: the dates open inline in the dialog's own scroll (no second scroll box inside the scrolling window)
            <ul className="mt-2 space-y-1" data-testid="series-dates">
              {listed.map((o) => {
                const gone = plan.exdates.includes(o.date);
                const day = plan.shifts[o.date] ?? o.date;
                return (
                  <li key={o.date} className={clsx("flex min-h-[40px] flex-wrap items-center gap-2 rounded-lg border border-line px-2 py-1 text-sm", gone && "opacity-50")}>
                    <span className="num min-w-[88px] flex-1">{weekdayShort(isoWeekday(day))}, {dayShort(day)}{gone ? ` · ${tl("series.removed")}` : ""}</span>
                    {!gone && <DateField value={day} disabled={disabled} className="w-[150px]" ariaLabel={tl("series.dates.dayFor", { date: dayShort(day) })} onChange={(v) => shiftDate(o.date, v)} />}
                    {plan.mode === "dates" && !gone
                      ? <TimeField className="w-[84px]" ariaLabel={tl("series.dates.timeFor", { date: dayShort(o.date) })} value={plan.times[o.date] ?? plan.time}
                          onChange={(v) => set({ times: { ...plan.times, [o.date]: v } })} />
                      : <span className="num text-muted">{o.time}</span>}
                    {gone
                      ? <button type="button" className="btn-ghost min-h-[36px] px-2 text-xs" onClick={() => set({ exdates: plan.exdates.filter((x) => x !== o.date) })}>{tl("series.restore")}</button>
                      : <button type="button" className="btn-ghost min-h-[36px] px-2" aria-label={tl("series.remove", { date: dayShort(day) })}
                          onClick={() => plan.mode === "dates" ? toggleDate(o.date) : set({ exdates: [...plan.exdates, o.date] })}>×</button>}
                  </li>
                );
              })}
            </ul>
          )}
          <p className="mt-2 text-xs text-muted">{tl("series.window")}</p>
        </div>
      )}

      {stickerBlockShown(story, reserveSticker) && (
        // round 3: the sticker fields are always in place (disabled while off): ticking the box never moves the window under the cursor;
        // round 4: with `reserveSticker` the block keeps its place for a feed post too (hidden), so «Пост в ленте → Сторис» does not grow the window
        <div className={clsx("space-y-2 rounded-xl border border-line p-3", !story && "invisible")} aria-hidden={!story || undefined} inert={!story || undefined} data-testid="story-sticker">
          <label className="flex items-start gap-2 text-sm font-semibold">
            <input type="checkbox" className="mt-0.5 h-5 w-5" checked={plan.sticker.on} disabled={disabled} onChange={(e) => set({ sticker: { ...plan.sticker, on: e.target.checked } })} />
            {tl("series.sticker.toggle")}
          </label>
          <p className="text-xs text-muted">{tl("series.sticker.hint")}</p>
          <fieldset disabled={disabled || !plan.sticker.on} aria-hidden={!plan.sticker.on || undefined} className={clsx("space-y-2 transition-opacity", !plan.sticker.on && "opacity-40")} data-testid="story-sticker-fields">
            <label className="block text-sm"><span className="label">{tl("series.sticker.link")}</span>
              <input type="url" className="input" placeholder="https://" value={plan.sticker.link} maxLength={500} onChange={(e) => set({ sticker: { ...plan.sticker, link: e.target.value } })} /></label>
            <label className="block text-sm"><span className="label">{tl("series.sticker.note")}</span>
              <input type="text" className="input" placeholder={tl("series.sticker.notePh")} value={plan.sticker.note} maxLength={500} onChange={(e) => set({ sticker: { ...plan.sticker, note: e.target.value } })} /></label>
          </fieldset>
        </div>
      )}
    </div>
  );
}
