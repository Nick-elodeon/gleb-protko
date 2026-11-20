/**
 * Строка владельцу «Если бы ИИ сам ставил на паузу убыточное…» и состояние автопаузы по бизнесам (экран «Что сделал ИИ → Без моего Да»).
 * Цифры — из backtest (`engine.ts`) и критериев (`readiness.ts`); здесь только слова. Мало данных — честно «Пока мало истории: нужно ещё …».
 * Деньги «сэкономил бы» — расчёт по прошлому («по наблюдению»), в итоговые деньги панели не входят.
 */
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "../../db";
import type { Business } from "../../db/schema";
import { t, intlLocale } from "@/i18n";
import { combine, MIN_CASES, MIN_HISTORY_DAYS, type PauseBacktest } from "./engine";
import { adsPauseStatus, type ExecutorMissing, type PauseCriteria, type PauseStatus } from "./readiness";
import { MIN_PRECISION } from "./readiness";
import { PROMOTE } from "../../ai/loop/levels";

const NAME: Record<Business, string> = { polar: "Polar", homestory: "HomeStory" };
const BUSINESSES: Business[] = ["polar", "homestory"];
const eur = (cents: number) => Math.round(cents / 100).toLocaleString(intlLocale());

export type HandoffPayload = { title: string; instruction: string; href: string; business: Business; hkey: string };
export type AdsPauseBizDTO = {
  business: Business; name: string;
  /** Чего не хватает для предложения автопаузы (null — критерии выполнены). */
  progress: string | null;
  /** Строка про исполнителя; null — показывать нечего. */
  exec: { text: string; handoff: HandoffPayload | null; href: string | null; hrefLabel: string | null } | null;
};
export type AdsPauseDTO = { line: string; worseLine: string | null; enough: boolean; tip: string; businesses: AdsPauseBizDTO[] };

/** Что нужно ещё, чтобы строка выше стала честной. Чистая функция. */
export function needForLine(r: Pick<PauseBacktest, "n" | "historyDays" | "targetKnown">): string[] {
  const need: string[] = [];
  if (r.n < MIN_CASES) need.push(t("autopilot.adsBacktest.needCases", { k: MIN_CASES - r.n }));
  if (r.historyDays < MIN_HISTORY_DAYS) need.push(t("autopilot.adsBacktest.needDays", { k: MIN_HISTORY_DAYS - r.historyDays }));
  if (!r.targetKnown) need.push(t("autopilot.adsBacktest.needTarget"));
  return need;
}

/** Строка и подсказка по сводному отчёту. */
export function lineOf(r: ReturnType<typeof combine>): { line: string; worseLine: string | null; enough: boolean; tip: string } {
  const tip = t("autopilot.adsBacktest.tip");
  if (r.historyDays === 0) return { line: t("autopilot.adsBacktest.noData"), worseLine: null, enough: false, tip };
  const need = needForLine(r);
  const enough = r.n >= MIN_CASES && r.historyDays >= MIN_HISTORY_DAYS;
  if (!enough) return { line: t("autopilot.adsBacktest.fewData", { need: need.join(", ") }), worseLine: null, enough: false, tip };
  const months = Math.min(12, Math.max(1, Math.round(r.historyDays / 30)));
  return {
    line: t("autopilot.adsBacktest.line", { months, right: r.right + r.stopped, n: r.n, saved: eur(r.wouldHaveSavedCents) }),
    worseLine: r.worse > 0 ? t("autopilot.adsBacktest.worseLine", { worse: r.worse }) : t("autopilot.adsBacktest.worseNone"),
    enough: true, tip,
  };
}

/** Чего не хватает до предложения автопаузы, словами. */
export function progressOf(c: PauseCriteria): string | null {
  if (c.ok) return null;
  const need: string[] = [];
  for (const k of c.checks) {
    if (k.ok) continue;
    if (k.key === "days") need.push(t("autopilot.adsBacktest.progDays", { k: c.moreDays }));
    else if (k.key === "n") need.push(t("autopilot.adsBacktest.needCases", { k: c.moreCases }));
    else if (k.key === "precision") need.push(t("autopilot.adsBacktest.progPrecision", { p: Math.round(MIN_PRECISION * 100) }));
    else if (k.key === "worse") need.push(t("autopilot.adsBacktest.progWorse", { p: Math.round(PROMOTE.maxWorseRate * 100) }));
    else need.push(t("autopilot.adsBacktest.progIncidents", { d: PROMOTE.incidentDays }));
  }
  return t("autopilot.adsBacktest.progress", { need: need.join(", ") });
}

const TARGETS_HREF = (b: Business) => `/marketing/settings/targets?biz=${b}`;
const META_SYSTEM_USERS = "https://business.facebook.com/settings/system-users";

async function cardWaiting(business: Business): Promise<boolean> {
  const A = schema.approvals;
  const rows = await db().select({ id: A.id }).from(A).where(and(eq(A.kind, "rule.level_change"), eq(A.status, "pending"), sql`${A.payload}->>'fn' = 'ads.pause'`, eq(A.business, business))).limit(1);
  return rows.length > 0;
}

/** Строка про исполнителя. Только когда критерии выполнены: до этого рассказывать про права рано. */
export async function execLine(s: Pick<PauseStatus, "business" | "criteria" | "executor">): Promise<AdsPauseBizDTO["exec"]> {
  if (!s.criteria.ok) return null;
  const m = new Set<ExecutorMissing>(s.executor.missing);
  if (m.has("right")) {
    return {
      text: t("autopilot.adsBacktest.needRight"),
      handoff: { title: t("autopilot.adsBacktest.handoffTitle"), instruction: t("autopilot.adsBacktest.handoffText"), href: META_SYSTEM_USERS, business: s.business, hkey: `ads-pause-right:${s.business}` },
      href: null, hrefLabel: null,
    };
  }
  if (m.has("actions")) return { text: t("autopilot.adsBacktest.needActions"), handoff: null, href: "/marketing/connections", hrefLabel: t("autopilot.adsBacktest.openConnections") };
  if (m.has("caps")) return { text: t("autopilot.adsBacktest.needCaps"), handoff: null, href: TARGETS_HREF(s.business), hrefLabel: t("autopilot.adsBacktest.openTargets") };
  if (m.has("consumer")) return { text: t("autopilot.adsBacktest.notReady"), handoff: null, href: null, hrefLabel: null };
  const waiting = await cardWaiting(s.business);
  return { text: waiting ? t("autopilot.adsBacktest.cardWaits") : t("autopilot.adsBacktest.readyNoCard"), handoff: null, href: waiting ? "/decisions" : null, hrefLabel: waiting ? t("autopilot.adsBacktest.openDecisions") : null };
}

/** Всё для блока на экране. Бизнесы без данных рекламы и без тени не показываем. */
export async function adsPauseView(businesses: Business[] = BUSINESSES, now = new Date()): Promise<AdsPauseDTO> {
  const statuses: PauseStatus[] = [];
  for (const b of BUSINESSES) if (businesses.includes(b)) statuses.push(await adsPauseStatus(b, now));
  const withData = statuses.filter((s) => s.backtest.historyDays > 0 || s.criteria.days > 0);
  const total = combine(withData.map((s) => s.backtest));
  const base = lineOf(total);
  const biz: AdsPauseBizDTO[] = [];
  for (const s of withData) biz.push({ business: s.business, name: NAME[s.business], progress: progressOf(s.criteria), exec: await execLine(s) });
  return { ...base, businesses: biz };
}

