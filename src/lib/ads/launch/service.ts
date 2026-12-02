/**
 * Запуск рекламы из панели (перенос из Social Assist): черновик → «Решение: создать на паузе» → создано → «Решение: запустить» → идёт.
 * Правила панели, все на сервере и все проверяются ЕЩЁ РАЗ в момент выполнения (решение могло пролежать дни):
 *   - кабинет привязан к ЭТОМУ бизнесу (`ad_accounts.default_business`), страница и Instagram — подключения ЭТОГО бизнеса; бренды не смешиваются;
 *   - флаг «Действия в кабинетах» (`ads.actions`), режим кабинета («Выключено» / «Только тест» / «Боевой»), аварийный стоп;
 *   - потолок в день и бюджет на месяц владельца (`planLaunch`); текст проходит проверку текстов (обещания здоровья Polar, цены) и
 *     проверку на копию чужой рекламы; люди на картинке — с согласием на платную рекламу (`paid_ads`);
 *   - создаём ВСЁ на паузе; включение — отдельное решение владельца (риск «высокий»: менеджер не утверждает), только на сайте, с кодом 2FA;
 *   - каждый вызов Meta — один, без повторов; что создано — в `steps` и в журнале (`audit_log`); нет ответа → «неизвестно», человек проверяет.
 * Пауза запущенной кампании — безопасное направление: сразу, без решения (как «Стоп»), но тоже в журнале.
 * Автор-владелец: его собственный запрос в «Решениях» — это его «последняя кнопка» (2FA на сайте), второго человека над владельцем нет.
 */
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AdAccount, AdsLaunch, AdsLaunchSpec, AdsLaunchStatus, AdsLaunchStep, Approval, Business } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { NotFound, UserError } from "@/lib/crm/errors";
import { deliverMany } from "@/lib/notify";
import { mutate, SYSTEM, userActor, withTx, type Actor } from "@/lib/mutate";
import { BIZ } from "@/lib/scope";
import { safeMessage } from "@/lib/integrations/redact";
import { resolveTargets } from "@/lib/marketing/targets";
import { ymd } from "@/lib/time";
import { MutationOutcomeUnknown, MutationRejected } from "../providers/types";
import { assertActionsEnabled, ctxFor } from "../actions/platform";
import { isStopped } from "../actions/killswitch";
import { businessDailyCents } from "../actions/context";
import { adParams, adsetParams, campaignParams, creativeParams, launchRows, planLaunch, specHash, specProblems, SpecInput, type LaunchPlan } from "./model";
import { createObject, setStatus, uploadImage } from "./writer";

const L = schema.adsLaunches;
export const LAUNCH_KINDS = { create: "ads.create", launch: "ads.launch" } as const;
const EDITABLE: AdsLaunchStatus[] = ["draft", "pending_create", "create_failed"];

export type LaunchInput = { business: Business; accountId: string; draftId?: string | null; postId?: string | null; spec: SpecInput };

// ------------------------------------------------------------------ context

/** Cabinets of Meta bound to this business (never an unbound one: its money may be another brand's). */
export async function accountsOf(business: Business): Promise<AdAccount[]> {
  return db().select().from(schema.adAccounts).where(and(eq(schema.adAccounts.platform, "meta"), eq(schema.adAccounts.defaultBusiness, business), eq(schema.adAccounts.syncEnabled, true)));
}

async function accountFor(business: Business, accountId: string): Promise<AdAccount> {
  const [a] = await db().select().from(schema.adAccounts).where(and(eq(schema.adAccounts.platform, "meta"), eq(schema.adAccounts.externalId, accountId)));
  if (!a) throw new NotFound("Кабинет не найден.");
  if (a.defaultBusiness !== business) throw new UserError(`Кабинет «${a.name}» не привязан к ${BIZ[business]?.name ?? business}: запускать из него рекламу этого бизнеса нельзя. Привяжите кабинет в «Подключениях».`, 409);
  if (!a.syncEnabled) throw new UserError("Кабинет выключен в «Подключениях».", 409);
  return a;
}

/** Facebook page and Instagram account of THIS business (`social_connections`). No token leaves this function. */
export async function pagesOf(business: Business): Promise<{ pageId: string | null; pageName: string | null; instagramUserId: string | null; instagramName: string | null }> {
  const rows = await db().select({ channel: schema.socialConnections.channel, externalId: schema.socialConnections.externalId, username: schema.socialConnections.username })
    .from(schema.socialConnections).where(and(eq(schema.socialConnections.business, business), eq(schema.socialConnections.status, "active"), inArray(schema.socialConnections.channel, ["facebook", "instagram"])));
  const fb = rows.find((r) => r.channel === "facebook"), ig = rows.find((r) => r.channel === "instagram");
  return { pageId: fb?.externalId ?? null, pageName: fb?.username ?? null, instagramUserId: ig?.externalId ?? null, instagramName: ig?.username ?? null };
}

/** Spend of the business since the 1st of the month (ad level rows of the sync; cents). */
export async function monthSpentCents(business: Business, today: string): Promise<number> {
  const S = schema.adsStatsDaily;
  const [r] = await db().select({ s: sql<number>`coalesce(sum(${S.spendCents}), 0)::int` }).from(S).where(and(eq(S.business, business), eq(S.level, "ad"), gte(S.date, `${today.slice(0, 7)}-01`)));
  return r?.s ?? 0;
}

/** Can this token create ads (`ads_management`)? Only a yes / no leaves the panel, never the key. */
export async function canWrite(account: Pick<AdAccount, "credentialId">): Promise<boolean> {
  if (!account.credentialId) return false;
  const [c] = await db().select({ scopes: schema.integrationCredentials.scopes }).from(schema.integrationCredentials).where(eq(schema.integrationCredentials.id, account.credentialId));
  return (c?.scopes ?? []).includes("ads_management");
}

async function planFor(l: Pick<AdsLaunch, "business" | "spec">, account: AdAccount, activating: boolean, now: Date): Promise<LaunchPlan> {
  const today = ymd(now);
  const t = await resolveTargets(l.business, today);
  const ceiling = t.values.dailyCapCents && t.values.dailyCapCents > 0 ? t.values.dailyCapCents : null;
  const monthly = !t.assumed.monthlyBudgetCents && t.values.monthlyBudgetCents && t.values.monthlyBudgetCents > 0 ? t.values.monthlyBudgetCents : null;
  return planLaunch({
    spec: l.spec, currency: account.currency, mode: account.mutationsMode, isTestAccount: account.isTest, stopped: await isStopped(l.business),
    ceilingDailyCents: ceiling, monthlyBudgetCents: monthly, businessDailyCents: await businessDailyCents(l.business), monthSpentCents: await monthSpentCents(l.business, today),
    activating, today,
  });
}

function mayPrepare(s: Session, business: Business): void {
  if (!s.businesses.includes(business) || !can(s, "ads.propose", { business })) throw new UserError("Готовить рекламу могут владелец и менеджер этого бизнеса.", 403);
}

async function load(id: string): Promise<AdsLaunch> {
  const [l] = await db().select().from(L).where(eq(L.id, id));
  if (!l) throw new NotFound("Запуск не найден.");
  return l;
}
async function loadFor(s: Session, id: string): Promise<AdsLaunch> {
  const l = await load(id);
  if (!s.businesses.includes(l.business)) throw new NotFound("Запуск не найден.");
  return l;
}

// ------------------------------------------------------------------ draft

/** The picture must be an image of a post of THIS business (no asset of another brand by id). */
async function assertImage(business: Business, assetId: string, postId: string | null): Promise<void> {
  const [a] = await db().select({ kind: schema.assets.kind, mime: schema.assets.mime }).from(schema.assets).where(eq(schema.assets.id, assetId));
  if (!a) throw new UserError("Картинка не найдена.", 422);
  if (!/^image\/(jpeg|png|webp)$/i.test(a.mime)) throw new UserError("Для запуска из панели нужна картинка (JPG, PNG или WebP). Видео пока загружайте в Ads Manager.", 422);
  const P = schema.posts;
  const own = await db().select({ id: P.id }).from(P).where(and(eq(P.business, business), postId ? eq(P.id, postId) : sql`true`,
    sql`(${P.outputAssetIds} @> ${JSON.stringify([assetId])}::jsonb or ${P.coverAssetId} = ${assetId}::uuid)`)).limit(1);
  if (!own.length) throw new UserError("Эта картинка не из постов этого бизнеса.", 422);
}

export async function saveLaunch(s: Session, i: LaunchInput, launchId?: string, now = new Date()): Promise<AdsLaunch> {
  mayPrepare(s, i.business);
  const account = await accountFor(i.business, i.accountId);
  const parsed = SpecInput.parse(i.spec);
  if (i.postId) {
    const [p] = await db().select({ business: schema.posts.business }).from(schema.posts).where(eq(schema.posts.id, i.postId));
    if (!p || p.business !== i.business) throw new UserError("Пост другого бизнеса.", 422);
  }
  if (i.draftId) {
    const [d] = await db().select({ business: schema.adCreativeDrafts.business }).from(schema.adCreativeDrafts).where(eq(schema.adCreativeDrafts.id, i.draftId));
    if (!d || d.business !== i.business) throw new UserError("Черновик объявления другого бизнеса.", 422);
  }
  await assertImage(i.business, parsed.imageAssetId, i.postId ?? null);
  const pg = await pagesOf(i.business);
  // a plain page address gets the UTM template of the panel (`08` §2.1), the same as «Для объявления» drafts
  if (!/[?&]utm_source=/.test(parsed.link)) {
    const { landingWithUtm } = await import("@/lib/marketing/ad-drafts");
    parsed.link = landingWithUtm(parsed.link, "meta", parsed.campaignName.trim().toLowerCase(), i.postId ? `post_${i.postId.slice(0, 8)}` : "panel");
  }
  const spec: AdsLaunchSpec = {
    ...parsed, campaignName: parsed.campaignName.trim(), pageId: pg.pageId ?? "", instagramUserId: pg.instagramUserId,
    payer: parsed.payer || account.payerEntity || "", beneficiary: parsed.beneficiary || BIZ[i.business]?.name || "",
  } as AdsLaunchSpec;
  const hash = specHash(spec);
  const maxSpend = spec.dailyBudgetCents * Math.max(0, Math.round((Date.parse(`${spec.endDate}T00:00:00Z`) - Date.parse(`${spec.startDate}T00:00:00Z`)) / 86_400_000) + 1);
  return withTx(async (tx) => {
    if (launchId) {
      const [cur] = await tx.select().from(L).where(eq(L.id, launchId)).for("update");
      if (!cur || cur.business !== i.business) throw new NotFound("Запуск не найден.");
      if (!EDITABLE.includes(cur.status)) throw new UserError("Кампания уже создана в кабинете: менять её можно в Ads Manager или подготовить новую.", 409);
      if (cur.status === "pending_create" && cur.createApprovalId) await closePending(tx, cur.createApprovalId, s.userId, "Запуск изменён: нужно новое решение", now);
      const [row] = await tx.update(L).set({ accountId: account.externalId, draftId: i.draftId ?? cur.draftId, postId: i.postId ?? cur.postId, spec, specHash: hash, maxSpendCents: maxSpend, status: "draft", createApprovalId: null, errorRedacted: null, updatedAt: now }).where(eq(L.id, cur.id)).returning();
      await mutate(tx, { entityType: "ads_launch", entityId: row.id, actor: userActor(s.userId), changes: { specHash: [cur.specHash, hash], status: [cur.status, "draft"] } });
      return row;
    }
    const [row] = await tx.insert(L).values({ business: i.business, accountId: account.externalId, draftId: i.draftId ?? null, postId: i.postId ?? null, spec, specHash: hash, maxSpendCents: maxSpend, status: "draft", createdBy: s.userId, createdAt: now, updatedAt: now }).returning();
    await mutate(tx, { entityType: "ads_launch", entityId: row.id, action: "create", actor: userActor(s.userId), changes: { status: [null, "draft"], business: [null, row.business], account: [null, row.accountId] } });
    return row;
  });
}

async function closePending(tx: Parameters<Parameters<typeof withTx>[0]>[0], approvalId: string, by: string | null, reason: string, now: Date) {
  const [ap] = await tx.update(schema.approvals).set({ status: "superseded", closedReason: reason, decidedAt: now, decidedBy: by, decidedVia: "web" })
    .where(and(eq(schema.approvals.id, approvalId), eq(schema.approvals.status, "pending"))).returning();
  if (ap) {
    await tx.update(schema.notifications).set({ resolvedAt: now }).where(and(eq(schema.notifications.entityType, "approval"), eq(schema.notifications.entityId, ap.id)));
    await mutate(tx, { entityType: "approval", entityId: ap.id, actor: userActor(by), changes: { status: ["pending", "superseded"] } });
  }
}

/** Text checks of the panel: blocking lint findings (Polar health promises, prices) and copies of competitors' ads. */
export async function textProblems(l: Pick<AdsLaunch, "business" | "spec" | "postId">, now = new Date()): Promise<string[]> {
  const { lintName, lintText } = await import("@/lib/marketing/creative/lint");
  const { copyFindings } = await import("@/lib/competitors/copy-check");
  const text = [l.spec.headline, l.spec.primaryText, l.spec.description].filter(Boolean).join("\n");
  const f = [...lintText({ business: l.business, text, forAd: true }), ...lintName("campaign", l.spec.campaignName.replace(/_/g, " ")), ...(await copyFindings(l.business, text, now))].filter((x) => x.level === "block");
  const out = f.slice(0, 3).map((x) => x.message);
  if (l.postId) {
    const { checkMaterials, postMaterialIds } = await import("@/lib/pool/consent");
    const gate = await checkMaterials(await postMaterialIds(l.postId), "paid_ads", now);
    for (const g of gate) if (!g.outcome.ok) out.push(`Материал поста: ${g.outcome.text}`);
  }
  return out;
}

// ------------------------------------------------------------------ approvals

export async function launchVersion(id: string): Promise<string | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [l] = await db().select({ h: L.specHash, s: L.status }).from(L).where(eq(L.id, id));
  return l && l.s !== "cancelled" ? l.h : null;
}

async function ask(s: Session, l: AdsLaunch, phase: "create" | "launch", account: AdAccount, plan: LaunchPlan, now: Date): Promise<{ approvalId: string }> {
  const { requestApproval } = await import("@/lib/approvals/service");
  const activating = phase === "launch";
  const rows = launchRows(l.spec, plan, { activating, accountName: `${account.name} (${account.externalId})` });
  const biz = BIZ[l.business]?.name ?? l.business;
  const res = await withTx(async (tx) => {
    const from: AdsLaunchStatus[] = activating ? ["created", "paused", "launch_failed"] : ["draft", "create_failed"];
    const [cur] = await tx.select().from(L).where(eq(L.id, l.id)).for("update");
    if (!cur || !from.includes(cur.status) || cur.specHash !== l.specHash) throw new UserError("Запуск изменился: обновите страницу.", 409);
    const ap = await requestApproval(tx, {
      kind: LAUNCH_KINDS[phase], entity: { type: "ads_launch", id: l.id }, entityVersion: l.specHash,
      title: `${biz} · Meta «${l.spec.campaignName.slice(0, 60)}»: ${activating ? "запустить рекламу" : "создать рекламу на паузе"}`,
      summary: rows.map(([k, v]) => `${k}: ${v}`).join(" · ").slice(0, 900),
      payload: { launchId: l.id, specHash: l.specHash, phase }, preview: { rows, warnings: plan.warnings, note: activating ? "Начнёт тратить деньги сразу после «Да». Поставить на паузу можно в панели одной кнопкой." : "В кабинете появится кампания на паузе. Денег не тратит, пока вы отдельно не нажмёте «Запустить»." },
      // high: only the owner decides (a manager's approve limit does not apply); web + 2FA (ads.* kinds), never Telegram
      risk: "high", amountCents: plan.maxSpendCents, reversible: true,
      requestedBy: s.role === "owner" ? null : s.userId, business: l.business, why: activating ? "Запустить подготовленную рекламу" : "Создать рекламу из панели",
      checks: [{ label: "Перед отправкой всё проверим заново: потолки, стоп, режим кабинета", ok: true }, ...plan.warnings.map((w) => ({ label: w, ok: true }))], now,
    });
    await tx.update(L).set(activating ? { status: "pending_launch", launchApprovalId: ap.id, updatedAt: now } : { status: "pending_create", createApprovalId: ap.id, updatedAt: now }).where(eq(L.id, l.id));
    await mutate(tx, { entityType: "ads_launch", entityId: l.id, actor: userActor(s.userId), changes: { status: [cur.status, activating ? "pending_launch" : "pending_create"], approval: [null, ap.id] } });
    return ap;
  });
  await deliverMany(res.notificationIds);
  return { approvalId: res.id };
}

/** «Отправить на решение: создать на паузе». Nothing reaches Meta here. */
export async function requestCreate(s: Session, id: string, now = new Date()): Promise<{ approvalId: string; plan: LaunchPlan }> {
  const l = await loadFor(s, id);
  mayPrepare(s, l.business);
  await assertActionsEnabled("meta");
  const account = await accountFor(l.business, l.accountId);
  if (!(await canWrite(account))) throw new UserError("У ключа доступа Meta нет права создавать рекламу (ads_management). Владелец выдаёт его в Meta Business и вводит ключ заново.", 409);
  const problems = [...specProblems(l.spec, ymd(now)), ...(await textProblems(l, now))];
  if (problems.length) throw new UserError(problems.join(" "), 422);
  const plan = await planFor(l, account, false, now);
  if (plan.blockers.length) throw new UserError(plan.blockers.join(" "), 409);
  return { ...(await ask(s, l, "create", account, plan, now)), plan };
}

/** «Отправить на решение: запустить». Nothing reaches Meta here. */
export async function requestLaunch(s: Session, id: string, now = new Date()): Promise<{ approvalId: string; plan: LaunchPlan }> {
  const l = await loadFor(s, id);
  mayPrepare(s, l.business);
  await assertActionsEnabled("meta");
  if (!["created", "paused", "launch_failed"].includes(l.status) || !l.campaignId || !l.adsetId || !l.adId) throw new UserError("Сначала кампания должна быть создана на паузе.", 409);
  const account = await accountFor(l.business, l.accountId);
  const plan = await planFor(l, account, true, now);
  if (plan.blockers.length) throw new UserError(plan.blockers.join(" "), 409);
  return { ...(await ask(s, l, "launch", account, plan, now)), plan };
}

// ------------------------------------------------------------------ execution (run of the approvals)

async function step(id: string, st: AdsLaunchStep, patch: Partial<typeof L.$inferInsert> = {}) {
  await db().update(L).set({ ...patch, steps: sql`${L.steps} || ${JSON.stringify([st])}::jsonb`, updatedAt: new Date() }).where(eq(L.id, id));
}

async function claim(id: string, from: AdsLaunchStatus, to: AdsLaunchStatus, hash: string): Promise<AdsLaunch | null> {
  const [row] = await db().update(L).set({ status: to, updatedAt: new Date() }).where(and(eq(L.id, id), eq(L.status, from), eq(L.specHash, hash))).returning();
  return row ?? null;
}

async function finish(l: AdsLaunch, to: AdsLaunchStatus, actor: Actor, extra: Partial<typeof L.$inferInsert> = {}) {
  await db().update(L).set({ status: to, updatedAt: new Date(), ...extra }).where(eq(L.id, l.id));
  await withTx((tx) => mutate(tx, { entityType: "ads_launch", entityId: l.id, actor, changes: { status: [l.status, to], ...(extra.errorRedacted ? { error: [null, extra.errorRedacted] } : {}) } })).catch(() => undefined);
}

/** Everything that must still hold at the moment of the call. Returns the reason not to send (null = may). */
async function recheck(l: AdsLaunch, activating: boolean, now: Date): Promise<{ blocked: string | null; account: AdAccount | null }> {
  try { await assertActionsEnabled("meta"); } catch (e) { return { blocked: (e as Error).message, account: null }; }
  let account: AdAccount;
  try { account = await accountFor(l.business, l.accountId); } catch (e) { return { blocked: (e as Error).message, account: null }; }
  if (!activating) {
    const pg = await pagesOf(l.business);
    if (!pg.pageId || pg.pageId !== l.spec.pageId) return { blocked: "Страница Facebook этого бизнеса изменилась: подготовьте запуск заново.", account };
    const problems = [...specProblems(l.spec, ymd(now)), ...(await textProblems(l, now))];
    if (problems.length) return { blocked: problems[0]!, account };
  }
  const plan = await planFor(l, account, activating, now);
  if (plan.blockers.length) return { blocked: plan.blockers[0]!, account };
  return { blocked: null, account };
}

const msgOf = (e: unknown, token: string) => safeMessage(e, [token], 400);

/** `ads.create`: upload the picture, create campaign → ad set → creative → ad, ALL PAUSED. One call each, no retries. */
export async function executeCreate(ap: Approval): Promise<void> {
  const p = ap.payload as { launchId?: string; specHash?: string };
  if (!p.launchId || !p.specHash) throw new Error("В решении нет запуска.");
  const actor = userActor(ap.decidedBy);
  const now = new Date();
  const cur = await load(p.launchId);
  if (cur.business !== ap.business) throw new Error("Бизнес решения и запуска не совпадают: ничего не отправлено.");
  const l = await claim(p.launchId, "pending_create", "creating", p.specHash);
  if (!l) {
    if (cur.status === "created" || cur.status === "creating") return;
    throw new Error("Запуск изменился после запроса решения: ничего не отправлено. Отправьте заново.");
  }
  const { blocked, account } = await recheck(l, false, now);
  if (blocked || !account) { await finish(l, "draft", actor, { errorRedacted: `Не отправлено: ${blocked}`.slice(0, 500), createApprovalId: null }); throw new Error(`Не отправлено: ${blocked}`); }
  const ctx = await ctxFor(account);
  const ids: { image?: string; campaign?: string; adset?: string; creative?: string; ad?: string } = {};
  try {
    const [asset] = await db().select().from(schema.assets).where(eq(schema.assets.id, l.spec.imageAssetId));
    if (!asset) throw new MutationRejected("Картинка удалена из панели.");
    const { getObject } = await import("@/lib/storage");
    const bytes = (await getObject(asset.storageKey)).toString("base64");
    const img = await uploadImage(ctx, bytes, `${l.spec.campaignName}`);
    ids.image = img.hash; await step(l.id, { at: new Date().toISOString(), step: "image", ok: true, id: img.hash, requestId: img.requestId }, { imageHash: img.hash });
    const c = await createObject(ctx, "campaigns", campaignParams(l.spec));
    if (!c.id) throw new MutationOutcomeUnknown("Meta не вернула номер кампании.");
    ids.campaign = c.id; await step(l.id, { at: new Date().toISOString(), step: "campaign", ok: true, id: c.id, requestId: c.requestId }, { campaignId: c.id });
    const s = await createObject(ctx, "adsets", adsetParams(l.spec, c.id, now));
    if (!s.id) throw new MutationOutcomeUnknown("Meta не вернула номер группы.");
    ids.adset = s.id; await step(l.id, { at: new Date().toISOString(), step: "adset", ok: true, id: s.id, requestId: s.requestId }, { adsetId: s.id });
    const cr = await createObject(ctx, "adcreatives", creativeParams(l.spec, img.hash));
    if (!cr.id) throw new MutationOutcomeUnknown("Meta не вернула номер креатива.");
    ids.creative = cr.id; await step(l.id, { at: new Date().toISOString(), step: "creative", ok: true, id: cr.id, requestId: cr.requestId }, { creativeId: cr.id });
    const ad = await createObject(ctx, "ads", adParams(l.spec, s.id, cr.id));
    if (!ad.id) throw new MutationOutcomeUnknown("Meta не вернула номер объявления.");
    ids.ad = ad.id; await step(l.id, { at: new Date().toISOString(), step: "ad", ok: true, id: ad.id, requestId: ad.requestId }, { adId: ad.id });
  } catch (e) {
    const msg = msgOf(e, ctx.token);
    const unknown = !(e instanceof MutationRejected);
    await step(l.id, { at: new Date().toISOString(), step: "error", ok: false, message: msg });
    const made = Object.entries(ids).filter(([k]) => k !== "image").map(([k, v]) => `${k}: ${v}`).join(", ");
    const text = `${unknown ? "Результат неизвестен" : "Meta отказала"}: ${msg}${made ? ` Уже создано (на паузе): ${made}.` : ""}`;
    await finish(l, unknown ? "create_unknown" : "create_failed", actor, { errorRedacted: text.slice(0, 900) });
    throw new Error(`${text}${unknown ? " Повторно панель не отправит: проверьте кабинет." : ""}`);
  }
  await finish(l, "created", actor, { createdInCabinetAt: new Date(), errorRedacted: null });
  try { const { enqueue, Q } = await import("@/lib/queue"); await enqueue(Q.adsSyncMeta, { job: "structure", accountId: account.externalId }, { singletonKey: `launch-sync:${l.id}` }); } catch { /* the nightly sync finds it */ }
}

/** Read the three objects before switching them on: they must exist, be paused and keep the approved budget. */
async function checkCreated(ctx: Awaited<ReturnType<typeof ctxFor>>, l: AdsLaunch): Promise<string | null> {
  const { graphBase, metaCallFull } = await import("@/lib/integrations/http");
  const read = async (id: string, fields: string) => (await metaCallFull<Record<string, unknown>>(graphBase("facebook"), "GET", id, { fields }, ctx.token)).data;
  const s = await read(l.adsetId!, "id,status,daily_budget,end_time");
  if (String(s.status ?? "") !== "PAUSED") return "Группа объявлений уже не на паузе: её меняли в кабинете. Проверьте её в Ads Manager.";
  if (String(s.daily_budget ?? "") !== String(l.spec.dailyBudgetCents)) return "Бюджет группы в кабинете отличается от утверждённого: ничего не включено.";
  const c = await read(l.campaignId!, "id,status");
  if (!["PAUSED", "ACTIVE"].includes(String(c.status ?? ""))) return "Кампания в кабинете удалена или в архиве.";
  return null;
}

/** `ads.launch`: switch ad → ad set → campaign to ACTIVE (the campaign last: until then nothing is shown and nothing is spent). */
export async function executeLaunch(ap: Approval): Promise<void> {
  const p = ap.payload as { launchId?: string; specHash?: string };
  if (!p.launchId || !p.specHash) throw new Error("В решении нет запуска.");
  const actor = userActor(ap.decidedBy);
  const now = new Date();
  const cur = await load(p.launchId);
  if (cur.business !== ap.business) throw new Error("Бизнес решения и запуска не совпадают: ничего не отправлено.");
  const l = await claim(p.launchId, "pending_launch", "launching", p.specHash);
  if (!l) { if (cur.status === "active" || cur.status === "launching") return; throw new Error("Запуск изменился после запроса решения: ничего не отправлено."); }
  const back = async (why: string) => { await finish(l, "created", actor, { errorRedacted: `Не включено: ${why}`.slice(0, 500), launchApprovalId: null }); throw new Error(`Не включено: ${why}`); };
  const { blocked, account } = await recheck(l, true, now);
  if (blocked || !account) return back(blocked ?? "кабинет недоступен");
  const ctx = await ctxFor(account);
  try { const bad = await checkCreated(ctx, l); if (bad) return back(bad); }
  catch (e) { return back(`не удалось перечитать кампанию: ${msgOf(e, ctx.token)}`); }
  let level = "ad";
  try {
    for (const [lv, id] of [["ad", l.adId], ["adset", l.adsetId], ["campaign", l.campaignId]] as const) {
      level = lv;
      const r = await setStatus(ctx, id!, "ACTIVE");
      await step(l.id, { at: new Date().toISOString(), step: `activate_${lv}`, ok: true, id, requestId: r.requestId });
    }
  } catch (e) {
    const msg = msgOf(e, ctx.token);
    const unknown = !(e instanceof MutationRejected);
    await step(l.id, { at: new Date().toISOString(), step: `activate_${level}`, ok: false, message: msg });
    // the campaign is switched on last: a failure before it leaves nothing showing
    const text = level === "campaign" && unknown ? `Результат неизвестен: ${msg} Кампания могла включиться — проверьте в Ads Manager или нажмите «Пауза».` : `Не включено (${level}): ${msg}`;
    await finish(l, level === "campaign" && unknown ? "launch_unknown" : "launch_failed", actor, { errorRedacted: text.slice(0, 900) });
    throw new Error(text);
  }
  await finish(l, "active", actor, { launchedAt: new Date(), errorRedacted: null });
}

/** «Пауза»: the safe direction — at once, no decision (works under the kill switch too). Logged. */
export async function pauseLaunch(s: Session, id: string): Promise<AdsLaunch> {
  const l = await loadFor(s, id);
  if (!can(s, "ads.propose", { business: l.business }) && !can(s, "ads.killswitch.set", { business: l.business })) throw new UserError("Нет прав на эту рекламу.", 403);
  if (!l.campaignId || !["active", "launch_unknown", "launch_failed", "launching"].includes(l.status)) throw new UserError("Кампания не запущена.", 409);
  const [account] = await db().select().from(schema.adAccounts).where(and(eq(schema.adAccounts.platform, "meta"), eq(schema.adAccounts.externalId, l.accountId)));
  if (!account) throw new NotFound("Кабинет не найден.");
  const ctx = await ctxFor(account);
  try { const r = await setStatus(ctx, l.campaignId, "PAUSED"); await step(l.id, { at: new Date().toISOString(), step: "pause_campaign", ok: true, id: l.campaignId, requestId: r.requestId }); }
  catch (e) { const msg = msgOf(e, ctx.token); await step(l.id, { at: new Date().toISOString(), step: "pause_campaign", ok: false, message: msg }); throw new UserError(`Пауза не поставлена: ${msg} Поставьте паузу в Ads Manager или нажмите «Стоп».`, 409); }
  await finish(l, "paused", userActor(s.userId), { pausedAt: new Date() });
  return { ...l, status: "paused" };
}

/** «Отменить» before anything was created. */
export async function cancelLaunch(s: Session, id: string, now = new Date()): Promise<void> {
  const l = await loadFor(s, id);
  mayPrepare(s, l.business);
  if (!EDITABLE.includes(l.status)) throw new UserError("Кампания уже создана: поставьте её на паузу.", 409);
  await withTx(async (tx) => {
    if (l.createApprovalId) await closePending(tx, l.createApprovalId, s.userId, "Запуск отменён", now);
    await tx.update(L).set({ status: "cancelled", updatedAt: now }).where(eq(L.id, l.id));
    await mutate(tx, { entityType: "ads_launch", entityId: l.id, actor: userActor(s.userId), changes: { status: [l.status, "cancelled"] } });
  });
}

/** A decision that was rejected / expired / superseded returns its launch to the previous step (read on every list). */
export async function settleLaunches(businesses: Business[]): Promise<void> {
  if (!businesses.length) return;
  const rows = await db().select({ id: L.id, status: L.status, c: L.createApprovalId, l: L.launchApprovalId }).from(L).where(and(inArray(L.business, businesses), inArray(L.status, ["pending_create", "pending_launch"])));
  for (const r of rows) {
    const apId = r.status === "pending_create" ? r.c : r.l;
    const [ap] = apId ? await db().select({ status: schema.approvals.status }).from(schema.approvals).where(eq(schema.approvals.id, apId)) : [];
    if (ap && ap.status === "pending") continue;
    if (ap && ap.status === "approved") continue; // the run is on its way
    const to: AdsLaunchStatus = r.status === "pending_create" ? "draft" : "created";
    await db().update(L).set({ status: to, updatedAt: new Date(), ...(r.status === "pending_create" ? { createApprovalId: null } : { launchApprovalId: null }) }).where(and(eq(L.id, r.id), eq(L.status, r.status)));
    await withTx((tx) => mutate(tx, { entityType: "ads_launch", entityId: r.id, actor: SYSTEM, changes: { status: [r.status, to], reason: [null, `решение: ${ap?.status ?? "нет"}`] } })).catch(() => undefined);
  }
}

export async function listLaunches(s: Session, businesses: Business[], limit = 30): Promise<AdsLaunch[]> {
  const mine = businesses.filter((b) => s.businesses.includes(b) && can(s, "ads.read", { business: b }));
  if (!mine.length) return [];
  await settleLaunches(mine);
  return db().select().from(L).where(and(inArray(L.business, mine), sql`${L.status} <> 'cancelled'`)).orderBy(sql`${L.updatedAt} desc`).limit(limit);
}

export { planFor };
