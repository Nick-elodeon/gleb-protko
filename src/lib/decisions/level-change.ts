/**
 * `rule.level_change` отдельной карточкой (03-spec §4.3, §7.4): после 10 «Да» подряд без правок по одной функции система
 * предлагает «Решать такое без меня?». Уровень меняется только после «Да» владельца (`kindSpec('rule.level_change').run`).
 *
 *   levelChangeFor(fn, business)       чистая проверка + запись карточки (повтор по тому же ряду «Да» карточку не плодит)
 *   afterYes(approvalIds)              зовёт `decide()` / `decideBatch()` после «Да»: проверяет функции этих карточек
 *   requestLevelChangeNow(session, id) пункт ⋯ «Решать такое без меня»: то же, но без счёта «Да»
 *
 * Не предлагаем то, что невозможно: действие нельзя отменить после выполнения (публикация, КП, ответ клиенту), деньги и данные
 * (возврат, скидка, расход, закрытие месяца, удаление), сами карточки уровней. С внешним эффектом: только при включённом
 * `ai.autonomy` и режиме «Смело» (та же таблица случаев `computeTier`, что решает уровень на деле).
 */
import { and, desc, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { NotFound } from "@/lib/crm/errors";
import { withTx } from "@/lib/mutate";
import { deliverMany } from "@/lib/notify";
import { computeTier, fnSpec, FN_SPECS, getAutonomyLimits, levelKey } from "@/lib/ai/loop/autonomy";
import { aiAutonomyOn, aiLoopOn } from "@/lib/ai/loop/flags";
import { FN_TITLE } from "@/lib/ai/loop/shadow";
import { requestApproval } from "@/lib/approvals/service";
import { kindLabel } from "@/lib/approvals/kind-text";
import { t as tl, normalizeLocale, type Locale } from "@/i18n";

export const STREAK = 10;
/** Эти функции под «Решать без меня» не выносятся никогда. */
/**
 * Деньги, сообщения клиентам, КП и счета, включение и бюджет рекламы, данные, сами уровни — только по «Да» владельца.
 * Неизвестный вид и вид без исполнителя уровня 4 тоже не предлагаются (`levelAllowed`).
 */
const NEVER = /^(rule\.|ai\.(apply|lesson)|month\.|data\.|refund|discount|expense|payment|invoice|bank\.|money\.|outbox\.|message\.|reply\.|campaign\.|quote\.|lead\.(send|message)|ads\.(resume|enable|start|unpause|budget|bid|emergency|ip_exclude|autopause|create|launch)|mkt\.(resume|enable|budget|launch))/;

const P = () => schema.aiProposals;
const bizCond = (b: Business | null) => (b ? eq(P().business, b) : isNull(P().business));

export type Streak = { n: number; firstAt: Date | null };

/** Сколько последних решений по функции подряд — «Да» без правок и без комментария (не больше STREAK). */
export async function streakOf(fn: string, business: Business | null): Promise<Streak> {
  const rows = await db().select({ status: P().status, edit: P().decisionEdit, comment: P().decisionComment, at: P().decidedAt }).from(P())
    .where(and(eq(P().fn, fn), bizCond(business), isNotNull(P().decidedAt), ne(P().decidedVia, "system"))).orderBy(desc(P().decidedAt)).limit(STREAK);
  let n = 0, firstAt: Date | null = null;
  for (const r of rows) {
    const clean = (r.status === "approved" || r.status === "done") && !r.edit && !(r.comment ?? "").trim();
    if (!clean) break;
    n++; firstAt = r.at;
  }
  return { n, firstAt };
}

async function currentLevel(fn: string, business: Business | null): Promise<number> {
  const rows = await db().select().from(schema.automationRules).where(eq(schema.automationRules.key, levelKey(fn)));
  const row = rows.find((r) => r.business === (business ?? "")) ?? rows.find((r) => r.business === "");
  return row ? (row.enabled ? row.level : 0) : fnSpec(fn).defaultLevel;
}

export type LevelVerdict = { ok: true } | { ok: false; reason: string };

/** Можно ли вообще предложить «без вашего Да» для функции. Слова причины годятся для показа владельцу. */
export async function levelAllowed(fn: string, business: Business | null): Promise<LevelVerdict> {
  if (NEVER.test(fn)) return { ok: false, reason: "Деньги, сообщения клиентам, реклама и данные — только по вашему «Да»." };
  const spec = fnSpec(fn); // неизвестный вид — наружу и необратимо
  if (spec.effect === "external_irreversible") return { ok: false, reason: "Это нельзя отменить после выполнения, поэтому ИИ всегда будет спрашивать." };
  // Уровень 4 ставим только там, где его читает исполнитель.
  if (!FN_SPECS[fn]?.selfDo) return { ok: false, reason: "ИИ пока не умеет делать это сам: будет спрашивать вас." };
  if (!(await aiLoopOn())) return { ok: false, reason: "ИИ-контур выключен: самостоятельных действий нет." };
  // Автопауза рекламы: только там, где есть реальный исполнитель (право ads_management, ads.actions, потолки, читающий уровень код).
  if (fn === "ads.pause") {
    if (!business) return { ok: false, reason: tl("autopilot.adsBacktest.reasonNeedBusiness") };
    const ex = await (await import("@/lib/ads/backtest/readiness")).adsPauseExecutor(business);
    if (!ex.ok) return { ok: false, reason: tl("autopilot.adsBacktest.reasonNoExecutor") };
  }
  if ((await currentLevel(fn, business)) >= 4) return { ok: false, reason: "ИИ уже делает это сам." };
  if (spec.effect === "external_reversible" && !(await aiAutonomyOn())) return { ok: false, reason: "Самостоятельные действия наружу сейчас выключены." };
  const limits = await getAutonomyLimits();
  const t = computeTier({ fn, effect: spec.effect, configured: 4, preset: limits.preset, autonomyFlag: await aiAutonomyOn(), stopped: false, outboundPaused: false, night: false, requireReview: false });
  if (t.tier < 4) return { ok: false, reason: t.reason ?? "Сейчас этот режим недоступен." };
  return { ok: true };
}

const titleOf = (fn: string) => FN_TITLE[fn] ?? kindLabel(fn);
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

async function openCard(fn: string, business: Business | null): Promise<boolean> {
  const A = schema.approvals;
  const rows = await db().select({ id: A.id }).from(A).where(and(eq(A.kind, "rule.level_change"), eq(A.status, "pending"), sql`${A.payload}->>'fn' = ${fn}`, business ? eq(A.business, business) : isNull(A.business))).limit(1);
  return rows.length > 0;
}

/** Вы уже ответили «Нет» на такой вопрос за последние 30 дней: не спрашиваем снова. */
async function recentlyDeclined(fn: string, business: Business | null, now: Date): Promise<boolean> {
  const A = schema.approvals;
  const rows = await db().select({ id: A.id }).from(A).where(and(eq(A.kind, "rule.level_change"), eq(A.status, "rejected"), sql`${A.payload}->>'fn' = ${fn}`,
    sql`${A.decidedAt} > ${new Date(now.getTime() - 30 * 86_400_000).toISOString()}::timestamptz`, business ? eq(A.business, business) : isNull(A.business))).limit(1);
  return rows.length > 0;
}

/** Записать карточку «Разрешить ИИ … без вашего Да?». Повтор с тем же ключом возвращает ту же карточку. */
async function createCard(fn: string, business: Business | null, key: string, why: string, n: number, o: { title?: string; checks?: { label: string; ok: boolean }[] } = {}): Promise<{ id: string; created: boolean }> {
  const name = titleOf(fn);
  const spec = fnSpec(fn);
  const limits = await getAutonomyLimits();
  const outward = spec.effect === "external_reversible";
  const [existing] = await db().select({ id: schema.approvals.id }).from(schema.approvals).where(eq(schema.approvals.dedupeKey, key));
  if (existing) return { id: existing.id, created: false };
  const from = await currentLevel(fn, business);
  const r = await withTx((tx) => requestApproval(tx, {
    kind: "rule.level_change", entity: null, business, title: short(o.title ?? `Разрешить ИИ «${name}» без вашего Да?`, 90),
    summary: `${why} Если разрешить, ИИ будет делать это сам и записывать каждое действие в журнал.${outward ? ` Отменить можно в течение ${limits.messages.undoMinutes} мин.` : ""}`,
    payload: { fn, business, fromLevel: from, toLevel: 4, name }, preview: { process: name, from: "спрашивать вас", to: "делать самому" },
    why, risk: "medium", reversible: true, requestedBy: null, assigneeRole: "owner", dedupeKey: key,
    checks: [...(o.checks ?? [{ label: n >= STREAK ? `${n} «Да» подряд без правок` : "Вы сами попросили это", ok: true }]), ...(outward ? [{ label: "Действия наружу разрешены: режим «Смело»", ok: true }] : [])],
  }));
  await deliverMany(r.notificationIds).catch(() => undefined);
  return { id: r.id, created: true };
}

/** Язык владельца для текстов карточки, созданной воркером. */
async function ownerLocale(): Promise<Locale> {
  const [o] = await db().select({ l: schema.users.locale }).from(schema.users).where(eq(schema.users.role, "owner")).limit(1);
  return normalizeLocale(o?.l);
}

/**
 * Карточка «Пусть ИИ сам ставит на паузу убыточное?» по критериям §7.4 (тень + backtest). Зовёт `adsPauseLevelCheck`,
 * только когда критерии выполнены И исполнитель есть; `levelAllowed` проверяет это ещё раз (и режим «Смело», и `ai.autonomy`).
 * Одна карточка на бизнес в сутки; «Нет» молчит 30 дней. Возвращает id новой карточки или null.
 */
export async function requestAdsPauseLevelCard(business: Business, c: { days: number; n: number; precision: number | null; worseRate: number | null }, now = new Date()): Promise<string | null> {
  const fn = "ads.pause";
  if (!(await levelAllowed(fn, business)).ok) return null;
  if (await openCard(fn, business) || await recentlyDeclined(fn, business, now)) return null;
  const { withLocale } = await import("@/i18n/server");
  const pct = (x: number | null) => (x === null ? "—" : String(Math.round(x * 100)));
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Riga" }).format(now);
  // текст карточки — на языке владельца (воркер пишет её вне запроса)
  const text = withLocale(await ownerLocale(), () => ({
    title: tl("autopilot.adsBacktest.cardTitle"),
    why: tl("autopilot.adsBacktest.cardWhy", { n: c.n, days: c.days, precision: pct(c.precision), worse: pct(c.worseRate) }),
    checks: [
      { label: tl("autopilot.adsBacktest.cardCheckCases", { n: c.n }), ok: true },
      { label: tl("autopilot.adsBacktest.cardCheckRight", { precision: pct(c.precision) }), ok: true },
      { label: tl("autopilot.adsBacktest.cardCheckCaps"), ok: true },
    ],
  }));
  const r = await createCard(fn, business, `level:${fn}:${business}:crit:${day}`, text.why, 0, { title: text.title, checks: text.checks });
  return r.created ? r.id : null;
}

/** После 10 «Да» подряд: положить карточку. Возвращает id карточки или null (рано, нельзя или уже спрашивали). */
export async function levelChangeFor(fn: string, business: Business | null, now = new Date()): Promise<string | null> {
  if (NEVER.test(fn)) return null;
  const st = await streakOf(fn, business);
  if (st.n < STREAK || !st.firstAt) return null;
  if (!(await levelAllowed(fn, business)).ok) return null;
  if (await openCard(fn, business) || await recentlyDeclined(fn, business, now)) return null;
  const key = `level:${fn}:${business ?? "all"}:${st.firstAt.getTime()}`;
  const r = await createCard(fn, business, key, `Вы ответили «Да» ${STREAK} раз подряд без правок и комментариев.`, st.n);
  return r.created ? r.id : null;
}

/** Вызвать после «Да» (одиночного или пакетом): проверяет функции этих карточек. Никогда не роняет решение. */
export async function afterYes(approvalIds: string[]): Promise<string[]> {
  const made: string[] = [];
  try {
    if (!approvalIds.length) return made;
    const rows = await db().select({ fn: P().fn, business: P().business }).from(P()).where(inArray(P().approvalId, approvalIds));
    const seen = new Set<string>();
    for (const r of rows) {
      const k = `${r.fn}|${r.business ?? ""}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const id = await levelChangeFor(r.fn, r.business);
      if (id) made.push(id);
    }
  } catch (e) { console.error("[level-change]", (e as Error).message); }
  return made;
}

/** Обход всех функций, у которых набралось 10 «Да» подряд (для воркера; `afterYes` закрывает обычный случай). */
export async function levelChangeSweep(): Promise<string[]> {
  const rows = await db().select({ fn: P().fn, business: P().business, n: sql<number>`count(*)::int` }).from(P())
    .where(and(isNotNull(P().decidedAt), inArray(P().status, ["approved", "done"]))).groupBy(P().fn, P().business).having(sql`count(*) >= ${STREAK}`);
  const made: string[] = [];
  for (const r of rows) { const id = await levelChangeFor(r.fn, r.business); if (id) made.push(id); }
  return made;
}

/** Пункт ⋯ «Решать такое без меня» на карточке: то же предложение сразу, без счёта «Да». */
export async function requestLevelChangeNow(approvalId: string, now = new Date()): Promise<{ ok: true; id: string; message: string } | { ok: false; message: string }> {
  const [a] = await db().select({ kind: schema.approvals.kind, business: schema.approvals.business }).from(schema.approvals).where(eq(schema.approvals.id, approvalId));
  if (!a) throw new NotFound("Карточка не найдена.");
  const [p] = await db().select({ fn: P().fn }).from(P()).where(eq(P().approvalId, approvalId));
  const fn = p?.fn ?? a.kind;
  const v = await levelAllowed(fn, a.business);
  if (!v.ok) return { ok: false, message: v.reason };
  if (await openCard(fn, a.business)) return { ok: false, message: "Такой вопрос уже ждёт вас в ленте." };
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Riga" }).format(now);
  const r = await createCard(fn, a.business, `level:${fn}:${a.business ?? "all"}:ask:${day}`, "Вы попросили не спрашивать вас об этом.", 0);
  return { ok: true, id: r.id, message: r.created ? "Готово: вопрос появится в ленте." : "Такой вопрос уже есть." };
}

/** Выполнение «Да» на карточке уровня: ставит уровень 4 для функции. Вызывает `kindSpec('rule.level_change').run`. */
export async function applyLevelChange(payload: Record<string, unknown>, actorId: string | null): Promise<void> {
  const fn = typeof payload.fn === "string" ? payload.fn : null;
  if (!fn) return; // карточка процесса автопилота (`ruleKey`): её применяет движок
  const business = payload.business === "polar" || payload.business === "homestory" ? (payload.business as Business) : null;
  if (!(await levelAllowed(fn, business)).ok) return; // условия изменились, пока карточка ждала: уровень не меняем
  const { setFnLevel } = await import("@/lib/ai/loop/levels");
  await setFnLevel(fn, business, 4, actorId, "Вы разрешили без вашего Да");
}
