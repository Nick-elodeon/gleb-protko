/**
 * Жёсткие правила Глеба (03-spec §7.2 п.4): только машинно-проверяемые типы, чтобы не полагаться на послушность модели.
 * Чистые функции: `violations(constraints, subject)` → список нарушений. Предложение с нарушением не показывается
 * (`proposeAction` пишет его со статусом `cancelled` и причиной), а для `require_review` уровень снижается до «Спросить».
 */
import { formatInTimeZone } from "date-fns-tz";
import type { LessonConstraint } from "../../db/schema";

const TZ = "Europe/Riga";

/** Что проверяем у предложения. */
export type ConstraintSubject = {
  fn: string;
  subjectId?: string | null;
  /** id объектов, которых касается действие (кампания, группа, объявление, сделка…). */
  objectIds?: string[];
  /** Новый дневной бюджет, центы. */
  dailyBudgetCents?: number | null;
  /** Тексты, которые увидит клиент или подписчик. */
  texts?: string[];
  /** Когда действие произойдёт (публикация, отправка). */
  at?: Date | null;
};

export type ConstraintHit = { lessonId: string; type: LessonConstraint["type"]; text: string };
export type ActiveConstraint = { lessonId: string; rule: string; constraint: LessonConstraint };

const norm = (s: string) => s.toLowerCase().normalize("NFKC").replace(/ё/g, "е");

/** Час (0–23) и день недели (0 = воскресенье) по Риге. */
export function rigaClock(d: Date): { hour: number; weekday: number } {
  const hour = Number(formatInTimeZone(d, TZ, "H"));
  const iso = Number(formatInTimeZone(d, TZ, "i")); // 1 = понедельник … 7 = воскресенье
  return { hour, weekday: iso % 7 };
}

export function inQuietHours(c: { from?: number; to?: number; weekdays?: number[] }, at: Date): boolean {
  const { hour, weekday } = rigaClock(at);
  if (c.weekdays?.length && c.weekdays.includes(weekday)) return true;
  if (typeof c.from === "number" && typeof c.to === "number" && c.from !== c.to) {
    return c.from < c.to ? hour >= c.from && hour < c.to : hour >= c.from || hour < c.to;
  }
  return false;
}

const WEEKDAY = ["воскресенье", "понедельник", "вторник", "среду", "четверг", "пятницу", "субботу"];

/** Нарушения жёстких правил. `require_review` не нарушение: см. `requiresReview`. */
export function violations(list: ActiveConstraint[], s: ConstraintSubject): ConstraintHit[] {
  const out: ConstraintHit[] = [];
  const ids = new Set([...(s.objectIds ?? []), ...(s.subjectId ? [s.subjectId] : [])]);
  for (const { lessonId, rule, constraint: c } of list) {
    switch (c.type) {
      case "never_touch":
        if (ids.has(c.objectId)) out.push({ lessonId, type: c.type, text: `Правило «${rule}»: этот объект не трогаем` });
        break;
      case "budget_cap":
        if (typeof s.dailyBudgetCents === "number" && s.dailyBudgetCents > c.maxPerDayCents) out.push({ lessonId, type: c.type, text: `Правило «${rule}»: бюджет выше потолка` });
        break;
      case "banned_words": {
        const body = norm((s.texts ?? []).join("\n"));
        const hit = c.words.find((w) => w.trim() && body.includes(norm(w.trim())));
        if (hit) out.push({ lessonId, type: c.type, text: `Правило «${rule}»: запрещённое слово «${hit}»` });
        break;
      }
      case "quiet_hours":
        if (s.at && inQuietHours(c, s.at)) {
          const day = c.weekdays?.includes(rigaClock(s.at).weekday) ? ` (не в ${WEEKDAY[rigaClock(s.at).weekday]})` : "";
          out.push({ lessonId, type: c.type, text: `Правило «${rule}»: в это время нельзя${day}` });
        }
        break;
      case "require_review":
        break;
    }
  }
  return out;
}

/** Есть правило «всегда спрашивать меня» для этой функции (или её префикса: `ads` ловит `ads.pause`). */
export function requiresReview(list: ActiveConstraint[], fn: string): ActiveConstraint | null {
  return list.find((x) => x.constraint.type === "require_review" && (fn === x.constraint.fn || fn.startsWith(`${x.constraint.fn}.`))) ?? null;
}

/** Проверка формы constraint, пришедшего от модели (`feedback_to_rule`): мусор → null. */
export function parseConstraint(raw: unknown): LessonConstraint | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const hours = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 23 ? v : undefined);
  switch (o.type) {
    case "never_touch": return typeof o.objectId === "string" && o.objectId.trim() ? { type: "never_touch", objectId: o.objectId.trim().slice(0, 120), ...(typeof o.label === "string" ? { label: o.label.slice(0, 80) } : {}) } : null;
    case "budget_cap": return typeof o.maxPerDayCents === "number" && o.maxPerDayCents > 0 ? { type: "budget_cap", maxPerDayCents: Math.round(o.maxPerDayCents) } : null;
    case "banned_words": {
      const words = Array.isArray(o.words) ? o.words.filter((w): w is string => typeof w === "string" && !!w.trim()).map((w) => w.trim().slice(0, 40)).slice(0, 20) : [];
      return words.length ? { type: "banned_words", words } : null;
    }
    case "quiet_hours": {
      const weekdays = Array.isArray(o.weekdays) ? [...new Set(o.weekdays.filter((d): d is number => typeof d === "number" && Number.isInteger(d) && d >= 0 && d <= 6))] : [];
      const from = hours(o.from), to = hours(o.to);
      if (!weekdays.length && (from === undefined || to === undefined)) return null;
      return { type: "quiet_hours", ...(from !== undefined && to !== undefined ? { from, to } : {}), ...(weekdays.length ? { weekdays } : {}) };
    }
    case "require_review": return typeof o.fn === "string" && /^[a-z][a-z0-9_.]{1,60}$/.test(o.fn) ? { type: "require_review", fn: o.fn } : null;
    default: return null;
  }
}
