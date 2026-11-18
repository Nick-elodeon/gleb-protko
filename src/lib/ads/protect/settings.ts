/**
 * Settings of the protection (F.1 modes, F.5 whitelists, F.10 rights): thresholds, modes, whitelists and the quiet-hours bypass are
 * changed ONLY by the owner with a fresh step-up (`ads.protect.configure`); every change is audited. A business starts in mode «Только
 * уведомлять» with 4 weeks of calibration (no actions, no quiet-hours bypass). «Автопауза» is per campaign only, and only after
 * calibration AND 14 days of green tracking AND the Autopilot process `ads.protect.pause` at level 4.
 */
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AdPlatform, AdsProtectionSettings, AdsWhitelist, Business, ProtectMode, WhitelistKind } from "@/lib/db/schema";
import type { CanSession } from "@/lib/auth/can";
import { can } from "@/lib/auth/can";
import { UserError } from "@/lib/crm/errors";
import { mutate, userActor, withTx } from "@/lib/mutate";
import { autoModeBlocker } from "./levels";
import { BOUNDS, mergeThresholds, type Thresholds } from "./thresholds";
import { exclusionCidr, parseIp } from "./hits";
import { readKv, writeKv } from "./kv";

export const CALIBRATION_DAYS = 28;
const DAY = 86_400_000;
const S = schema.adsProtectionSettings;
const W = schema.adsWhitelists;

export async function ensureBusinessSettings(business: Business, now = new Date()): Promise<AdsProtectionSettings> {
  const [ex] = await db().select().from(S).where(and(eq(S.business, business), eq(S.scope, "business"), eq(S.platform, ""), eq(S.objectExternalId, "")));
  if (ex) return ex;
  const [row] = await db().insert(S).values({ business, scope: "business", mode: "alert", calibrationUntil: new Date(now.getTime() + CALIBRATION_DAYS * DAY), updatedAt: now })
    .onConflictDoNothing().returning();
  if (row) return row;
  const [again] = await db().select().from(S).where(and(eq(S.business, business), eq(S.scope, "business"), eq(S.platform, ""), eq(S.objectExternalId, "")));
  return again;
}

export type Protection = { biz: AdsProtectionSettings; campaigns: AdsProtectionSettings[]; thresholds: Thresholds; calibrating: boolean };
export async function loadProtection(business: Business, now = new Date()): Promise<Protection> {
  const biz = await ensureBusinessSettings(business, now);
  const campaigns = await db().select().from(S).where(and(eq(S.business, business), eq(S.scope, "campaign")));
  return { biz, campaigns, thresholds: mergeThresholds(biz.thresholds), calibrating: isCalibrating(biz, now) };
}
export const isCalibrating = (biz: Pick<AdsProtectionSettings, "calibrationUntil">, now: Date) => !!biz.calibrationUntil && biz.calibrationUntil.getTime() > now.getTime();
export function campaignSetting(p: Protection, platform: AdPlatform, id: string): AdsProtectionSettings | null {
  return p.campaigns.find((c) => c.platform === platform && c.objectExternalId === id) ?? null;
}
export function modeOf(p: Protection, platform: AdPlatform, id: string): ProtectMode {
  if (p.biz.mode === "off") return "off";
  return campaignSetting(p, platform, id)?.mode ?? p.biz.mode;
}

/** Level of an Autopilot process (`ads.protect.pause` / `ads.protect.ip_exclude` / `ads.protect.revert`); a disabled one acts as level 1. */
export async function processLevel(key: string): Promise<number> {
  const { ruleConfig, getRule } = await import("@/lib/engine/registry");
  await import("./rules");
  if (!getRule(key)) return 1;
  const c = await ruleConfig(key);
  return c.enabled ? c.level : Math.min(1, c.level);
}

/** G14 green 14 days in a row: the 14-day tracking health ending on each of the last 14 days is green. */
export async function trackingGreen14(business: Business, today: string): Promise<boolean> {
  const { trackingHealth } = await import("@/lib/tracking/health");
  const { dayShift } = await import("@/lib/marketing/period");
  for (let i = 0; i < 14; i++) {
    const to = dayShift(today, -i);
    if ((await trackingHealth(business, dayShift(to, -13), to)).level !== "green") return false;
  }
  return true;
}

function assertConfigure(s: CanSession) {
  if (!can(s, "ads.protect.configure")) throw new UserError("Пороги, режимы и белые списки меняет только владелец, подтвердив кодом.", 403);
}

async function audit(s: CanSession, entityId: string, changes: Record<string, [unknown, unknown]>) {
  await withTx((tx) => mutate(tx, { entityType: "ads_protection", entityId, actor: userActor(s.userId), changes }));
}

export type BusinessPatch = { mode?: Exclude<ProtectMode, "auto">; thresholds?: Partial<Record<keyof Thresholds, number>>; autopauseHours?: number; confirmWithinHours?: number; maxPerDay?: number; maxPerWeek?: number; maxPerBusinessDay?: number; endCalibration?: boolean };
export async function setBusinessSettings(s: CanSession, business: Business, patch: BusinessPatch, now = new Date()): Promise<AdsProtectionSettings> {
  assertConfigure(s);
  const cur = await ensureBusinessSettings(business, now);
  if ((patch.mode as string) === "auto") throw new UserError("Автопауза включается только по отдельной кампании.", 422);
  const th = patch.thresholds ? { ...cur.thresholds } : cur.thresholds;
  if (patch.thresholds) for (const [k, v] of Object.entries(patch.thresholds)) {
    if (!(k in BOUNDS) || typeof v !== "number" || !Number.isFinite(v)) continue;
    const [lo, hi] = BOUNDS[k as keyof Thresholds];
    if (v < lo || v > hi) throw new UserError(`Значение «${k}» вне допустимого: от ${lo} до ${hi}.`, 422);
    th[k] = v;
  }
  const hours = patch.autopauseHours ?? cur.autopauseHours;
  if (hours < 1 || hours > 12) throw new UserError("Автопауза: от 1 до 12 часов (окно подтверждения 12 ч).", 422);
  // F.3 [Ф-04]: ≤ 1 autopause per campaign a day, ≤ 3 a week, ≤ 2 per business a day are CEILINGS — the owner may only make them stricter (M4 review)
  const lim = (v: number | undefined, d: number, max: number) => { const x = v ?? d; if (!Number.isInteger(x) || x < 0 || x > max) throw new UserError(`Лимиты автопауз можно только ужесточить: не больше ${max}.`, 422); return x; };
  const next = {
    mode: patch.mode ?? cur.mode, thresholds: th, autopauseHours: hours, confirmWithinHours: Math.min(24, Math.max(hours, patch.confirmWithinHours ?? cur.confirmWithinHours)),
    maxPerDay: lim(patch.maxPerDay, Math.min(cur.maxPerDay, 1), 1), maxPerWeek: lim(patch.maxPerWeek, Math.min(cur.maxPerWeek, 3), 3), maxPerBusinessDay: lim(patch.maxPerBusinessDay, Math.min(cur.maxPerBusinessDay, 2), 2),
    // calibration may be ended early only after 14 days (`04` §4.2: 2–4 weeks)
    calibrationUntil: patch.endCalibration && cur.calibrationUntil && cur.calibrationUntil.getTime() - (CALIBRATION_DAYS - 14) * DAY <= now.getTime() ? now : cur.calibrationUntil,
    updatedBy: s.userId, updatedAt: now,
  };
  if (patch.endCalibration && next.calibrationUntil !== now) throw new UserError("Калибровку можно закончить не раньше чем через 2 недели.", 422);
  const [row] = await db().update(S).set(next).where(eq(S.id, cur.id)).returning();
  await audit(s, `${business}`, { mode: [cur.mode, row.mode], thresholds: [cur.thresholds, row.thresholds], autopauseHours: [cur.autopauseHours, row.autopauseHours] });
  return row;
}

export async function setCampaignMode(s: CanSession, business: Business, platform: AdPlatform, campaignId: string, mode: ProtectMode, opts: { hours?: number; now?: Date } = {}): Promise<AdsProtectionSettings> {
  assertConfigure(s);
  const now = opts.now ?? new Date();
  const [obj] = await db().select().from(schema.adsObjects).where(and(eq(schema.adsObjects.platform, platform), eq(schema.adsObjects.externalId, campaignId), eq(schema.adsObjects.level, "campaign")));
  if (!obj || obj.business !== business) throw new UserError("Кампания не найдена в этом бизнесе.", 422);
  const biz = await ensureBusinessSettings(business, now);
  if (mode === "auto") {
    const { ymd } = await import("@/lib/time");
    const block = autoModeBlocker({ calibrating: isCalibrating(biz, now), calibrationUntil: biz.calibrationUntil, trackingGreen14: await trackingGreen14(business, ymd(now)), processLevel: await processLevel("ads.protect.pause") });
    if (block) throw new UserError(block, 409);
  }
  const hours = opts.hours ?? biz.autopauseHours;
  if (hours < 1 || hours > 12) throw new UserError("Автопауза: от 1 до 12 часов.", 422);
  const [prev] = await db().select().from(S).where(and(eq(S.business, business), eq(S.scope, "campaign"), eq(S.platform, platform), eq(S.objectExternalId, campaignId)));
  const [row] = await db().insert(S).values({ business, scope: "campaign", platform, objectExternalId: campaignId, mode, autopauseHours: hours, updatedBy: s.userId, updatedAt: now })
    .onConflictDoUpdate({ target: [S.business, S.scope, S.platform, S.objectExternalId], set: { mode, autopauseHours: hours, updatedBy: s.userId, updatedAt: now } }).returning();
  await audit(s, `${business}:${platform}:${campaignId}`, { mode: [prev?.mode ?? null, mode], autopauseHours: [prev?.autopauseHours ?? null, hours] });
  return row;
}

// ------------------------------------------------------------------ whitelists (F.5)

export async function listWhitelist(business: Business): Promise<AdsWhitelist[]> {
  return db().select().from(W).where(eq(W.business, business)).orderBy(W.kind, W.createdAt);
}

export async function addWhitelist(s: CanSession, business: Business, w: { kind: WhitelistKind; value: string; validFrom?: Date | null; validTo?: Date | null; note?: string }, now = new Date()): Promise<AdsWhitelist> {
  assertConfigure(s);
  let value = w.value.trim();
  if (w.kind === "ip") { const p = parseIp(value); if (!p) throw new UserError("Неверный IP-адрес.", 422); value = p.norm; }
  if (w.kind === "cidr") { const [ip, bits] = value.split("/"); const p = parseIp(ip); const b = Number(bits); if (!p || !Number.isInteger(b) || b < (p.v === 4 ? 16 : 32) || b > (p.v === 4 ? 32 : 128)) throw new UserError("Подсеть: например 85.254.10.0/24 (не шире /16).", 422); value = `${p.norm}/${b}`; }
  if (w.kind === "period") { if (!w.validFrom || !w.validTo || w.validTo <= w.validFrom) throw new UserError("Период: укажите даты начала и конца.", 422); if (!value) value = "весь бизнес"; }
  if (w.kind === "campaign" && !value) throw new UserError("Укажите кампанию.", 422);
  if (w.kind === "referrer") { value = value.replace(/^https?:\/\//, "").split("/")[0].toLowerCase(); if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(value)) throw new UserError("Домен партнёра, например partner.lv.", 422); }
  const [row] = await db().insert(W).values({ business, kind: w.kind, value, validFrom: w.validFrom ?? null, validTo: w.validTo ?? null, note: (w.note ?? "").slice(0, 200), createdBy: s.userId, createdAt: now }).returning();
  await audit(s, `${business}:whitelist`, { added: [null, `${w.kind}:${w.kind === "ip" || w.kind === "cidr" ? "•••" : value}`] });
  if (w.kind === "ip" || w.kind === "cidr") await markWhitelistedHits(business);
  return row;
}

/** «Это нормально» on an alert (manager or owner of the business): the campaign is whitelisted for 24 h — not the owner's permanent list. */
export async function whitelistCampaignFor(s: CanSession, business: Business, campaignId: string, hours: number, note: string, now = new Date()): Promise<AdsWhitelist> {
  if (!can(s, "ads.propose", { business })) throw new UserError("Отметить «это нормально» могут владелец и менеджер бизнеса.", 403);
  const [row] = await db().insert(W).values({ business, kind: "campaign", value: campaignId, validFrom: now, validTo: new Date(now.getTime() + hours * 3_600_000), note: note.slice(0, 200), createdBy: s.userId, createdAt: now }).returning();
  await audit(s, `${business}:whitelist`, { added: [null, `campaign:${campaignId}:${hours}h`] });
  return row;
}

export async function removeWhitelist(s: CanSession, id: string): Promise<void> {
  assertConfigure(s);
  const [r] = await db().delete(W).where(eq(W.id, id)).returning();
  if (r) await audit(s, `${r.business}:whitelist`, { removed: [`${r.kind}`, null] });
}

/** After a new own IP / subnet: the hits of the last 30 days from it stop counting. */
async function markWhitelistedHits(business: Business) {
  const { revealIp, inCidr } = await import("./hits");
  const H = schema.siteHits;
  const list = await db().select().from(W).where(and(eq(W.business, business), sql`${W.kind} in ('ip','cidr')`));
  const hits = await db().select({ id: H.id, ipCipher: H.ipCipher }).from(H).where(and(eq(H.business, business), eq(H.whitelisted, false), sql`${H.ipCipher} is not null`));
  for (const h of hits) {
    const ip = revealIp(h);
    if (ip && list.some((w) => (w.kind === "ip" ? w.value === ip : inCidr(ip, w.value)))) await db().update(H).set({ whitelisted: true }).where(eq(H.id, h.id));
  }
}

export function activeWhitelist(list: AdsWhitelist[], now: Date) {
  const live = list.filter((w) => (!w.validFrom || w.validFrom <= now) && (!w.validTo || w.validTo > now));
  return {
    campaigns: new Set(live.filter((w) => w.kind === "campaign").map((w) => w.value)),
    period: live.find((w) => w.kind === "period") ?? null,
    referrers: live.filter((w) => w.kind === "referrer").map((w) => w.value),
  };
}

// ------------------------------------------------------------------ quiet-hours bypass (F.3)

export const BYPASS_KEY = "notify.critical_bypass";
export type Bypass = { mkt_alarm: boolean; mkt_autopause: boolean };
export async function getBypass(): Promise<Bypass> {
  const v = await readKv<Partial<Bypass>>(BYPASS_KEY);
  return { mkt_alarm: v?.mkt_alarm ?? true, mkt_autopause: v?.mkt_autopause ?? true };
}
export async function setBypass(s: CanSession, v: Bypass): Promise<void> {
  assertConfigure(s);
  const cur = await getBypass();
  await writeKv(BYPASS_KEY, v);
  await audit(s, "notify.critical_bypass", { mkt_alarm: [cur.mkt_alarm, v.mkt_alarm], mkt_autopause: [cur.mkt_autopause, v.mkt_autopause] });
}

export { exclusionCidr };
