/** Words and small pure helpers of the feedback package (client-safe: no database). */
import type { FeedbackSource, FeedbackStatus } from "../db/schema/feedback";

export const STATUS_LABEL: Record<FeedbackStatus, string> = { new: "Новый", in_progress: "В работе", closed: "Закрыт" };
export const SOURCE_LABEL: Record<FeedbackSource, string> = { visit: "Визит", order: "Заказ", manual: "Вручную" };
export const RATING_WORDS: Record<number, string> = { 1: "Плохо", 2: "Так себе", 3: "Нормально", 4: "Хорошо", 5: "Отлично" };

/** A rating that needs a call (process 37). */
export const LOW_RATING_MAX = 3;
export const isLow = (rating: number) => rating <= LOW_RATING_MAX;

export const stars = (n: number) => "★".repeat(n) + "☆".repeat(Math.max(0, 5 - n));

export const firstName = (name: string | null | undefined) => (name ?? "").trim().split(/\s+/)[0] ?? "";

/** Only http(s) goes to a client's screen as a link (a `javascript:` value in settings must never become an href). */
export function safeHttpUrl(v: string | null | undefined): string | null {
  const s = (v ?? "").trim();
  if (!s || s.length > 500) return null;
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Hours of the day (Riga) in which a request for a review is not sent: [from, to) wraps midnight. */
export function isQuietHour(hour: number, from = 21, to = 9): boolean {
  return from > to ? hour >= from || hour < to : hour >= from && hour < to;
}
