/**
 * Склейка клиентов (0057). Две карточки — один человек: по каждому полю человек выбирает, чьё значение оставить; всё остальное
 * объединяется. Переезжают переписки (сообщения едут с ними), сделки (КП и сметы — следом), заказы, сметы, задачи, платежи, записи,
 * абонементы, заметки, файлы, согласия. Все способы связи остаются у одной карточки.
 *
 *  - журнал согласий не переписывается: строки второй карточки копируются в журнал оставшейся с прежним временем, кэш пересчитывается;
 *  - что именно переехало записано в `contact_merges` (по ключам строк) — «Расклеить» возвращает это в течение 30 дней;
 *  - карточка-источник удаляется, её строка хранится в журнале склейки до конца срока (потом персональные данные из журнала уходят);
 *  - «Это разные люди» запоминается парой в `contact_duplicates` (status distinct) и больше не предлагается.
 */
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { HttpError, type Session } from "../auth";
import { assertAnyBiz } from "../auth/biz-guard";
import { db, schema } from "../db";
import type { Business, Contact } from "../db/schema";
import { mutate, withTx, userActor, type Tx } from "../mutate";
import { cacheKey, MARKETING_PURPOSES } from "../consent/purposes";
import { NotFound, UserError } from "./errors";
import { UNDO_DAYS, identitiesOfRow, normPhone, recordIdentities, suggestDuplicatesFor } from "./identity";

export const MERGE_FIELDS = ["name", "phone", "email", "address", "language", "owner"] as const;
export type MergeField = (typeof MERGE_FIELDS)[number];
/** `keep` — значение оставляемой карточки, `other` — значение той, что склеиваем с ней. */
export type MergeChoices = Partial<Record<MergeField, "keep" | "other">>;

/** Таблицы с `contact_id`, строки которых переезжают целиком. `pk` — колонка ключа (для «Расклеить»), `unique` — колонка, по которой строки могут столкнуться. */
const MOVES: { t: string; pk?: string; unique?: string }[] = [
  { t: "conversations" }, { t: "deals" }, { t: "orders" }, { t: "estimates" }, { t: "tasks" }, { t: "payments" }, { t: "invoices" },
  { t: "bookings" }, { t: "passes" }, { t: "certificates" }, { t: "activities" }, { t: "feedback" }, { t: "waivers" }, { t: "data_requests" },
  { t: "client_links" }, { t: "automation_runs" }, { t: "call_events" }, { t: "conversion_events" }, { t: "lead_attribution" },
  { t: "material_consents" }, { t: "meta_leads", pk: "leadgen_id" }, { t: "touchpoints" }, { t: "polar_client_cards" },
  { t: "visitor_links", unique: "visitor_id" }, { t: "contact_companies", pk: "company_id", unique: "company_id" },
];
const DROPPED = ":dropped";

const rowsOf = (r: unknown): Record<string, unknown>[] => (Array.isArray(r) ? r : ((r as { rows?: Record<string, unknown>[] })?.rows ?? [])) as Record<string, unknown>[];
const id = (name: string) => sql.identifier(name);

// ------------------------------------------------------------------ права

/** Склеивать и расклеивать могут владелец и менеджер; обе карточки должны быть из предприятий человека. */
export function assertCanMerge(s: Session, ...cards: Pick<Contact, "businesses">[]): void {
  if (s.role !== "owner" && s.role !== "manager") throw new HttpError(403, "Склеивать клиентов могут владелец и менеджер.");
  for (const c of cards) assertAnyBiz(s, c.businesses);
}

// ------------------------------------------------------------------ предпросмотр

export type MergePreview = {
  conversations: number; channels: string[]; deals: number; orders: number; estimates: number; quotes: number;
  files: number; notes: number; tasks: number; payments: number; bookings: number; identities: number;
};
/** Что переедет в одну карточку (для окна «Склеить»). */
export async function previewMerge(otherId: string): Promise<MergePreview> {
  const n = async (q: ReturnType<typeof sql>) => Number(rowsOf(await db().execute(q))[0]?.n ?? 0);
  const convs = rowsOf(await db().execute(sql`select channel::text as channel from conversations where contact_id = ${otherId}`));
  const o = otherId;
  return {
    conversations: convs.length, channels: [...new Set(convs.map((c) => String(c.channel)))],
    deals: await n(sql`select count(*) n from deals where contact_id = ${o}`),
    orders: await n(sql`select count(*) n from orders where contact_id = ${o}`),
    estimates: await n(sql`select count(*) n from estimates where contact_id = ${o}`),
    quotes: await n(sql`select count(*) n from quotes where order_id in (select id from orders where contact_id = ${o}) or deal_id in (select id from deals where contact_id = ${o})`),
    files: await n(sql`select (
        (select count(*) from attachments where deleted_at is null and ((entity_type = 'contact' and entity_id = ${o}::text)
           or (entity_type = 'deal' and entity_id in (select id::text from deals where contact_id = ${o}))
           or (entity_type = 'order' and entity_id in (select id::text from orders where contact_id = ${o}))))
      + (select coalesce(sum(jsonb_array_length(m.attachments)), 0) from messages m join conversations c on c.id = m.conversation_id where c.contact_id = ${o})) as n`),
    notes: await n(sql`select ((select count(*) from comments where entity_type = 'contact' and entity_id = ${o}::text and deleted_at is null)
      + (select count(*) from messages m join conversations c on c.id = m.conversation_id where c.contact_id = ${o} and m.direction = 'note')) as n`),
    tasks: await n(sql`select count(*) n from tasks where contact_id = ${o} and done = false`),
    payments: await n(sql`select count(*) n from payments where contact_id = ${o}`),
    bookings: await n(sql`select count(*) n from bookings where contact_id = ${o}`),
    identities: await n(sql`select count(*) n from contact_identities where contact_id = ${o}`),
  };
}

// ------------------------------------------------------------------ слияние полей

const uniqBy = <T>(xs: T[], key: (x: T) => string) => { const seen = new Set<string>(); return xs.filter((x) => { const k = key(x); if (seen.has(k)) return false; seen.add(k); return true; }); };
const later = (a: Date | null, b: Date | null) => (a && b ? (a > b ? a : b) : a ?? b);
const earlier = (a: Date | null, b: Date | null) => (a && b ? (a < b ? a : b) : a ?? b);

/** Поля оставшейся карточки после склейки (чистая функция: тесты и предпросмотр). */
export function mergedFields(keep: Contact, other: Contact, choices: MergeChoices): Partial<Contact> {
  const pick = <K extends keyof Contact>(f: MergeField, k: K): Contact[K] => {
    const a = keep[k], b = other[k];
    const empty = (v: unknown) => v === null || v === undefined || v === "";
    const want = choices[f] === "other" ? b : a;
    return empty(want) ? (empty(a) ? b : a) : want;
  };
  const name = pick("name", "name"), phone = pick("phone", "phone"), email = pick("email", "email");
  const phones = uniqBy([...keep.phones, ...other.phones, ...[keep.phone, other.phone].filter(Boolean).map((v) => ({ value: v!, type: "other" }))]
    .map((p) => ({ ...p, value: normPhone(p.value) ?? p.value })), (p) => p.value).filter((p) => p.value !== phone || true);
  const emails = uniqBy([...keep.emails, ...other.emails, ...[keep.email, other.email].filter(Boolean).map((v) => ({ value: v!, type: "other" }))]
    .map((e) => ({ ...e, value: e.value.toLowerCase() })), (e) => e.value);
  const note = keep.note && other.note && keep.note !== other.note ? `${keep.note}\n\n— из карточки «${other.name || "без имени"}»:\n${other.note}` : keep.note || other.note;
  return {
    name, phone, email, phones, emails, note,
    address: pick("address", "address"), language: pick("language", "language"), ownerId: pick("owner", "ownerId"),
    businesses: [...new Set([...keep.businesses, ...other.businesses])] as Business[],
    tags: [...new Set([...keep.tags, ...other.tags])],
    igUserId: keep.igUserId ?? other.igUserId, igUsername: keep.igUsername ?? other.igUsername,
    telegramId: keep.telegramId ?? other.telegramId, telegramUsername: keep.telegramUsername ?? other.telegramUsername,
    altegioClientId: keep.altegioClientId ?? other.altegioClientId, source: keep.source ?? other.source, sourceDetail: keep.sourceDetail ?? other.sourceDetail,
    externalSystem: keep.externalSystem ?? other.externalSystem, birthday: keep.birthday ?? other.birthday,
    profile: { ...other.profile, ...keep.profile }, custom: { ...other.custom, ...keep.custom },
    visits: keep.visits + other.visits, ltv: String(Number(keep.ltv) + Number(other.ltv)),
    lastVisitAt: later(keep.lastVisitAt, other.lastVisitAt), lastActivityAt: later(keep.lastActivityAt, other.lastActivityAt) ?? keep.lastActivityAt,
    createdAt: earlier(keep.createdAt, other.createdAt) ?? keep.createdAt,
    // «клиент попросил не писать» не теряется при склейке
    unsubscribedAt: earlier(keep.unsubscribedAt, other.unsubscribedAt), unsubscribedVia: keep.unsubscribedAt ? keep.unsubscribedVia : other.unsubscribedVia ?? keep.unsubscribedVia,
  };
}

const jsonEq = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Кэш согласий (`contacts.consent`) из журнала: последняя запись по цели решает; цели без записей берут прежнее значение кэша (старые карточки). */
export async function recomputeConsentCache(tx: Tx, contactId: string, legacy: Record<string, string> = {}): Promise<Record<string, string>> {
  const rows = await tx.select().from(schema.consentRecords).where(eq(schema.consentRecords.contactId, contactId)).orderBy(desc(schema.consentRecords.createdAt));
  const latest = new Map<string, (typeof rows)[number]>();
  for (const r of rows) if (!latest.has(r.purpose)) latest.set(r.purpose, r);
  const [cur] = await tx.select({ consent: schema.contacts.consent }).from(schema.contacts).where(eq(schema.contacts.id, contactId));
  const cache: Record<string, string> = { ...legacy, ...((cur?.consent ?? {}) as Record<string, string>) };
  for (const p of MARKETING_PURPOSES) {
    const key = cacheKey(p)!;
    const rec = latest.get(p);
    if (!rec) continue;
    if (rec.status === "granted") cache[key] = rec.createdAt.toISOString(); else delete cache[key];
  }
  await tx.update(schema.contacts).set({ consent: cache }).where(eq(schema.contacts.id, contactId));
  return cache;
}

// ------------------------------------------------------------------ склеить

export type MergeResult = { mergeId: string; keptId: string; absorbedId: string; counts: Record<string, number>; undoUntil: Date };

export async function mergeContacts(s: Session, keepId: string, otherId: string, choices: MergeChoices = {}): Promise<MergeResult> {
  if (keepId === otherId) throw new UserError("Нужны две разные карточки.", 422);
  const C = schema.contacts;
  const result = await withTx(async (tx) => {
    const locked = await tx.select().from(C).where(inArray(C.id, [keepId, otherId])).orderBy(C.id).for("update");
    const keep = locked.find((c) => c.id === keepId), other = locked.find((c) => c.id === otherId);
    if (!keep || !other) throw new NotFound("Клиент не найден: возможно, его уже склеили или удалили.");
    assertCanMerge(s, keep, other);
    if (keep.tags.includes("demo") !== other.tags.includes("demo")) throw new UserError("Демо-клиента нельзя склеивать с настоящим.", 422);
    const actor = userActor(s.userId);
    const moved: Record<string, string[]> = {};
    const counts: Record<string, number> = {};

    // 1. строки, привязанные к клиенту
    for (const m of MOVES) {
      const pk = m.pk ?? "id";
      if (m.unique) {
        const dropped = rowsOf(await tx.execute(sql`delete from ${id(m.t)} t where t.contact_id = ${otherId}
          and t.${id(m.unique)} in (select ${id(m.unique)} from ${id(m.t)} where contact_id = ${keepId}) returning to_jsonb(t) as j`));
        if (dropped.length) moved[m.t + DROPPED] = dropped.map((r) => JSON.stringify(r.j));
      }
      const r = rowsOf(await tx.execute(sql`update ${id(m.t)} set contact_id = ${keepId} where contact_id = ${otherId} returning ${id(pk)}::text as pk`));
      if (r.length) { moved[m.t] = r.map((x) => String(x.pk)); counts[m.t] = r.length; }
    }
    // 2. то, что привязано через «сущность»: заметки и файлы клиента, свои поля из переноса, внешние ссылки Битрикса
    for (const t of ["comments", "attachments"] as const) {
      const r = rowsOf(await tx.execute(sql`update ${id(t)} set entity_id = ${keepId} where entity_type = 'contact' and entity_id = ${otherId} returning id::text as pk`));
      if (r.length) { moved[t] = r.map((x) => String(x.pk)); counts[t] = r.length; }
    }
    const sv = rowsOf(await tx.execute(sql`update sensitive_values set entity_id = ${keepId} where entity_type = 'contact' and entity_id = ${otherId}
      and field not in (select field from sensitive_values where entity_type = 'contact' and entity_id = ${keepId}) returning id::text as pk`));
    if (sv.length) moved.sensitive_values = sv.map((x) => String(x.pk));
    const er = rowsOf(await tx.execute(sql`update external_refs set local_id = ${keepId} where local_table = 'contacts' and local_id = ${otherId} returning id::text as pk`));
    if (er.length) moved.external_refs = er.map((x) => String(x.pk));

    // 3. способы связи: все остаются (и те, что записаны только в самой карточке)
    await recordIdentities(tx, otherId, identitiesOfRow(other).map((i) => ({ ...i, source: "merge" as const })));
    const ids = rowsOf(await tx.execute(sql`update contact_identities set contact_id = ${keepId} where contact_id = ${otherId} returning id::text as pk`));
    if (ids.length) { moved.contact_identities = ids.map((x) => String(x.pk)); counts.identities = ids.length; }

    // 4. журнал согласий: копии строк с прежним временем (сам журнал только дописывается), потом пересчёт кэша
    const cr = await tx.select().from(schema.consentRecords).where(eq(schema.consentRecords.contactId, otherId));
    if (cr.length) {
      const copies = await tx.insert(schema.consentRecords).values(cr.map((r) => ({
        contactId: keepId, purpose: r.purpose, status: r.status, channel: r.channel, source: r.source, textVersion: r.textVersion,
        evidence: { ...r.evidence, mergedFrom: otherId }, actorId: r.actorId, createdAt: r.createdAt,
      }))).returning({ id: schema.consentRecords.id });
      moved["consent_records:copied"] = copies.map((x) => x.id);
      counts.consents = copies.length;
    }

    // 5. поля карточки
    const merged = mergedFields(keep, other, choices);
    const keptBefore: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(merged)) {
      if (!jsonEq((keep as Record<string, unknown>)[k], v)) { keptBefore[k] = (keep as Record<string, unknown>)[k]; after[k] = v; }
    }
    if (Object.keys(after).length) {
      // what the database stored (numbers and dates come back normalized) is what undo compares with later
      const [row] = await tx.update(C).set(after as Partial<Contact>).where(eq(C.id, keepId)).returning();
      for (const k of Object.keys(after)) after[k] = (row as Record<string, unknown>)[k];
    }
    keptBefore.consent = keep.consent;
    await recomputeConsentCache(tx, keepId, other.consent as Record<string, string>);

    // 6. «это разные люди», сказанное про вторую карточку, действует и для оставшейся
    const D = schema.contactDuplicates;
    const distinct = await tx.select().from(D).where(and(eq(D.status, "distinct"), or(eq(D.contactA, otherId), eq(D.contactB, otherId))));
    for (const d of distinct) {
      const x = d.contactA === otherId ? d.contactB : d.contactA;
      if (x === keepId) continue;
      const [a, b] = x < keepId ? [x, keepId] : [keepId, x];
      await tx.insert(D).values({ contactA: a, contactB: b, status: "distinct", score: d.score, reasons: d.reasons, decidedBy: d.decidedBy, decidedAt: d.decidedAt }).onConflictDoNothing();
    }

    // 7. журнал склейки, история, удаление карточки-источника
    const undoUntil = new Date(Date.now() + UNDO_DAYS * 86_400_000);
    const [rec] = await tx.insert(schema.contactMerges).values({
      keptId: keepId, absorbedId: otherId, absorbed: JSON.parse(JSON.stringify(other)), keptBefore: JSON.parse(JSON.stringify(keptBefore)),
      choices: { choices, after: JSON.parse(JSON.stringify(after)) }, moved, counts, mergedBy: s.userId, undoUntil,
    }).returning({ id: schema.contactMerges.id });
    await mutate(tx, { entityType: "contact", entityId: keepId, actor, action: "update", changes: { merge: [null, { absorbed: otherId, name: other.name, counts }] } });
    await mutate(tx, { entityType: "contact", entityId: otherId, actor, action: "delete", changes: { mergedInto: [null, keepId] } });
    await tx.insert(schema.activities).values({ contactId: keepId, kind: "merge", text: `Склеено с карточкой «${other.name || "без имени"}» (${other.phone ?? other.email ?? other.igUsername ?? "без контактов"})`, actor: "staff", ref: rec.id });
    await tx.delete(C).where(eq(C.id, otherId));
    return { mergeId: rec.id, keptId: keepId, absorbedId: otherId, counts, undoUntil };
  });
  // после склейки у оставшейся карточки могут найтись новые похожие
  await suggestDuplicatesFor(keepId);
  return result;
}

// ------------------------------------------------------------------ расклеить

const DATE_FIELDS = ["createdAt", "lastActivityAt", "lastVisitAt", "unsubscribedAt"] as const;
const reviveContact = (row: Record<string, unknown>): typeof schema.contacts.$inferInsert => {
  const r = { ...row };
  for (const f of DATE_FIELDS) if (typeof r[f] === "string") r[f] = new Date(r[f] as string);
  return r as typeof schema.contacts.$inferInsert;
};

export async function undoMerge(s: Session, keepId: string, mergeId: string): Promise<{ restoredId: string }> {
  return withTx(async (tx) => {
    const M = schema.contactMerges, C = schema.contacts;
    // the card and its businesses are checked first: a stranger learns nothing about merges of a card that is not theirs
    const [keep] = await tx.select().from(C).where(eq(C.id, keepId)).for("update");
    if (!keep) throw new NotFound("Клиент не найден: возможно, его удалили.");
    assertCanMerge(s, keep);
    const [m] = await tx.select().from(M).where(and(eq(M.id, mergeId), eq(M.keptId, keepId))).for("update");
    if (!m) throw new NotFound("Склейка не найдена.");
    const snap = m.absorbed as Record<string, unknown>;
    assertCanMerge(s, keep, { businesses: ((snap.businesses as Business[] | undefined) ?? []) });
    if (m.undoneAt) throw new UserError("Эта склейка уже отменена.", 409);
    if (m.undoUntil.getTime() < Date.now() || !snap.id) throw new UserError(`«Расклеить» можно в течение ${UNDO_DAYS} дней после склейки.`, 409);
    const [exists] = await tx.select({ id: C.id }).from(C).where(eq(C.id, m.absorbedId));
    if (exists) throw new UserError("Карточка уже восстановлена.", 409);
    const actor = userActor(s.userId);

    await tx.insert(C).values(reviveContact(snap));
    // строки возвращаются, только если они всё ещё лежат у оставшейся карточки (человек мог их переложить)
    for (const [key, keys] of Object.entries(m.moved)) {
      if (!keys.length) continue;
      if (key === "consent_records:copied") continue;
      if (key.endsWith(DROPPED)) {
        const t = key.slice(0, -DROPPED.length);
        for (const j of keys) await tx.execute(sql`insert into ${id(t)} select * from jsonb_populate_record(null::${id(t)}, ${j}::jsonb) on conflict do nothing`);
        continue;
      }
      const mv = MOVES.find((x) => x.t === key);
      if (mv) {
        await tx.execute(sql`update ${id(key)} set contact_id = ${m.absorbedId} where contact_id = ${keepId} and ${id(mv.pk ?? "id")}::text in (${sql.join(keys.map((k) => sql`${k}`), sql`, `)})`);
      } else if (key === "comments" || key === "attachments") {
        await tx.execute(sql`update ${id(key)} set entity_id = ${m.absorbedId} where entity_type = 'contact' and entity_id = ${keepId} and id::text in (${sql.join(keys.map((k) => sql`${k}`), sql`, `)})`);
      } else if (key === "sensitive_values") {
        await tx.execute(sql`update sensitive_values set entity_id = ${m.absorbedId} where entity_type = 'contact' and entity_id = ${keepId} and id::text in (${sql.join(keys.map((k) => sql`${k}`), sql`, `)})`);
      } else if (key === "external_refs") {
        await tx.execute(sql`update external_refs set local_id = ${m.absorbedId} where local_table = 'contacts' and local_id = ${keepId} and id::text in (${sql.join(keys.map((k) => sql`${k}`), sql`, `)})`);
      } else if (key === "contact_identities") {
        await tx.execute(sql`update contact_identities set contact_id = ${m.absorbedId} where contact_id = ${keepId} and id::text in (${sql.join(keys.map((k) => sql`${k}`), sql`, `)})`);
      }
    }
    // согласия: копии, сделанные склейкой, уходят; кэш обеих карточек — из журнала
    const copied = m.moved["consent_records:copied"] ?? [];
    if (copied.length) await tx.delete(schema.consentRecords).where(inArray(schema.consentRecords.id, copied));
    // поля оставшейся карточки возвращаются, если их с тех пор никто не менял
    const after = ((m.choices as { after?: Record<string, unknown> }).after ?? {}) as Record<string, unknown>;
    const restore: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(m.keptBefore)) {
      if (k === "consent") continue; // the cache is rebuilt from the journal below
      if (!jsonEq((keep as Record<string, unknown>)[k], after[k])) continue;
      restore[k] = DATE_FIELDS.includes(k as (typeof DATE_FIELDS)[number]) && typeof v === "string" ? new Date(v) : v;
    }
    if (Object.keys(restore).length) await tx.update(C).set(restore as Partial<Contact>).where(eq(C.id, keepId));
    await tx.update(C).set({ consent: (m.keptBefore.consent ?? {}) as Record<string, string> }).where(eq(C.id, keepId));
    await recomputeConsentCache(tx, keepId);
    await recomputeConsentCache(tx, m.absorbedId, (snap.consent ?? {}) as Record<string, string>);

    // пара больше не предлагается: человек сам сказал, что склейка была ошибкой
    const D = schema.contactDuplicates;
    const [a, b] = m.absorbedId < keepId ? [m.absorbedId, keepId] : [keepId, m.absorbedId];
    await tx.insert(D).values({ contactA: a, contactB: b, status: "distinct", decidedBy: s.userId, decidedAt: new Date() })
      .onConflictDoUpdate({ target: [D.contactA, D.contactB], set: { status: "distinct", decidedBy: s.userId, decidedAt: new Date(), updatedAt: new Date() } });
    await tx.update(M).set({ undoneAt: new Date(), undoneBy: s.userId }).where(eq(M.id, mergeId));
    await mutate(tx, { entityType: "contact", entityId: keepId, actor, action: "undo", changes: { unmerge: [{ absorbed: m.absorbedId }, null] } });
    await mutate(tx, { entityType: "contact", entityId: m.absorbedId, actor, action: "create", changes: { unmergedFrom: [null, keepId] } });
    await tx.insert(schema.activities).values({ contactId: keepId, kind: "merge", text: `Расклеено: карточка «${String(snap.name || "без имени")}» снова отдельный клиент`, actor: "staff", ref: mergeId });
    return { restoredId: m.absorbedId };
  });
}

/** Склейки этой карточки, которые ещё можно расклеить (для истории клиента). */
export async function undoableMerges(keepId: string) {
  const M = schema.contactMerges;
  return db().select({ id: M.id, absorbedId: M.absorbedId, absorbed: M.absorbed, counts: M.counts, mergedAt: M.mergedAt, undoUntil: M.undoUntil })
    .from(M).where(and(eq(M.keptId, keepId), sql`${M.undoneAt} is null`, sql`${M.undoUntil} > now()`)).orderBy(desc(M.mergedAt));
}

// ------------------------------------------------------------------ «Это разные люди»

export async function markDistinct(s: Session, aId: string, bId: string): Promise<void> {
  if (aId === bId) throw new UserError("Нужны две разные карточки.", 422);
  const C = schema.contacts;
  const rows = await db().select({ id: C.id, businesses: C.businesses }).from(C).where(inArray(C.id, [aId, bId]));
  if (rows.length !== 2) throw new NotFound("Клиент не найден: возможно, его уже склеили или удалили.");
  assertCanMerge(s, ...rows);
  const [a, b] = aId < bId ? [aId, bId] : [bId, aId];
  const D = schema.contactDuplicates;
  await db().insert(D).values({ contactA: a, contactB: b, status: "distinct", decidedBy: s.userId, decidedAt: new Date() })
    .onConflictDoUpdate({ target: [D.contactA, D.contactB], set: { status: "distinct", decidedBy: s.userId, decidedAt: new Date(), updatedAt: new Date() } });
}
