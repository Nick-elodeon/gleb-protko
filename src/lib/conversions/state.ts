/**
 * Conversion destinations and the emergency pause (M6-4 / M6-5; MARKETING-PLAN G.7, §9.4 п.9, `13` P1-19).
 *
 *  - «Пауза всех исходящих конверсий»: the owner or a manager sets it (safe direction, a reason is mandatory); only the owner with a
 *    fresh step-up lifts it. Read straight from the database (no settings cache): a worker in another process sees it at once.
 *  - Destinations: one per business and platform. Creating / changing one (token, dataset, account, mode) is the owner's with a fresh
 *    step-up (`conversions.manage`, the API asks for 2FA). `off → test` any time; `test → live` only after 14 days of test
 *    (`test_event_code` / `validateOnly`), so bad events never train the platforms (`13` §9.4 п.9).
 */
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { ConversionDestination, DestinationMode } from "../db/schema/tracking";
import { HttpError, type Session } from "../auth";
import { assertCan, type CanSession } from "../auth/can";
import { mutate, userActor, withTx } from "../mutate";
import { getSetting, setSetting, clearSettingsCache } from "../settings";
import { saveCredential, revokeCredential } from "../integrations/credentials";

export const TEST_DAYS_BEFORE_LIVE = 14;

/** Uncached: the worker must see a pause set a second ago in the web process. */
export async function isConversionsPaused(): Promise<boolean> {
  const rows = (await db().execute(sql`select value from settings where key = 'tracking' and business is null limit 1`)) as unknown as { value: { conversionsPaused?: boolean } }[];
  return rows[0]?.value?.conversionsPaused === true;
}

export async function setConversionsPaused(s: CanSession, paused: boolean, reason: string): Promise<void> {
  if (paused) assertCan(s, "conversions.pause", {}, "Паузу исходящих конверсий ставят владелец и менеджер.");
  else assertCan(s, "conversions.manage", {}, "Снять паузу может только владелец после подтверждения кодом.");
  if (paused && reason.trim().length < 3) throw new HttpError(422, "Напишите причину паузы.");
  clearSettingsCache();
  const cur = await getSetting("tracking");
  if (cur.conversionsPaused === paused) return;
  await setSetting("tracking", { ...cur, conversionsPaused: paused, pausedBy: paused ? s.userId : null, pausedAt: paused ? new Date().toISOString() : null });
  await withTx((tx) => mutate(tx, { entityType: "settings", entityId: "tracking", action: "status", actor: userActor(s.userId), changes: { conversions_paused: [!paused, paused], reason: [null, reason.trim().slice(0, 300) || null] } }));
}

export type DestinationView = Omit<ConversionDestination, "credentialId"> & { hasCredential: boolean; liveAllowedAt: string | null };
export const toDestinationView = (d: ConversionDestination): DestinationView => {
  const { credentialId, ...rest } = d;
  return { ...rest, hasCredential: Boolean(credentialId), liveAllowedAt: d.testSince ? new Date(d.testSince.getTime() + TEST_DAYS_BEFORE_LIVE * 86_400_000).toISOString() : null };
};

export async function listDestinations(s: Session): Promise<DestinationView[]> {
  assertCan(s, "tracking.manage", {}, "Назначения конверсий видит только владелец.");
  return (await db().select().from(schema.conversionDestinations)).map(toDestinationView);
}

export type DestinationInput = {
  business: Business; platform: "meta" | "google"; externalAccountId: string; loginAccountId?: string | null;
  actions?: Record<string, string>; config?: Record<string, string>; testEventCode?: string | null;
  /** New secret (Meta CAPI token / Google service-account JSON). Omitted = keep the stored one. */
  secret?: string | null;
};

const ACTION_KINDS = ["lead", "qualified", "booked", "attended", "order", "paid"];
const META_NAMES = new Set(["Lead", "LeadSubmitted", "QualifiedLead", "Schedule", "Purchase", "Contact", "off"]);

function checkInput(i: DestinationInput) {
  const acc = i.externalAccountId.trim();
  if (i.platform === "meta" && !/^\d{6,20}$/.test(acc)) throw new HttpError(422, "ID набора данных (dataset/pixel) Meta — только цифры.");
  if (i.platform === "google" && !/^\d{10}$/.test(acc.replace(/-/g, ""))) throw new HttpError(422, "ID аккаунта Google Ads — 10 цифр.");
  for (const [k, v] of Object.entries(i.actions ?? {})) {
    if (!ACTION_KINDS.includes(k)) throw new HttpError(422, `Неизвестный этап: ${k}`);
    if (i.platform === "meta" && !META_NAMES.has(v)) throw new HttpError(422, `Событие Meta не из списка: ${v}`);
    if (i.platform === "google" && v !== "off" && !/^\d{3,20}$/.test(v)) throw new HttpError(422, `ID конверсионного действия Google — цифры (${k}).`);
  }
  for (const [k, v] of Object.entries(i.config ?? {})) {
    if (!["waba_id", "ig_account_id"].includes(k) || !/^\d{5,25}$/.test(v)) throw new HttpError(422, `Параметр ${k} указан неверно.`);
  }
}

/** Create or change a destination. Mode is not changed here (see `setDestinationMode`). */
export async function saveDestination(s: CanSession, i: DestinationInput): Promise<DestinationView> {
  assertCan(s, "conversions.manage", {}, "Назначения конверсий подключает только владелец после подтверждения кодом.");
  checkInput(i);
  const D = schema.conversionDestinations;
  const [before] = await db().select().from(D).where(and(eq(D.business, i.business), eq(D.platform, i.platform)));
  // M6 review (`13` §9.4 п.9): a new dataset / account of a LIVE destination goes through the test again (14 days); a new token of the same one does not
  const newAccount = i.externalAccountId.replace(/-/g, "").trim(), newLogin = i.loginAccountId?.replace(/-/g, "").trim() || null;
  const backToTest = Boolean(before && before.mode === "live" && (before.externalAccountId !== newAccount || (before.loginAccountId ?? null) !== newLogin));
  if (backToTest && i.platform === "meta" && !(i.testEventCode?.trim() || before?.testEventCode)) throw new HttpError(422, "Смена набора данных или аккаунта возвращает назначение в тест: укажите test_event_code.");
  let credentialId = before?.credentialId ?? null;
  if (i.secret) {
    const provider = i.platform === "meta" ? "meta_capi" : "google_datamanager";
    const cred = await saveCredential({ provider, business: i.business, label: `${i.platform} conversions ${i.business}`, authMode: i.platform === "meta" ? "system_user_token" : "service_account", secret: i.secret.trim(), status: "active", actor: userActor(s.userId) });
    if (credentialId) await revokeCredential(credentialId, userActor(s.userId));
    credentialId = cred.id;
  }
  const values = {
    business: i.business, platform: i.platform, externalAccountId: i.externalAccountId.replace(/-/g, "").trim(), loginAccountId: i.loginAccountId?.replace(/-/g, "").trim() || null,
    actions: i.actions ?? before?.actions ?? {}, config: i.config ?? before?.config ?? {}, testEventCode: i.testEventCode?.trim().slice(0, 40) || before?.testEventCode || null,
    credentialId, updatedBy: s.userId, updatedAt: new Date(),
  };
  return withTx(async (tx) => {
    const [row] = before
      ? await tx.update(D).set({ ...values, ...(backToTest ? { mode: "test" as const, testSince: new Date() } : {}) }).where(eq(D.id, before.id)).returning()
      : await tx.insert(D).values({ ...values, mode: "off" }).returning();
    await mutate(tx, {
      entityType: "conversion_destination", entityId: row.id, action: before ? "update" : "create", actor: userActor(s.userId),
      changes: { account: [before?.externalAccountId ?? null, row.externalAccountId], actions: [before?.actions ?? null, row.actions], credential: [Boolean(before?.credentialId), Boolean(row.credentialId)], ...(backToTest ? { mode: ["live", "test"] } : {}) },
    });
    return toDestinationView(row);
  });
}

export async function setDestinationMode(s: CanSession, id: string, mode: DestinationMode, now = new Date()): Promise<DestinationView> {
  assertCan(s, "conversions.manage", {}, "Режим отправки меняет только владелец после подтверждения кодом.");
  const D = schema.conversionDestinations;
  return withTx(async (tx) => {
    const [d] = await tx.select().from(D).where(eq(D.id, id)).for("update");
    if (!d) throw new HttpError(404, "Назначение не найдено.");
    if (mode !== "off" && !d.credentialId) throw new HttpError(422, "Сначала введите токен (Meta) или ключ сервисного аккаунта (Google).");
    if (mode === "test" && d.platform === "meta" && !d.testEventCode) throw new HttpError(422, "Для теста Meta нужен test_event_code из Events Manager: без него события ушли бы в боевой набор данных.");
    if (mode === "live") {
      if (d.mode !== "test" || !d.testSince) throw new HttpError(422, "Сначала две недели тестового режима (Test Events / validateOnly).");
      if (now.getTime() - d.testSince.getTime() < TEST_DAYS_BEFORE_LIVE * 86_400_000) throw new HttpError(422, `Боевой режим доступен после ${TEST_DAYS_BEFORE_LIVE} дней теста (с ${new Date(d.testSince.getTime() + TEST_DAYS_BEFORE_LIVE * 86_400_000).toLocaleDateString("ru-RU")}).`);
    }
    const testSince = mode === "test" ? (d.mode === "test" ? d.testSince : now) : mode === "off" ? null : d.testSince;
    const [row] = await tx.update(D).set({ mode, testSince, updatedBy: s.userId, updatedAt: now }).where(eq(D.id, id)).returning();
    if (d.mode !== mode) await mutate(tx, { entityType: "conversion_destination", entityId: id, action: "status", actor: userActor(s.userId), changes: { mode: [d.mode, mode] } });
    return toDestinationView(row);
  });
}

/** Destinations that may receive events now (flag of the platform on, mode test or live). */
export async function activeDestinations(business: Business, flags: Record<string, boolean>): Promise<ConversionDestination[]> {
  const rows = await db().select().from(schema.conversionDestinations).where(eq(schema.conversionDestinations.business, business));
  return rows.filter((d) => d.mode !== "off" && (d.platform === "meta" ? flags["conversions.meta"] === true : flags["conversions.google"] === true));
}
