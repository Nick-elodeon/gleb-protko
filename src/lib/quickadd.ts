/**
 * Quick add (SPEC §2.6): one deterministic parser for «+ Задача», «Создать», the Telegram bot and voice (D-38). No AI.
 *
 *   parseQuickAdd("Позвонить Беловой завтра 15:00 @Анна !высокий #hs", { users, now })
 *     → { title: "Позвонить Беловой", assigneeId, dueAt, priority: "high", business: "homestory", refs: [], chips: [...] }
 *
 * Recognises (RU / LV / EN): assignee (`@Анна`, «Анне:», «Анна,» at the start), due date/time («завтра», «пт», «до 12»,
 * «15:00», «через 2 дня», «20 ноября», «15.11», «next week»…), priority (`!высокий`, `!!`, `!urgent`), business (`#polar`,
 * `#hs`) and references (`#Белова`, `#1047` — resolved by the caller). What is not recognised stays in the title: a parse
 * problem never blocks. Every recognised piece is returned as a chip with its source range; `skip` drops a chip kind.
 * Pure and client-safe (dates in Europe/Riga).
 */
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";

const TZ = "Europe/Riga";

export type QuickAddUser = { id: string; name: string; aliases?: string[] };
export type QuickAddCtx = { users: QuickAddUser[]; now?: Date; business?: "polar" | "homestory" | null };
export type QuickAddPriority = "low" | "normal" | "high" | "urgent";
export type QuickAddRef = { kind: "number"; value: number; raw: string } | { kind: "name"; value: string; raw: string };
export type ChipKind = "assignee" | "due" | "priority" | "business" | "ref";
export type QuickAddChip = { kind: ChipKind; label: string; raw: string; start: number; end: number };
export type QuickAddResult = {
  title: string;
  assigneeId?: string;
  dueAt?: Date;
  /** false when only a day was given (the time is the default {@link DEFAULT_DUE_HOUR}:00). */
  dueHasTime?: boolean;
  priority?: QuickAddPriority;
  business?: "polar" | "homestory";
  refs: QuickAddRef[];
  chips: QuickAddChip[];
};
export type QuickAddOptions = { skip?: ChipKind[] };

/** A day without a time is due at 18:00 Riga. */
export const DEFAULT_DUE_HOUR = 18;

// ------------------------------------------------------------------ vocabulary

const L = "\\p{L}\\p{N}";
const B = `(?<![${L}])`; // word start
const E = `(?![${L}])`; // word end

const WEEKDAYS: [RegExp, number][] = [
  [/^(пн|пон|понедельник\p{L}*|mon|monday|pirmdien\p{L}*|pirmd)$/u, 1],
  [/^(вт|вторник\p{L}*|tue|tues|tuesday|otrdien\p{L}*|otrd)$/u, 2],
  [/^(ср|сред\p{L}*|wed|wednesday|trešdien\p{L}*|trešd)$/u, 3],
  [/^(чт|четверг\p{L}*|thu|thur|thurs|thursday|ceturtdien\p{L}*|ceturtd)$/u, 4],
  [/^(пт|пятниц\p{L}*|fri|friday|piektdien\p{L}*|piektd)$/u, 5],
  [/^(сб|суббот\p{L}*|sat|saturday|sestdien\p{L}*|sestd)$/u, 6],
  [/^(вс|воскресень\p{L}*|sun|sunday|svētdien\p{L}*|svētd)$/u, 7],
];
const WEEKDAY_WORDS = "пн|пон|понедельник\\p{L}*|вт|вторник\\p{L}*|ср|сред\\p{L}*|чт|четверг\\p{L}*|пт|пятниц\\p{L}*|сб|суббот\\p{L}*|вс|воскресень\\p{L}*|mon|monday|tue|tues|tuesday|wed|wednesday|thu|thur|thurs|thursday|fri|friday|sat|saturday|sun|sunday|pirmdien\\p{L}*|otrdien\\p{L}*|trešdien\\p{L}*|ceturtdien\\p{L}*|piektdien\\p{L}*|sestdien\\p{L}*|svētdien\\p{L}*";

const MONTHS: [RegExp, number][] = [
  [/^(январ|jan|janvār)/u, 1], [/^(феврал|feb|februār)/u, 2], [/^(март|мар|mar|mart)/u, 3], [/^(апрел|apr|aprīl)/u, 4],
  [/^(ма[йяю]|may|maij)/u, 5], [/^(июн|jun|jūnij)/u, 6], [/^(июл|jul|jūlij)/u, 7], [/^(август|авг|aug|august)/u, 8],
  [/^(сентябр|сен|sep|septembr)/u, 9], [/^(октябр|окт|oct|okt|oktobr)/u, 10], [/^(ноябр|ноя|nov|novembr)/u, 11], [/^(декабр|дек|dec|decembr)/u, 12],
];
const MONTH_WORDS = "январ\\p{L}*|феврал\\p{L}*|март\\p{L}*|апрел\\p{L}*|ма[йяю]|июн\\p{L}*|июл\\p{L}*|август\\p{L}*|сентябр\\p{L}*|октябр\\p{L}*|ноябр\\p{L}*|декабр\\p{L}*|янв|фев|мар|апр|авг|сен|окт|ноя|дек|jan\\p{L}*|feb\\p{L}*|mar\\p{L}*|apr\\p{L}*|may|jun\\p{L}*|jul\\p{L}*|aug\\p{L}*|sep\\p{L}*|oct\\p{L}*|okt\\p{L}*|nov\\p{L}*|dec\\p{L}*|maij\\p{L}*|jūnij\\p{L}*|jūlij\\p{L}*|august\\p{L}*";

const NUM_WORDS: Record<string, number> = {
  "один": 1, "одну": 1, "одна": 1, "два": 2, "две": 2, "три": 3, "четыре": 4, "пять": 5, "пару": 2, "пара": 2,
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, couple: 2,
  "vienu": 1, "viena": 1, "divām": 2, "divas": 2, "trim": 3, "trīs": 3,
};

const PRIORITY_WORDS: [RegExp, QuickAddPriority][] = [
  [/^(срочно|срочный|срочная|urgent|steidzami|steidzams)$/u, "urgent"],
  [/^(высокий|высокая|важно|важный|high|augsts|augsta|svarīgi)$/u, "high"],
  [/^(обычный|normal|parasts)$/u, "normal"],
  [/^(низкий|низкая|low|zems|zema)$/u, "low"],
];
const PRIORITY_LABEL: Record<QuickAddPriority, string> = { urgent: "!срочно", high: "!высокий", normal: "!обычный", low: "!низкий" };

const BUSINESS_TAGS: Record<string, "polar" | "homestory"> = {
  polar: "polar", "полар": "polar", pr: "polar", prc: "polar",
  hs: "homestory", homestory: "homestory", "хс": "homestory", "хоумстори": "homestory",
};

// ------------------------------------------------------------------ helpers

const pad = (n: number) => String(n).padStart(2, "0");
type Ymd = { y: number; m: number; d: number };

function rigaParts(now: Date): Ymd & { wd: number; h: number; mi: number } {
  const [y, m, d, wd, h, mi] = formatInTimeZone(now, TZ, "yyyy-M-d-i-H-m").split("-").map(Number);
  return { y, m, d, wd, h, mi };
}
function addDays(p: Ymd, n: number): Ymd {
  const t = new Date(Date.UTC(p.y, p.m - 1, p.d + n));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}
const rigaInstant = (p: Ymd, h: number, mi: number) => fromZonedTime(`${p.y}-${pad(p.m)}-${pad(p.d)}T${pad(h)}:${pad(mi)}:00`, TZ);
const cmpYmd = (a: Ymd, b: Ymd) => (a.y - b.y) || (a.m - b.m) || (a.d - b.d);
const validDate = (p: Ymd) => {
  const t = new Date(Date.UTC(p.y, p.m - 1, p.d));
  return t.getUTCMonth() === p.m - 1 && t.getUTCDate() === p.d;
};
function num(s: string | undefined): number | null {
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number(s);
  return NUM_WORDS[s.toLowerCase()] ?? null;
}
const lowerStem = (s: string) => s.toLowerCase().replace(/ё/g, "е");

/** Match a name typed in any case form (Анна / Анне / Анну; Gleb / Glebam) against the team. */
export function matchUser(token: string, users: QuickAddUser[]): QuickAddUser | null {
  const t = lowerStem(token.replace(/[.,:;!?]+$/, ""));
  if (t.length < 2) return null;
  const names = users.map((u) => ({ u, keys: [u.name, ...(u.aliases ?? [])].map((n) => lowerStem(n.trim().split(/\s+/)[0] ?? "")).filter(Boolean) }));
  const exact = names.filter((n) => n.keys.includes(t) || [n.u.name].map(lowerStem).includes(t));
  if (exact.length === 1) return exact[0].u;
  if (exact.length > 1) return null;
  const stems = [t];
  const m = /^(.{3,}?)(ой|ей|ою|ам|ai|im|em|um|[еуюиоаяы])$/u.exec(t);
  if (m) stems.push(m[1]);
  for (const st of stems) {
    const hits = names.filter((n) => n.keys.some((k) => k.startsWith(st) && (st.length >= 3 || st === k)));
    if (hits.length === 1) return hits[0].u;
    if (hits.length > 1) return null;
  }
  return null;
}

// ------------------------------------------------------------------ parser

type Span = { start: number; end: number };

export function parseQuickAdd(text: string, ctx: QuickAddCtx, opts: QuickAddOptions = {}): QuickAddResult {
  const now = ctx.now ?? new Date();
  const today = rigaParts(now);
  const skip = new Set(opts.skip ?? []);
  const src = text.replace(/\s+/g, " ");
  const low = src.toLowerCase();
  const used: Span[] = [];
  const chips: QuickAddChip[] = [];
  const refs: QuickAddRef[] = [];
  const res: QuickAddResult = { title: "", refs, chips };

  const free = (s: number, e: number) => !used.some((u) => s < u.end && e > u.start);
  /** Run a global regex on the lower-cased text; `fn` returns true to consume the match. */
  const scan = (re: RegExp, fn: (m: RegExpExecArray, span: Span) => boolean) => {
    re.lastIndex = 0;
    for (let m = re.exec(low); m; m = re.exec(low)) {
      const span = { start: m.index, end: m.index + m[0].length };
      if (m[0].length === 0) { re.lastIndex++; continue; }
      if (!free(span.start, span.end)) continue;
      if (fn(m, span)) used.push(span);
    }
  };
  const chip = (kind: ChipKind, label: string, span: Span) => chips.push({ kind, label, raw: src.slice(span.start, span.end).trim(), start: span.start, end: span.end });

  // ---- business and references: #polar #hs #1047 #Белова
  scan(new RegExp(`${B}#([${L}_-]+)`, "gu"), (m, span) => {
    const tag = m[1];
    const biz = BUSINESS_TAGS[tag];
    if (biz) {
      if (skip.has("business") || res.business) return false;
      res.business = biz;
      chip("business", biz === "polar" ? "Polar" : "HomeStory", span);
      return true;
    }
    if (skip.has("ref")) return false;
    const raw = src.slice(span.start, span.end);
    if (/^\d+$/.test(tag)) refs.push({ kind: "number", value: Number(tag), raw });
    else refs.push({ kind: "name", value: src.slice(span.start + 1, span.end), raw });
    chip("ref", raw, span);
    return true;
  });

  // ---- priority: !!! !! ! !высокий !urgent
  scan(new RegExp(`(?<![${L}!])(!{1,3})([${L}]*)`, "gu"), (m, span) => {
    if (skip.has("priority") || res.priority) return false;
    let p: QuickAddPriority | null = null;
    if (m[2]) p = PRIORITY_WORDS.find(([re]) => re.test(m[2]))?.[1] ?? null;
    else if (span.start === 0 || /\s/.test(low[span.start - 1] ?? " ")) p = m[1].length >= 3 ? "urgent" : m[1].length === 2 ? "high" : "high";
    if (!p) return false;
    // A lone "!" right after a word is punctuation, not a priority.
    if (!m[2] && m[1].length === 1 && span.end < low.length && /[\p{L}]/u.test(low[span.end] ?? "")) return false;
    res.priority = p;
    chip("priority", PRIORITY_LABEL[p], span);
    return true;
  });

  // ---- assignee: @Анна anywhere; «Анне:» / «Анна,» at the start
  if (!skip.has("assignee")) {
    scan(new RegExp(`${B}@([${L}._-]+)`, "gu"), (m, span) => {
      if (res.assigneeId) return false;
      const u = matchUser(src.slice(span.start + 1, span.end), ctx.users);
      if (!u) return false;
      res.assigneeId = u.id;
      chip("assignee", `@${u.name}`, span);
      return true;
    });
    if (!res.assigneeId) {
      const m = /^\s*([\p{L}-]{2,})\s*[:,]\s*/u.exec(src);
      const u = m ? matchUser(m[1], ctx.users) : null;
      if (m && u) {
        const span = { start: m.index, end: m[0].length };
        if (free(span.start, span.end)) { used.push(span); res.assigneeId = u.id; chip("assignee", `@${u.name}`, span); }
      }
    }
  }

  // ---- due: collect a day and a time, combine at the end
  let day: Ymd | null = null;
  let time: { h: number; mi: number } | null = null;
  let instant: Date | null = null;
  const dueSpans: Span[] = [];
  const takeDue = (span: Span) => { dueSpans.push(span); return true; };

  if (!skip.has("due")) {
    // relative instants: через 2 часа / in 30 minutes / pēc 2 stundām
    scan(new RegExp(`${B}(?:через|in|pēc)\\s+(?:(\\d+|[${L}]+)\\s+)?(минут\\p{L}*|мин|час\\p{L}*|дн\\p{L}*|день|сутки|недел\\p{L}*|minutes?|mins?|hours?|hrs?|days?|weeks?|minūt\\p{L}*|stund\\p{L}*|dien\\p{L}*|nedēļ\\p{L}*)${E}`, "gu"), (m, span) => {
      if (instant || day) return false;
      const n = m[1] === undefined ? 1 : num(m[1]);
      if (n == null || n > 365) return false;
      const unit = m[2];
      if (/^(мин|minut|min|minūt)/u.test(unit)) instant = new Date(now.getTime() + n * 60_000);
      else if (/^(час|hour|hr|stund)/u.test(unit)) instant = new Date(now.getTime() + n * 3_600_000);
      else if (/^(недел|week|nedēļ)/u.test(unit)) day = addDays(today, 7 * n);
      else day = addDays(today, n);
      return takeDue(span);
    });

    // named days
    const NAMED: [string, number][] = [
      ["послезавтра|day after tomorrow|parīt", 2], ["сегодня|today|šodien|tonight", 0], ["завтра|tomorrow|tmrw|rīt", 1],
    ];
    for (const [words, add] of NAMED) {
      scan(new RegExp(`${B}(?:(?:на|до|к|by|līdz|uz)\\s+)?(?:${words})${E}`, "gu"), (_m, span) => {
        if (day || instant) return false;
        day = addDays(today, add);
        if (/tonight/.test(_m[0]) && !time) time = { h: 20, mi: 0 };
        return takeDue(span);
      });
    }

    // next week
    scan(new RegExp(`${B}(?:на следующей неделе|на след\\.? неделе|next week|nākamnedēļ|nākamajā nedēļā)${E}`, "gu"), (_m, span) => {
      if (day || instant) return false;
      day = addDays(today, 8 - today.wd);
      return takeDue(span);
    });

    // ISO date 2026-11-20
    scan(new RegExp(`${B}(?:(?:до|к|на|by|on|līdz|uz)\\s+)?(\\d{4})-(\\d{2})-(\\d{2})${E}`, "gu"), (m, span) => {
      if (day || instant) return false;
      const p = { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
      if (!validDate(p)) return false;
      day = p;
      return takeDue(span);
    });

    // 15.11 / 15.11.2026 / 15/11
    scan(new RegExp(`${B}(?:(?:до|к|на|by|on|līdz|uz)\\s+)?(\\d{1,2})[./](\\d{1,2})(?:[./](\\d{2,4}))?\\.?${E}`, "gu"), (m, span) => {
      if (day || instant) return false;
      const d = Number(m[1]), mo = Number(m[2]);
      if (mo < 1 || mo > 12 || d < 1) return false;
      let y = m[3] ? Number(m[3].length === 2 ? `20${m[3]}` : m[3]) : today.y;
      let p = { y, m: mo, d };
      if (!m[3] && cmpYmd(p, today) < 0) { y += 1; p = { y, m: mo, d }; }
      if (!validDate(p)) return false;
      day = p;
      return takeDue(span);
    });

    // 20 ноября / 20 nov / 20. novembrī / Nov 20
    const dayMonth = (d: number, word: string, span: Span) => {
      const mo = MONTHS.find(([re]) => re.test(word))?.[1];
      if (!mo || day || instant) return false;
      let p = { y: today.y, m: mo, d };
      if (cmpYmd(p, today) < 0) p = { ...p, y: today.y + 1 };
      if (!validDate(p)) return false;
      day = p;
      return takeDue(span);
    };
    scan(new RegExp(`${B}(?:(?:до|к|на|by|on|līdz|uz)\\s+)?(\\d{1,2})\\.?\\s+(${MONTH_WORDS})\\.?${E}`, "gu"), (m, span) => dayMonth(Number(m[1]), m[2], span));
    scan(new RegExp(`${B}(?:(?:by|on)\\s+)?(${MONTH_WORDS})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?${E}`, "gu"), (m, span) => dayMonth(Number(m[2]), m[1], span));

    // weekdays: пт / в пятницу / до пт / on friday / piektdien
    scan(new RegExp(`${B}(?:(?:в|во|до|к|на|on|by|until|līdz|uz)\\s+)?(${WEEKDAY_WORDS})\\.?${E}`, "gu"), (m, span) => {
      if (day || instant) return false;
      const wd = WEEKDAYS.find(([re]) => re.test(m[1]))?.[1];
      if (!wd) return false;
      day = addDays(today, (wd - today.wd + 7) % 7);
      return takeDue(span);
    });

    // times: 15:00 / в 15:00 / до 12 / к 9 / at 3pm / 10am / plkst. 15 / утром / вечером
    scan(new RegExp(`${B}(?:(?:в|во|к|до|at|by|until|līdz|plkst\\.?|ap|pulksten)\\s+)?(\\d{1,2}):(\\d{2})(?:\\s*(am|pm))?${E}`, "gu"), (m, span) => {
      if (time || instant) return false;
      let h = Number(m[1]); const mi = Number(m[2]);
      if (m[3] === "pm" && h < 12) h += 12;
      if (m[3] === "am" && h === 12) h = 0;
      if (h > 23 || mi > 59) return false;
      time = { h, mi };
      return takeDue(span);
    });
    scan(new RegExp(`${B}(?:(?:at|by|until)\\s+)?(\\d{1,2})\\s*(am|pm)${E}`, "gu"), (m, span) => {
      if (time || instant) return false;
      let h = Number(m[1]);
      if (h < 1 || h > 12) return false;
      if (m[2] === "pm" && h < 12) h += 12;
      if (m[2] === "am" && h === 12) h = 0;
      time = { h, mi: 0 };
      return takeDue(span);
    });
    // «до 12», «к 9», «līdz 12», «plkst. 15» — strong time prepositions, any following text
    scan(new RegExp(`${B}(?:до|к|by|until|līdz|plkst\\.?|pulksten)\\s+(\\d{1,2})(?:\\s*(?:ч|h|часов|часа|час|утра|вечера|дня))?${E}(?!\\s*(?:[./]\\d|${MONTH_WORDS}))`, "gu"), (m, span) => {
      if (time || instant) return false;
      let h = Number(m[1]);
      if (h > 23) return false;
      if (/вечера|дня/.test(m[0]) && h < 12) h += 12;
      time = { h, mi: 0 };
      return takeDue(span);
    });
    // «в 9», «at 9» — weak: only with an hour word or at the end of a clause
    scan(new RegExp(`${B}(?:в|во|at|ap)\\s+(\\d{1,2})(\\s*(?:ч|h|часов|часа|час|утра|вечера|дня))?${E}`, "gu"), (m, span) => {
      if (time || instant) return false;
      const rest = low.slice(span.end);
      if (!m[2] && /^\s*[\p{L}\d]/u.test(rest) && !/^\s*(?:@|#|!)/u.test(rest)) return false;
      let h = Number(m[1]);
      if (h > 23) return false;
      if (/вечера|дня/.test(m[0]) && h < 12) h += 12;
      time = { h, mi: 0 };
      return takeDue(span);
    });
    // parts of the day
    const PARTS: [string, number][] = [["утром|с утра|morning|no rīta|rītā", 9], ["днём|днем|afternoon|pēcpusdienā", 14], ["вечером|evening|vakarā", 19]];
    for (const [words, h] of PARTS) {
      scan(new RegExp(`${B}(?:in the\\s+)?(?:${words})${E}`, "gu"), (_m, span) => {
        if (time || instant) return false;
        time = { h, mi: 0 };
        return takeDue(span);
      });
    }

    const time_ = time as { h: number; mi: number } | null, day_ = day as Ymd | null, instant_ = instant as Date | null;
    if (instant_ || day_ || time_) {
      let at: Date;
      let hasTime = true;
      if (instant_) at = instant_;
      else if (day_) {
        hasTime = !!time_;
        at = rigaInstant(day_, time_?.h ?? DEFAULT_DUE_HOUR, time_?.mi ?? 0);
      } else {
        // time only: today, or tomorrow when that time has already passed (crossing midnight)
        at = rigaInstant(today, time_!.h, time_!.mi);
        if (at.getTime() <= now.getTime()) at = rigaInstant(addDays(today, 1), time_!.h, time_!.mi);
      }
      res.dueAt = at;
      res.dueHasTime = hasTime;
      const start = Math.min(...dueSpans.map((s) => s.start)), end = Math.max(...dueSpans.map((s) => s.end));
      chips.push({ kind: "due", label: dueLabel(at, hasTime, now), raw: dueSpans.map((s) => src.slice(s.start, s.end).trim()).join(" "), start, end });
    }
  }

  // ---- title: everything not consumed
  const keep: string[] = [];
  for (let i = 0; i < src.length; i++) if (!used.some((u) => i >= u.start && i < u.end)) keep.push(src[i]);
  res.title = keep.join("")
    .replace(/\s+([,.;:!?])/g, "$1").replace(/([,;:])(?=\S)/g, "$1 ")
    .replace(/\s{2,}/g, " ").replace(/^[\s,.;:–—-]+|[\s,;:–—-]+$/g, "").trim();
  if (!res.title && refs.length) res.title = refs.map((r) => r.raw.slice(1)).join(" ");
  chips.sort((a, b) => a.start - b.start);
  return res;
}

const WD_SHORT = ["", "пн", "вт", "ср", "чт", "пт", "сб", "вс"];

/** «сегодня 15:00», «завтра», «пт 12:00», «20 ноя 18:00». */
export function dueLabel(at: Date, hasTime: boolean, now: Date = new Date()): string {
  const t = rigaParts(now), a = rigaParts(at);
  const diff = Math.round((Date.UTC(a.y, a.m - 1, a.d) - Date.UTC(t.y, t.m - 1, t.d)) / 86_400_000);
  const dayStr = diff === 0 ? "сегодня" : diff === 1 ? "завтра" : diff === 2 ? "послезавтра"
    : diff > 2 && diff < 7 ? WD_SHORT[a.wd] : formatInTimeZone(at, TZ, "d.MM");
  return hasTime ? `${dayStr} ${pad(a.h)}:${pad(a.mi)}` : dayStr;
}
