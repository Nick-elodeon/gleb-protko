/**
 * Consents of pool materials BY PURPOSE (M1-11; 11-legal §1.4, MARKETING-PLAN A «Решения владельца»).
 *
 *  - Quick mark of a shoot «люди согласны» (bot button / panel): scope `photo_organic`, basis `verbal_logged`, version of the sign
 *    (`sign:v1`), time, author. Enough ONLY for organic posts and the site. It never covers ads and never opens AI.
 *  - Paid ads: scope `photo_paid_ads`, a PERSON's own consent (`written_form` | `online_checkbox`), given on a personal link
 *    (`/pc/<token>`, LV/RU/EN, version, revocable by the same link) or entered by staff from a written form. One per recognisable person.
 *  - AI: `ai_processing` is a separate purpose and is OFF by default; whether a photo may be shown to a model is decided by
 *    `aiMayDescribe` (pool/gate.ts) — a consent mark never changes that.
 *  - Minors (`minors_possible`): hard block for ads and AI; publishing only with a guardian's written/online consent.
 *  - Revocation: material → `hold`, tasks «снять публикацию» (SLA 3 working days) for every post that uses it, a task to pause every
 *    ad creative that uses it (the «Решение» on the ad lands in M3 with the ads module), the journal keeps the proof.
 *  - Validity 24 months; a renewal task 30 days before.
 */
import { and, desc, eq, gt, inArray, isNull, lte, ne, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { MaterialConsent, MaterialConsentBasis, MaterialConsentScope, MaterialItem } from "../db/schema/pool";
import { grantConsent, revokeConsent } from "../consent/service";
import { createLink, type CreatedLink } from "../links";
import { mutate, withTx, type Actor, type Tx, SYSTEM } from "../mutate";
import { createTaskOnce } from "../crm/tasks";
import { CONSENT_MONTHS, PAID_ADS_VERSION, REVOKE_SLA_WORKDAYS, RENEWAL_NOTICE_DAYS, SIGN_VERSION, type ConsentLang } from "./consent-text";

export type Purpose = "organic" | "paid_ads";
export type GateCode =
  | "on_hold" | "sensitive" | "rights" | "rights_paid" | "minors_ads" | "minors_no_guardian" | "people_unknown"
  | "people_no_consent" | "people_no_personal_consent" | "people_missing_persons" | "source_deleted";
export type GateOutcome = { ok: true } | { ok: false; code: GateCode; text: string };

export type GateMaterialLike = Pick<MaterialItem, "kind" | "state" | "holdReason" | "deletedAt" | "sensitive" | "minorsPossible" | "peopleState"
  | "rights" | "rightsUntil" | "rightsConfirmedAt" | "sourceState">;
export type ConsentLike = Pick<MaterialConsent, "scope" | "basis" | "contactId" | "guardian" | "validUntil" | "revokedAt">;

export const BLOCK_TEXT: Record<GateCode, string> = {
  on_hold: "Материал на удержании или в корзине.",
  sensitive: "В подписи или заметке данные о здоровье: нужна ручная проверка.",
  rights: "Права на материал не подтверждены (пересланное или неизвестный источник): подтвердите права.",
  rights_paid: "Для рекламы нужны свои материалы, фото из стока с лицензией или с разрешением клиента.",
  minors_ads: "Возможно, на фото ребёнок: реклама и ИИ запрещены.",
  minors_no_guardian: "Возможно, на фото ребёнок: публикация только с письменным согласием родителя.",
  people_unknown: "Не отмечено, есть ли на фото люди: отметьте «без людей» или «есть люди».",
  people_no_consent: "На фото люди, а съёмка не отмечена как «люди согласны».",
  people_no_personal_consent: "Для рекламы нужно согласие каждого человека в кадре (персональная ссылка). Быстрой отметки съёмки для рекламы недостаточно.",
  people_missing_persons: "Не все приглашённые дали согласие на рекламу.",
  source_deleted: "Файл удалён у источника, копии нет.",
};

const block = (code: GateCode): GateOutcome => ({ ok: false, code, text: BLOCK_TEXT[code] });
const validNow = (c: ConsentLike, now: Date) => !c.revokedAt && c.validUntil.getTime() > now.getTime();

/**
 * Pure decision: may this material go into a post (`organic`) or into an ad creative (`paid_ads`)?
 * `unconsentedInvited` = invited participants of its shoot who have no paid-ads consent (see {@link whoDidNotConsent}).
 */
export function gateMaterial(m: GateMaterialLike, consents: readonly ConsentLike[], purpose: Purpose, opts: { now?: Date; unconsentedInvited?: number } = {}): GateOutcome {
  const now = opts.now ?? new Date();
  if (m.deletedAt || m.state === "hold" || m.state === "trashed") return block("on_hold");
  if (m.sourceState === "deleted" && m.state !== "ready") return block("source_deleted");
  if (m.kind === "text" || m.kind === "voice") return { ok: true };
  if (m.sensitive) return block("sensitive");
  const rightsOk = m.rights === "own" || m.rights === "client_ugc_permission" || m.rights === "stock_licensed";
  const confirmed = !!m.rightsConfirmedAt;
  if (!rightsOk && !confirmed) return block("rights");
  if (m.rights === "stock_licensed" && m.rightsUntil && new Date(`${m.rightsUntil}T23:59:59Z`).getTime() < now.getTime()) return block("rights");
  if (purpose === "paid_ads" && !(rightsOk || (confirmed && m.rights !== "third_party" && m.rights !== "unknown"))) return block("rights_paid");
  if (m.minorsPossible) {
    if (purpose === "paid_ads") return block("minors_ads");
    const guardian = consents.some((c) => c.scope === "photo_organic" && c.guardian && c.basis !== "verbal_logged" && validNow(c, now));
    if (!guardian) return block("minors_no_guardian");
  }
  if (m.peopleState === "unknown") return block("people_unknown");
  if (m.peopleState === "none") return { ok: true };
  if (purpose === "organic") {
    return consents.some((c) => c.scope === "photo_organic" && validNow(c, now)) ? { ok: true } : block("people_no_consent");
  }
  // paid ads: a person's own written / online consent; a verbal mark never counts.
  const personal = consents.some((c) => c.scope === "photo_paid_ads" && c.contactId && (c.basis === "written_form" || c.basis === "online_checkbox") && validNow(c, now));
  if (!personal) return block("people_no_personal_consent");
  if ((opts.unconsentedInvited ?? 0) > 0) return block("people_missing_persons");
  return { ok: true };
}

// ------------------------------------------------------------------ loading

type Q = Tx | ReturnType<typeof db>;

export async function consentsFor(q: Q, materialIds: string[]): Promise<Map<string, MaterialConsent[]>> {
  const out = new Map<string, MaterialConsent[]>();
  if (!materialIds.length) return out;
  const rows = await q.select().from(schema.materialConsents).where(inArray(schema.materialConsents.materialId, materialIds));
  for (const r of rows) (out.get(r.materialId) ?? out.set(r.materialId, []).get(r.materialId)!).push(r);
  return out;
}

/** Collection ids of materials (a material can be in several shoots; the first is its shoot). */
async function collectionsOf(q: Q, materialIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!materialIds.length) return out;
  const rows = await q.select().from(schema.materialCollectionItems).where(inArray(schema.materialCollectionItems.materialId, materialIds));
  for (const r of rows) if (!out.has(r.materialId)) out.set(r.materialId, r.collectionId);
  return out;
}

export type MaterialCheck = { id: string; outcome: GateOutcome };

/** Gate of many materials at once (list screens, post approval, ad creative). */
export async function checkMaterials(materialIds: string[], purpose: Purpose, now = new Date(), q: Q = db()): Promise<MaterialCheck[]> {
  if (!materialIds.length) return [];
  const rows = await q.select().from(schema.materialItems).where(inArray(schema.materialItems.id, materialIds));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const cons = await consentsFor(q, materialIds);
  const coll = purpose === "paid_ads" ? await collectionsOf(q, materialIds) : new Map<string, string>();
  const missing = new Map<string, number>();
  for (const cid of new Set(coll.values())) missing.set(cid, (await whoDidNotConsent(cid, q)).filter((p) => p.status !== "granted").length);
  return materialIds.map((id) => {
    const m = byId.get(id);
    if (!m) return { id, outcome: block("on_hold") };
    return { id, outcome: gateMaterial(m, cons.get(id) ?? [], purpose, { now, unconsentedInvited: coll.get(id) ? missing.get(coll.get(id)!) ?? 0 : 0 }) };
  });
}

/** Materials a post uses (`material_usages`, plus a fallback through its source assets and frames for posts made before usages existed). */
export async function postMaterialIds(postId: string, q: Q = db()): Promise<string[]> {
  const ids = new Set<string>();
  for (const u of await q.select({ m: schema.materialUsages.materialId }).from(schema.materialUsages)
    .where(and(eq(schema.materialUsages.postId, postId), ne(schema.materialUsages.role, "ad_creative")))) ids.add(u.m);
  const [p] = await q.select({ src: schema.posts.sourceAssetIds, frames: schema.posts.frames }).from(schema.posts).where(eq(schema.posts.id, postId));
  const assetIds = new Set<string>([...(p?.src ?? []), ...((p?.frames ?? []) as { assetId?: string | null }[]).map((f) => f.assetId ?? "").filter(Boolean)]);
  if (assetIds.size) {
    for (const r of await q.select({ id: schema.materialItems.id }).from(schema.materialItems)
      .where(and(inArray(schema.materialItems.assetId, [...assetIds]), isNull(schema.materialItems.deletedAt)))) ids.add(r.id);
  }
  return [...ids];
}

export class MaterialBlockedError extends Error {
  httpStatus = 422;
  constructor(public readonly blocked: { id: string; code: GateCode; text: string }[]) {
    super(`Нельзя использовать материал: ${blocked[0].text}${blocked.length > 1 ? ` (и ещё ${blocked.length - 1})` : ""}`);
  }
}

/** Publication gate (organic): a post with a photo of people without the shoot's «люди согласны», with unchecked people or minors does not go out. */
export async function assertPostMaterialsAllowed(postId: string, now = new Date()): Promise<void> {
  const checks = await checkMaterials(await postMaterialIds(postId), "organic", now);
  const bad = checks.filter((c): c is { id: string; outcome: Extract<GateOutcome, { ok: false }> } => !c.outcome.ok)
    .map((c) => ({ id: c.id, code: c.outcome.code, text: c.outcome.text }));
  if (bad.length) throw new MaterialBlockedError(bad);
}

/** Ad creative gate (paid): per person, verbal marks do not count. Used by the studio step 2 «объявление» and by M3 (publishing a creative). */
export async function assertAdMaterialAllowed(materialId: string, now = new Date()): Promise<void> {
  const [c] = await checkMaterials([materialId], "paid_ads", now);
  if (!c.outcome.ok) throw new MaterialBlockedError([{ id: materialId, code: c.outcome.code, text: c.outcome.text }]);
}

// ------------------------------------------------------------------ readiness (inbox → ready)

/** Inbox materials that pass the organic gate become `ready`; `ad_ready` follows the paid gate (readiness score ≥ 80 arrives with M2). */
export async function refreshReadiness(tx: Tx, materialIds: string[], now = new Date()): Promise<number> {
  if (!materialIds.length) return 0;
  const org = await checkMaterials(materialIds, "organic", now, tx);
  const paid = await checkMaterials(materialIds, "paid_ads", now, tx);
  const paidOk = new Map(paid.map((c) => [c.id, c.outcome.ok]));
  let ready = 0;
  for (const c of org) {
    const [m] = await tx.select({ state: schema.materialItems.state, kind: schema.materialItems.kind }).from(schema.materialItems).where(eq(schema.materialItems.id, c.id));
    if (!m) continue;
    const patch: Partial<typeof schema.materialItems.$inferInsert> = { adReady: (paidOk.get(c.id) ?? false) && m.kind !== "text" && m.kind !== "voice" };
    if (m.state === "inbox" && c.outcome.ok && m.kind !== "text") { patch.state = "ready"; ready++; }
    await tx.update(schema.materialItems).set({ ...patch, updatedAt: now }).where(eq(schema.materialItems.id, c.id));
  }
  return ready;
}

// ------------------------------------------------------------------ the quick mark of a shoot

const addMonths = (d: Date, n: number) => { const x = new Date(d); x.setUTCMonth(x.getUTCMonth() + n); return x; };
export const consentValidUntil = (from: Date) => addMonths(from, CONSENT_MONTHS);

export async function collectionMaterialIds(q: Q, collectionId: string): Promise<string[]> {
  return (await q.select({ id: schema.materialCollectionItems.materialId }).from(schema.materialCollectionItems)
    .where(eq(schema.materialCollectionItems.collectionId, collectionId))).map((r) => r.id);
}

/** One `photo_organic` / `verbal_logged` row for a material of a marked shoot (idempotent: a valid one is kept). */
export async function addQuickMarkRow(tx: Tx, materialId: string, collectionId: string, by: Actor, now = new Date()): Promise<boolean> {
  const [have] = await tx.select({ id: schema.materialConsents.id }).from(schema.materialConsents).where(and(
    eq(schema.materialConsents.materialId, materialId), eq(schema.materialConsents.collectionId, collectionId),
    eq(schema.materialConsents.scope, "photo_organic"), eq(schema.materialConsents.basis, "verbal_logged"),
    isNull(schema.materialConsents.revokedAt), gt(schema.materialConsents.validUntil, now)));
  if (have) return false;
  await tx.insert(schema.materialConsents).values({
    materialId, collectionId, scope: "photo_organic", basis: "verbal_logged", policyVersion: SIGN_VERSION,
    obtainedBy: by.kind === "user" ? by.id ?? null : null, obtainedAt: now, validUntil: consentValidUntil(now),
  });
  return true;
}

/**
 * «Люди согласны» for a whole shoot, one tap. Writes one organic/verbal row per material (version of the sign, time, author) and marks the
 * shoot. The owner's own word, so it is valid for organic only. Materials of the shoot that now pass the gate become `ready`.
 */
export async function markCollectionPeopleOk(collectionId: string, by: Actor, now = new Date()): Promise<{ materials: number; ready: number }> {
  return withTx(async (tx) => {
    const [c] = await tx.select().from(schema.materialCollections).where(eq(schema.materialCollections.id, collectionId)).for("update");
    if (!c) throw new Error("Съёмка не найдена");
    const ids = await collectionMaterialIds(tx, collectionId);
    for (const id of ids) await addQuickMarkRow(tx, id, collectionId, by, now);
    await tx.update(schema.materialCollections).set({
      peopleOk: true, peopleOkBy: by.kind === "user" ? by.id ?? null : null, peopleOkAt: now, consentScope: "photo_organic",
    }).where(eq(schema.materialCollections.id, collectionId));
    // Materials that were put on hold only because the previous mark was removed come back to the inbox for a new decision.
    await tx.update(schema.materialItems).set({ state: "inbox", holdReason: null, updatedAt: now })
      .where(and(inArray(schema.materialItems.id, ids.length ? ids : ["00000000-0000-0000-0000-000000000000"]), eq(schema.materialItems.state, "hold"), eq(schema.materialItems.holdReason, "quick_mark_removed")));
    const ready = await refreshReadiness(tx, ids, now);
    await mutate(tx, { entityType: "material_collection", entityId: collectionId, actor: by, changes: { people_ok: [c.peopleOk, true] } });
    return { materials: ids.length, ready };
  });
}

/** Remove the mark: its rows are revoked; materials with people that have no other valid organic consent go to `hold` with tasks to take posts down. */
export async function unmarkCollectionPeopleOk(collectionId: string, by: Actor, reason = "Отметка «люди согласны» снята", now = new Date()) {
  return withTx(async (tx) => {
    const [c] = await tx.select().from(schema.materialCollections).where(eq(schema.materialCollections.id, collectionId)).for("update");
    if (!c) throw new Error("Съёмка не найдена");
    const ids = await collectionMaterialIds(tx, collectionId);
    await tx.update(schema.materialConsents).set({ revokedAt: now, revokedBy: by.id ?? by.kind, revokeReason: reason })
      .where(and(eq(schema.materialConsents.collectionId, collectionId), eq(schema.materialConsents.basis, "verbal_logged"), isNull(schema.materialConsents.revokedAt)));
    await tx.update(schema.materialCollections).set({ peopleOk: false, peopleOkBy: null, peopleOkAt: null }).where(eq(schema.materialCollections.id, collectionId));
    const held = await holdUnlessConsented(tx, ids, "quick_mark_removed", reason, by, now);
    await mutate(tx, { entityType: "material_collection", entityId: collectionId, actor: by, changes: { people_ok: [c.peopleOk, false] } });
    return { materials: ids.length, held };
  });
}

/** Materials with people and no valid organic consent left → hold + effects (tasks, posts back to draft). */
async function holdUnlessConsented(tx: Tx, ids: string[], code: string, reason: string, by: Actor, now: Date): Promise<number> {
  if (!ids.length) return 0;
  const rows = await tx.select().from(schema.materialItems).where(inArray(schema.materialItems.id, ids));
  const cons = await consentsFor(tx, ids);
  const toHold = rows.filter((m) => m.peopleState !== "none" && m.state !== "trashed" && m.kind !== "text" && m.kind !== "voice"
    && !(cons.get(m.id) ?? []).some((c) => c.scope === "photo_organic" && validNow(c, now)));
  if (!toHold.length) return 0;
  await tx.update(schema.materialItems).set({ state: "hold", holdReason: code, updatedAt: now }).where(inArray(schema.materialItems.id, toHold.map((m) => m.id)));
  await applyRevocationEffects(tx, toHold.map((m) => m.id), { reason, by, now });
  return toHold.length;
}

// ------------------------------------------------------------------ personal consents (ads)

export type PersonalConsentInput = {
  contactId: string;
  scope: Extract<MaterialConsentScope, "photo_paid_ads" | "photo_organic" | "ai_processing">;
  basis: Exclude<MaterialConsentBasis, "verbal_logged">;
  /** Shoot whose materials the consent covers (all of them), or explicit materials. */
  collectionId?: string | null;
  materialIds?: string[];
  textVersion?: string;
  source: "link" | "staff";
  guardian?: boolean;
  actor: Actor;
  evidence?: Record<string, unknown>;
  now?: Date;
};

/** A person's own consent: one `consent_records` row (the journal) + a `material_consents` row per material of the shoot. */
export async function grantPersonalConsent(i: PersonalConsentInput): Promise<{ recordId: string; materials: number }> {
  return withTx((tx) => grantPersonalConsentTx(tx, i));
}

/** Same, inside the caller's transaction (the public link POST writes its own audit rows in one transaction). */
export async function grantPersonalConsentTx(tx: Tx, i: PersonalConsentInput): Promise<{ recordId: string; materials: number }> {
  const now = i.now ?? new Date();
  {
    const g = await grantConsent(tx, i.contactId, {
      purpose: i.scope, channel: i.source === "link" ? "web" : "in_person", source: i.source, textVersion: i.textVersion ?? PAID_ADS_VERSION, actor: i.actor,
      evidence: { basis: i.basis, collectionId: i.collectionId ?? null, guardian: !!i.guardian, ...(i.evidence ?? {}) },
    });
    const ids = i.materialIds ?? (i.collectionId ? await collectionMaterialIds(tx, i.collectionId) : []);
    let n = 0;
    for (const materialId of ids) {
      const [have] = await tx.select({ id: schema.materialConsents.id }).from(schema.materialConsents).where(and(
        eq(schema.materialConsents.materialId, materialId), eq(schema.materialConsents.contactId, i.contactId), eq(schema.materialConsents.scope, i.scope), isNull(schema.materialConsents.revokedAt)));
      if (have) continue;
      await tx.insert(schema.materialConsents).values({
        materialId, collectionId: i.collectionId ?? null, consentRecordId: g.record.id, contactId: i.contactId, scope: i.scope, basis: i.basis,
        policyVersion: i.textVersion ?? PAID_ADS_VERSION, obtainedBy: i.actor.kind === "user" ? i.actor.id ?? null : null, obtainedAt: now,
        validUntil: consentValidUntil(now), guardian: !!i.guardian,
      });
      n++;
    }
    await refreshReadiness(tx, ids, now);
    return { recordId: g.record.id, materials: n };
  }
}

/** Withdraw a person's consent (by link or by hand): the journal gets a «withdrawn» row, every material of theirs goes to `hold`, tasks follow. */
export async function revokePersonalConsent(contactId: string, scope: MaterialConsentScope, actor: Actor, reason: string, now = new Date()): Promise<{ materials: number }> {
  return withTx((tx) => revokePersonalConsentTx(tx, contactId, scope, actor, reason, now));
}

export async function revokePersonalConsentTx(tx: Tx, contactId: string, scope: MaterialConsentScope, actor: Actor, reason: string, now = new Date()): Promise<{ materials: number }> {
  {
    await revokeConsent(tx, contactId, { purpose: scope, source: actor.kind === "client_link" ? "link" : "staff", channel: "web", actor, evidence: { reason } }).catch(() => undefined);
    const rows = await tx.update(schema.materialConsents).set({ revokedAt: now, revokedBy: actor.id ?? actor.kind, revokeReason: reason })
      .where(and(eq(schema.materialConsents.contactId, contactId), eq(schema.materialConsents.scope, scope), isNull(schema.materialConsents.revokedAt)))
      .returning({ materialId: schema.materialConsents.materialId });
    const ids = [...new Set(rows.map((r) => r.materialId))];
    if (ids.length) {
      await tx.update(schema.materialItems).set({ state: "hold", holdReason: `consent_revoked:${scope}`, updatedAt: now })
        .where(and(inArray(schema.materialItems.id, ids), ne(schema.materialItems.state, "trashed")));
      await applyRevocationEffects(tx, ids, { reason: `Согласие отозвано (${scope === "photo_paid_ads" ? "реклама" : scope === "ai_processing" ? "ИИ" : "соцсети"})`, by: actor, now });
    }
    await mutate(tx, { entityType: "contact", entityId: contactId, actor, changes: { [`photo_consent.${scope}`]: ["granted", "withdrawn"] } });
    return { materials: ids.length };
  }
}

// ------------------------------------------------------------------ revocation effects

/** `n` working days (Mon–Fri) after `from`, at 12:00 UTC. */
export function addWorkingDays(from: Date, n: number): Date {
  const d = new Date(from);
  let left = n;
  while (left > 0) { d.setUTCDate(d.getUTCDate() + 1); const wd = d.getUTCDay(); if (wd !== 0 && wd !== 6) left--; }
  return d;
}

async function ownerId(tx: Tx): Promise<string | null> {
  const [o] = await tx.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.role, "owner"), eq(schema.users.active, true))).limit(1);
  return o?.id ?? null;
}

/**
 * What follows when a material loses its consent (call in the same transaction, after the material is on `hold`):
 *  - posts that are NOT out yet (draft … scheduled) go back to `draft` and their queued deliveries are cancelled;
 *  - for every post that uses the material a task «Снять публикацию» to the owner, due in 3 working days (once per post + material);
 *  - for every ad creative that uses it a task «Поставить объявление на паузу» (the «Решение» arrives with M3).
 */
export async function applyRevocationEffects(tx: Tx, materialIds: string[], o: { reason: string; by: Actor; now?: Date }): Promise<{ postTasks: number; adTasks: number }> {
  const now = o.now ?? new Date();
  const due = addWorkingDays(now, REVOKE_SLA_WORKDAYS);
  const owner = await ownerId(tx);
  let postTasks = 0, adTasks = 0;
  const usages = await tx.select().from(schema.materialUsages).where(inArray(schema.materialUsages.materialId, materialIds));
  for (const u of usages) {
    if (u.role === "ad_creative") {
      const t = await createTaskOnce(tx, {
        title: "Поставить объявление на паузу: фото без действующего согласия", description: `${o.reason}. Материал использован в рекламе${u.adObjectId ? ` (объявление ${u.adObjectId})` : ""}. Срок исполнения: 3 рабочих дня.`,
        assigneeId: owner, dueAt: due, priority: "high", refKey: `consent-revoke:ad:${u.materialId}:${u.adObjectId ?? u.id}`,
      }, o.by.kind === "user" ? o.by : SYSTEM);
      if (t) adTasks++;
      continue;
    }
    if (!u.postId) continue;
    const [p] = await tx.select({ id: schema.posts.id, status: schema.posts.status, business: schema.posts.business, caption: schema.posts.caption }).from(schema.posts).where(eq(schema.posts.id, u.postId));
    if (!p) continue;
    if (p.status === "published") {
      const t = await createTaskOnce(tx, {
        title: "Снять публикацию: согласие отозвано", description: `${o.reason}. Пост «${(p.caption || "").slice(0, 80)}» содержит этот материал. Срок исполнения: 3 рабочих дня.`,
        business: p.business, assigneeId: owner, dueAt: due, priority: "high", refKey: `consent-revoke:post:${u.materialId}:${p.id}`,
        subjectType: "post", subjectId: p.id,
      }, o.by.kind === "user" ? o.by : SYSTEM);
      if (t) postTasks++;
    } else if (["pending_approval", "ready", "approved", "scheduled", "failed"].includes(p.status)) {
      await tx.update(schema.posts).set({ status: "draft", updatedAt: now, error: "Материал снят с использования: согласие отозвано или отметка снята" }).where(eq(schema.posts.id, p.id));
      await tx.update(schema.publicationDeliveries).set({ status: "cancelled", error: o.reason, errorCode: "cancelled", finishedAt: now })
        .where(and(eq(schema.publicationDeliveries.postId, p.id), eq(schema.publicationDeliveries.status, "queued")));
      await tx.insert(schema.postEvents).values({ postId: p.id, type: "consent_hold", message: o.reason, actor: "system" });
    }
  }
  return { postTasks, adTasks };
}

// ------------------------------------------------------------------ personal links and the «who has not consented» list

export type Invited = { contactId: string; name: string; status: "granted" | "withdrawn" | "pending"; linkId: string };

/** People invited to a shoot with a personal link and where each stands (the list «кто не дал согласия»). */
export async function whoDidNotConsent(collectionId: string, q: Q = db(), scope: MaterialConsentScope = "photo_paid_ads"): Promise<Invited[]> {
  const L = schema.clientLinks;
  const links = await q.select().from(L).where(and(eq(L.purpose, "photo_consent"), sql`${L.data}->>'collectionId' = ${collectionId}`, sql`${L.contactId} is not null`));
  const out: Invited[] = [];
  const seen = new Set<string>();
  for (const l of links) {
    if (!l.contactId || seen.has(l.contactId)) continue;
    seen.add(l.contactId);
    const [last] = await q.select({ status: schema.consentRecords.status }).from(schema.consentRecords)
      .where(and(eq(schema.consentRecords.contactId, l.contactId), eq(schema.consentRecords.purpose, scope))).orderBy(desc(schema.consentRecords.createdAt)).limit(1);
    const [c] = await q.select({ name: schema.contacts.name }).from(schema.contacts).where(eq(schema.contacts.id, l.contactId));
    out.push({ contactId: l.contactId, name: c?.name ?? "Клиент", status: last?.status === "granted" ? "granted" : last?.status === "withdrawn" ? "withdrawn" : "pending", linkId: l.id });
  }
  return out;
}

/** A personal consent link for one person and one shoot (shown once; the owner sends it in WhatsApp). Not a change of the booking form. */
export async function createConsentLink(collectionId: string, contactId: string, actor: Actor, lang: ConsentLang = "ru", scope: MaterialConsentScope = "photo_paid_ads"): Promise<CreatedLink> {
  return withTx(async (tx) => {
    const [c] = await tx.select({ id: schema.materialCollections.id, business: schema.materialCollections.business }).from(schema.materialCollections).where(eq(schema.materialCollections.id, collectionId));
    if (!c) throw new Error("Съёмка не найдена");
    return createLink(tx, { purpose: "photo_consent", ref: { type: "contact", id: contactId }, contactId, business: c.business as Business | null, lang, ttlDays: 90, data: { collectionId, scope, version: PAID_ADS_VERSION } }, actor);
  });
}

// ------------------------------------------------------------------ renewals and retention (daily, dry run)

/** Consents that end within 30 days: one task per person (or per shoot for the quick mark) «продлить или снять». Marks them notified. */
export async function syncConsentRenewals(now = new Date()): Promise<number> {
  const C = schema.materialConsents;
  const soon = new Date(now.getTime() + RENEWAL_NOTICE_DAYS * 86_400_000);
  const rows = await db().select().from(C).where(and(isNull(C.revokedAt), isNull(C.renewalNotifiedAt), gt(C.validUntil, now), lte(C.validUntil, soon)));
  if (!rows.length) return 0;
  let n = 0;
  await withTx(async (tx) => {
    const owner = await ownerId(tx);
    const groups = new Map<string, typeof rows>();
    for (const r of rows) {
      const k = r.contactId ? `c:${r.contactId}:${r.scope}` : `s:${r.collectionId}:${r.scope}`;
      groups.set(k, [...(groups.get(k) ?? []), r]);
    }
    for (const [key, list] of groups) {
      const first = list[0];
      const until = list.reduce((a, b) => (a < b.validUntil ? a : b.validUntil), first.validUntil);
      const t = await createTaskOnce(tx, {
        title: first.contactId ? "Продлить согласие на фото (заканчивается через месяц)" : "Продлить отметку «люди согласны» (заканчивается через месяц)",
        description: `Согласие действует до ${until.toISOString().slice(0, 10)}. ${first.contactId ? "Отправьте клиенту ссылку для продления" : "Подтвердите, что люди с этой съёмки всё ещё согласны, или снимите отметку"}: иначе материалы уйдут на удержание.`,
        assigneeId: owner, dueAt: until, refKey: `consent-renew:${key}:${until.toISOString().slice(0, 10)}`, contactId: first.contactId ?? undefined,
      }, SYSTEM);
      if (t) n++;
    }
    await tx.update(C).set({ renewalNotifiedAt: now }).where(inArray(C.id, rows.map((r) => r.id)));
  });
  return n;
}

/**
 * `pool.retention` (daily DRY RUN, A.4): materials with people, never used, older than 24 months and without a valid consent are offered
 * for archiving. Nothing is changed; the owner decides (one task per day with the count).
 */
export async function poolRetentionCandidates(now = new Date()): Promise<string[]> {
  const M = schema.materialItems;
  const cutoff = new Date(now.getTime() - 730 * 86_400_000);
  const rows = await db().select({ id: M.id }).from(M).where(and(
    isNull(M.deletedAt), ne(M.peopleState, "none"), eq(M.usesCount, 0), lte(M.createdAt, cutoff), inArray(M.state, ["inbox", "ready", "hold"]),
    sql`not exists (select 1 from material_consents c where c.material_id = ${M.id} and c.revoked_at is null and c.valid_until > ${now})`,
  ));
  return rows.map((r) => r.id);
}

export async function syncPoolRetentionTask(now = new Date()): Promise<number> {
  const ids = await poolRetentionCandidates(now);
  if (!ids.length) return 0;
  await withTx(async (tx) => {
    await createTaskOnce(tx, {
      title: `Материалы с людьми без согласия старше 24 месяцев: ${ids.length}`,
      description: "Они не использованы и без действующего согласия. Предлагаем отправить в архив (ничего не удаляется само). Откройте «Материалы» → фильтр «Требуют решения».",
      assigneeId: await ownerId(tx), refKey: `pool-retention:${now.toISOString().slice(0, 10)}`,
    }, SYSTEM);
  });
  return ids.length;
}

/** Erasure of a client (5E): their personal consents are revoked and their materials held; the consent journal itself stays as proof. */
export async function revokeAllForContact(tx: Tx, contactId: string, actor: Actor, now = new Date()): Promise<number> {
  const rows = await tx.update(schema.materialConsents).set({ revokedAt: now, revokedBy: actor.id ?? actor.kind, revokeReason: "Стирание данных клиента" })
    .where(and(eq(schema.materialConsents.contactId, contactId), isNull(schema.materialConsents.revokedAt))).returning({ materialId: schema.materialConsents.materialId });
  const ids = [...new Set(rows.map((r) => r.materialId))];
  if (ids.length) {
    await tx.update(schema.materialItems).set({ state: "hold", holdReason: "consent_revoked:erasure", updatedAt: now }).where(and(inArray(schema.materialItems.id, ids), ne(schema.materialItems.state, "trashed")));
    await applyRevocationEffects(tx, ids, { reason: "Стирание данных клиента", by: actor, now });
  }
  return ids.length;
}
