/**
 * Импортёр Bitrix24 → панель. Каждая запись: сырой объект в `source_archive`, внешний ID в `external_refs`, запись панели.
 * Повторная пачка обновляет те же записи (по external_refs), а не создаёт новые; тот же хэш — запись не трогаем.
 *
 * ВАЖНО: импорт пишет в таблицы напрямую, мимо сервисов панели. Никаких `emit()`, `mutate()`, `logActivity()`,
 * уведомлений, правил, конверсий, писем, Telegram и вызовов ИИ: это проверяет tests/bitrix-import.test.ts.
 * Чувствительное (персональный код, паспорт, банковский счёт) — только шифротекстом (`sensitive_values`, `companies.account_enc`);
 * в `custom` и `source_archive` вместо значения пометка.
 */
import { and, asc, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Tx } from "@/lib/mutate";
import type { CustomValues, StageSemantics } from "@/lib/db/schema";
import { currentKid, encrypt, hashPersonal } from "@/lib/crypto";
import { tr } from "@/i18n";
import { BITRIX_ORIGIN, BITRIX_SYSTEM as SYS, NEEDS_FIELDS, type BitrixKind } from "./protocol";
import {
  type Raw, type FieldDef, type Lookups, str, idOf, hashOf, toE164, normEmail, toCents, centsToNumeric, toDate, toDay, htmlToText, bbToText,
  fieldDef, customValue, plainOf, isSensitiveValue, isAccountLabel, semanticsOf, stageKeyOf, dealCategoryOfEntity, pipelineKeyOf, LEADS_PIPELINE,
  channelOf, olChannelOf, maskSensitive, langOf, LANG_LABEL_RE, REGNO_LABEL_RE, LEGAL_ADDRESS_LABEL_RE, BANK_LABEL_RE,
} from "./normalize";

export type ItemError = { id: string; code: "no_contact" | "no_owner" | "bad_item" | "failed"; detail?: string };
export type BatchResult = { saved: number; skipped: number; failed: number; errors: ItemError[] };

/** Записи пришли раньше описаний своих полей их типа: сервер их не принимает (иначе неизвестно, что шифровать). */
export class FieldsFirstError extends Error {
  constructor(public entity: string) { super(`fields_first:${entity}`); }
}

/** Тексты, которые ложатся в данные (названия, строки истории), — на основном языке панели. */
const tl = (key: string, params?: Record<string, string | number>) => tr("ru", key, params);
const HS = "homestory" as const;
const SENSITIVE_MARK = { $sensitive: true } as const;
const NO_LOGIN_HASH = "!bitrix-no-login";

class SkipItem extends Error {
  constructor(public code: ItemError["code"]) { super(code); }
}

// ------------------------------------------------------------------ контекст пачки

type Ctx = {
  defs: Map<string, Map<string, FieldDef>>;
  users: Map<string, { id: string; name: string }>;
  statuses: Map<string, string>;
  statusById: Map<string, string>;
  pipes: Map<string, string>;
};

async function loadCtx(): Promise<Ctx> {
  const [defs, users, statuses] = await Promise.all([
    db().select().from(schema.customFieldDefs).where(eq(schema.customFieldDefs.system, SYS)),
    db().select({ ext: schema.externalRefs.externalId, id: schema.users.id, name: schema.users.name }).from(schema.externalRefs)
      .innerJoin(schema.users, eq(schema.users.id, schema.externalRefs.localId))
      .where(and(eq(schema.externalRefs.system, SYS), eq(schema.externalRefs.kind, "user"))),
    db().select({ ext: schema.sourceArchive.externalId, name: sql<string>`${schema.sourceArchive.data}->>'NAME'` }).from(schema.sourceArchive)
      .where(and(eq(schema.sourceArchive.system, SYS), eq(schema.sourceArchive.kind, "status"))),
  ]);
  const ctx: Ctx = { defs: new Map(), users: new Map(), statuses: new Map(), statusById: new Map(), pipes: new Map() };
  for (const d of defs) {
    const m = ctx.defs.get(d.entity) ?? ctx.defs.set(d.entity, new Map()).get(d.entity)!;
    m.set(d.code, { code: d.code, label: d.label, type: d.type, multiple: d.multiple, items: d.items, sensitive: d.sensitive, service: d.service, sort: d.sort });
  }
  for (const u of users) ctx.users.set(u.ext, { id: u.id, name: u.name });
  for (const s of statuses) { ctx.statuses.set(s.ext, s.name ?? ""); const id = s.ext.slice(s.ext.indexOf(":") + 1); if (!ctx.statusById.has(id)) ctx.statusById.set(id, s.name ?? ""); }
  return ctx;
}

const lookups = (ctx: Ctx): Lookups => ({
  userName: (id) => ctx.users.get(id)?.name ?? null,
  statusName: (entity, id) => (entity ? ctx.statuses.get(`${entity}:${id}`) : undefined) ?? ctx.statusById.get(id) ?? null,
});
const userId = (ctx: Ctx, bx: unknown) => { const id = idOf(bx); return id ? ctx.users.get(id)?.id ?? null : null; };
const sourceName = (ctx: Ctx, sourceId: string) => (sourceId ? ctx.statuses.get(`SOURCE:${sourceId}`) ?? null : null);

// ------------------------------------------------------------------ общие записи

async function getRef(tx: Tx, kind: string, ext: string) {
  const [r] = await tx.select().from(schema.externalRefs).where(and(eq(schema.externalRefs.system, SYS), eq(schema.externalRefs.kind, kind), eq(schema.externalRefs.externalId, ext)));
  return r;
}
async function putRef(tx: Tx, kind: string, ext: string, localTable: string | null, localId: string | null, hash: string | null) {
  await tx.insert(schema.externalRefs).values({ system: SYS, kind, externalId: ext, localTable, localId, hash, syncedAt: new Date() })
    .onConflictDoUpdate({ target: [schema.externalRefs.system, schema.externalRefs.kind, schema.externalRefs.externalId], set: { localTable, localId, hash, syncedAt: new Date() } });
}
async function archive(tx: Tx, kind: string, ext: string, data: Raw) {
  await tx.insert(schema.sourceArchive).values({ system: SYS, kind, externalId: ext, data })
    .onConflictDoUpdate({ target: [schema.sourceArchive.system, schema.sourceArchive.kind, schema.sourceArchive.externalId], set: { data, updatedAt: new Date() } });
}
async function seal(tx: Tx, entityType: string, entityId: string, field: string, label: string, plain: string) {
  const cipher = encrypt(plain), kid = currentKid();
  await tx.insert(schema.sensitiveValues).values({ entityType, entityId, field, label, cipher, kid })
    .onConflictDoUpdate({ target: [schema.sensitiveValues.entityType, schema.sensitiveValues.entityId, schema.sensitiveValues.field], set: { label, cipher, kid, updatedAt: new Date() } });
}

type Secret = { field: string; label: string; plain: string };

/**
 * Свои поля записи: значения с подписями; чувствительные — пометка без значения + шифротекст; копия для архива без них.
 * Стандартные текстовые поля, где значение выдаёт себя (персональный код, IBAN), тоже уходят в шифротекст.
 */
function splitFields(entity: string, raw: Raw, ctx: Ctx, extraSensitive: string[] = []): { custom: CustomValues; secrets: Secret[]; redacted: Raw } {
  const defs = ctx.defs.get(entity) ?? new Map<string, FieldDef>();
  const look = lookups(ctx);
  const custom: CustomValues = {};
  const secrets: Secret[] = [];
  const redacted: Raw = { ...raw };
  for (const [code, value] of Object.entries(raw)) {
    const isUf = code.startsWith("UF_");
    const def = defs.get(code) ?? (isUf ? { ...fieldDef(code, {}), service: true } : null);
    const plain = plainOf(value);
    const textual = !def || !["file", "enumeration", "boolean", "money", "double", "integer", "employee", "crm_status", "crm"].includes(def.type);
    const sensitive = extraSensitive.includes(code) || (def?.sensitive ?? false) || (textual && plain !== "" && isSensitiveValue(plain));
    if (sensitive) {
      if (plain) { secrets.push({ field: code, label: def?.label ?? code, plain }); redacted[code] = SENSITIVE_MARK; if (isUf || def) custom[code] = { label: def?.label ?? code, type: def?.type ?? "string", sensitive: true }; }
      continue;
    }
    if (!isUf || !def) continue;
    const v = customValue(def, value, look);
    if (v === null || v === undefined) continue;
    custom[code] = { label: def.label, type: def.type, value: v, ...(def.service ? { service: true } : {}) };
  }
  return { custom, secrets, redacted };
}

async function sealAll(tx: Tx, entityType: string, entityId: string, secrets: Secret[]) {
  for (const s of secrets) await seal(tx, entityType, entityId, s.field, s.label, s.plain);
}

/** Значение своего поля по подписи (несекретное): «Язык», «PVN», «Юр. адрес», «Банк». */
function byLabel(custom: CustomValues, re: RegExp): string | null {
  for (const v of Object.values(custom)) if (!v.sensitive && re.test(v.label) && (typeof v.value === "string" || typeof v.value === "number")) return String(v.value);
  return null;
}

// ------------------------------------------------------------------ воронки

async function ensurePipeline(tx: Tx, ctx: Ctx, key: string, p: { name?: string; sort?: number } = {}): Promise<string> {
  const cached = ctx.pipes.get(key);
  if (cached && p.name === undefined && p.sort === undefined) return cached;
  const name = p.name ?? (key === LEADS_PIPELINE ? tl("orders.bitrix.leadsPipeline") : tl("orders.bitrix.pipelineN", { id: key.replace(/^bx/, "") }));
  const [row] = await tx.insert(schema.pipelines).values({ business: HS, key, name, sort: p.sort ?? (key === LEADS_PIPELINE ? 90 : 100), source: SYS })
    .onConflictDoUpdate({
      target: [schema.pipelines.business, schema.pipelines.key],
      set: { key, ...(p.name !== undefined ? { name: p.name } : {}), ...(p.sort !== undefined ? { sort: p.sort } : {}) },
    }).returning({ id: schema.pipelines.id });
  ctx.pipes.set(key, row.id);
  return row.id;
}

async function ensureStage(tx: Tx, pipelineId: string, key: string, p: { name?: string; sort?: number; semantics?: StageSemantics; color?: string | null } = {}) {
  await tx.insert(schema.pipelineStages).values({ pipelineId, key, name: p.name ?? key, sort: p.sort ?? 1000, semantics: p.semantics ?? "process", color: p.color ?? null })
    .onConflictDoUpdate({
      target: [schema.pipelineStages.pipelineId, schema.pipelineStages.key],
      set: { key, ...(p.name !== undefined ? { name: p.name } : {}), ...(p.sort !== undefined ? { sort: p.sort } : {}), ...(p.semantics ? { semantics: p.semantics } : {}), ...(p.color !== undefined ? { color: p.color } : {}) },
    });
}

/** Этап сделки: «C2:NEW» в воронке 2. Если статусы ещё не пришли, этап заводится с кодом вместо названия (статусы его переименуют). */
async function dealStage(tx: Tx, ctx: Ctx, categoryId: string, statusId: string, semanticId: string) {
  const pk = pipelineKeyOf(categoryId);
  const pipelineId = await ensurePipeline(tx, ctx, pk);
  const sk = stageKeyOf(statusId || "NEW");
  const known = ctx.statuses.has(`${categoryId === "0" ? "DEAL_STAGE" : `DEAL_STAGE_${categoryId}`}:${statusId}`);
  if (!known) {
    const [ex] = await tx.select({ id: schema.pipelineStages.id }).from(schema.pipelineStages).where(and(eq(schema.pipelineStages.pipelineId, pipelineId), eq(schema.pipelineStages.key, sk)));
    if (!ex) await ensureStage(tx, pipelineId, sk, { semantics: semanticId === "S" ? "won" : semanticId === "F" ? "lost" : "process" });
  }
  const [st] = await tx.select({ semantics: schema.pipelineStages.semantics, name: schema.pipelineStages.name }).from(schema.pipelineStages).where(and(eq(schema.pipelineStages.pipelineId, pipelineId), eq(schema.pipelineStages.key, sk)));
  return { pipelineId, pk, sk, stage: `${pk}:${sk}`, semantics: (semanticId === "S" ? "won" : semanticId === "F" ? "lost" : st?.semantics ?? "process") as StageSemantics, stageName: st?.name ?? sk };
}

// ------------------------------------------------------------------ справочники

async function importStatus(tx: Tx, ctx: Ctx, s: Raw) {
  const entity = str(s.ENTITY_ID), id = str(s.STATUS_ID);
  if (!entity || !id) throw new SkipItem("bad_item");
  const ext = `${entity}:${id}`;
  await archive(tx, "status", ext, s);
  ctx.statuses.set(ext, str(s.NAME));
  const extra = (s.EXTRA && typeof s.EXTRA === "object" ? s.EXTRA : {}) as Raw;
  const stage = { name: str(s.NAME) || id, sort: Number(str(s.SORT)) || 0, semantics: semanticsOf(s), color: str(extra.COLOR || s.COLOR) || null };
  const cat = entity === "STATUS" ? null : dealCategoryOfEntity(entity) ?? (entity.startsWith("DEAL_STAGE") && idOf(s.CATEGORY_ID) ? str(s.CATEGORY_ID) : null);
  if (entity === "STATUS") {
    const pid = await ensurePipeline(tx, ctx, LEADS_PIPELINE);
    await ensureStage(tx, pid, stageKeyOf(id), stage);
  } else if (cat !== null) {
    const pid = await ensurePipeline(tx, ctx, pipelineKeyOf(cat));
    await ensureStage(tx, pid, stageKeyOf(id), stage);
  }
  await putRef(tx, "status", ext, null, null, hashOf(s));
}

async function importCategory(tx: Tx, ctx: Ctx, c: Raw) {
  const id = str(c.ID);
  if (id === "") throw new SkipItem("bad_item");
  await archive(tx, "category", id, c);
  const pid = await ensurePipeline(tx, ctx, pipelineKeyOf(id), { name: str(c.NAME) || tl("orders.bitrix.pipelineN", { id }), sort: 100 + (Number(str(c.SORT)) || 0) / 10 });
  await putRef(tx, "category", id, "pipelines", pid, hashOf(c));
}

async function importFields(tx: Tx, ctx: Ctx, item: Raw) {
  const entity = str(item.entity);
  const fields = item.fields;
  if (!["deal", "lead", "contact", "company"].includes(entity) || !fields || typeof fields !== "object") throw new SkipItem("bad_item");
  await archive(tx, "fields", entity, item);
  const map = ctx.defs.get(entity) ?? ctx.defs.set(entity, new Map()).get(entity)!;
  let sort = 0;
  const nowSensitive: string[] = [];
  for (const [code, f] of Object.entries(fields as Record<string, Raw>)) {
    const d = fieldDef(code, f ?? {}, sort += 10);
    const was = map.get(code);
    map.set(code, d);
    if (d.sensitive && !was?.sensitive) nowSensitive.push(code);
    await tx.insert(schema.customFieldDefs).values({ system: SYS, entity, code, label: d.label, type: d.type, multiple: d.multiple, items: d.items, sensitive: d.sensitive, service: d.service, sort: d.sort })
      .onConflictDoUpdate({ target: [schema.customFieldDefs.system, schema.customFieldDefs.entity, schema.customFieldDefs.code], set: { label: d.label, type: d.type, multiple: d.multiple, items: d.items, sensitive: d.sensitive, service: d.service, sort: d.sort } });
  }
  if (nowSensitive.length) await reseal(tx, entity, nowSensitive);
  await putRef(tx, "fields", entity, null, null, hashOf(item));
}

/** Поле стало чувствительным уже после импорта записей: значение уходит в шифротекст, из `custom` и архива — пометка. */
async function reseal(tx: Tx, entity: string, codes: string[]) {
  const kind = entity;
  const rows = await tx.select().from(schema.sourceArchive).where(and(eq(schema.sourceArchive.system, SYS), eq(schema.sourceArchive.kind, kind)));
  for (const r of rows) {
    const hits = codes.filter((c) => r.data[c] !== undefined && r.data[c] !== null && r.data[c] !== "" && JSON.stringify(r.data[c]) !== JSON.stringify(SENSITIVE_MARK));
    if (!hits.length) continue;
    const ref = await getRef(tx, kind, r.externalId);
    const data = { ...r.data };
    for (const c of hits) {
      const plain = plainOf(data[c]);
      data[c] = SENSITIVE_MARK;
      if (ref?.localId && plain) {
        const table = ref.localTable === "contacts" ? schema.contacts : ref.localTable === "companies" ? schema.companies : ref.localTable === "deals" ? schema.deals : null;
        const et = ref.localTable === "contacts" ? "contact" : ref.localTable === "companies" ? "company" : "deal";
        const field = kind === "lead" ? `lead:${c}` : c;
        await seal(tx, et, ref.localId, field, (await tx.select({ label: schema.customFieldDefs.label }).from(schema.customFieldDefs).where(and(eq(schema.customFieldDefs.system, SYS), eq(schema.customFieldDefs.entity, entity), eq(schema.customFieldDefs.code, c))))[0]?.label ?? c, plain);
        if (table) await tx.execute(sql`update ${table} set custom = jsonb_set(custom - ${c}, ${`{${c}}`}::text[], jsonb_build_object('label', coalesce(custom->${c}->>'label', ${c}::text), 'type', coalesce(custom->${c}->>'type', 'string'), 'sensitive', true)) where id = ${ref.localId}`);
      }
    }
    await tx.update(schema.sourceArchive).set({ data, updatedAt: new Date() }).where(eq(schema.sourceArchive.id, r.id));
  }
}

async function importUser(tx: Tx, ctx: Ctx, u: Raw) {
  const id = str(u.ID);
  if (!id) throw new SkipItem("bad_item");
  const hash = hashOf(u);
  const ref = await getRef(tx, "user", id);
  await archive(tx, "user", id, u);
  const name = [str(u.NAME), str(u.LAST_NAME)].filter(Boolean).join(" ") || normEmail(u.EMAIL) || tl("orders.bitrix.employeeN", { id });
  const email = normEmail(u.EMAIL);
  let localId = ref?.localId ?? null;
  if (localId) {
    const [cur] = await tx.select().from(schema.users).where(eq(schema.users.id, localId));
    if (cur?.passwordHash === NO_LOGIN_HASH && cur.name !== name) await tx.update(schema.users).set({ name }).where(eq(schema.users.id, localId));
    if (!cur) localId = null;
  }
  if (!localId && email) {
    const [ex] = await tx.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, email));
    if (ex) localId = ex.id;
  }
  if (!localId) {
    // Человек без входа: исполнитель и ответственный, но в панель не войдёт (нет пароля, доступ закрыт), приглашение не создаётся.
    const login = email ?? `bitrix-${id}@no-login.invalid`;
    const [dup] = await tx.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, login));
    const [row] = dup ? [dup] : await tx.insert(schema.users).values({
      email: login, name, passwordHash: NO_LOGIN_HASH, role: "staff", job: "manager", businesses: [HS], active: false, locale: "ru",
    }).returning({ id: schema.users.id });
    localId = row.id;
  }
  ctx.users.set(id, { id: localId, name });
  await putRef(tx, "user", id, "users", localId, hash);
}

// ------------------------------------------------------------------ компании и контакты

async function ensureCompany(tx: Tx, bxId: string): Promise<string> {
  const ref = await getRef(tx, "company", bxId);
  if (ref?.localId) return ref.localId;
  const [c] = await tx.insert(schema.companies).values({ business: HS, name: "", externalSystem: SYS }).returning({ id: schema.companies.id });
  await putRef(tx, "company", bxId, "companies", c.id, null);
  return c.id;
}

async function importCompany(tx: Tx, ctx: Ctx, c: Raw) {
  const id = str(c.ID);
  if (!id) throw new SkipItem("bad_item");
  const hash = hashOf(c);
  const ref = await getRef(tx, "company", id);
  if (ref?.hash === hash && ref.localId) return "skipped" as const;
  const { custom, secrets, redacted } = splitFields("company", c, ctx, ["BANKING_DETAILS"]);
  const accountSecret = secrets.find((s) => isAccountLabel(s.label) || s.field === "BANKING_DETAILS");
  const iban = accountSecret ? (/[A-Z]{2}\d{2}[A-Z0-9 ]{11,34}/.exec(accountSecret.plain.toUpperCase())?.[0]?.replace(/\s/g, "") ?? (accountSecret.field === "BANKING_DETAILS" ? null : accountSecret.plain)) : null;
  const phone = toE164(Array.isArray(c.PHONE) ? (c.PHONE as Raw[])[0]?.VALUE : null);
  const email = normEmail(Array.isArray(c.EMAIL) ? (c.EMAIL as Raw[])[0]?.VALUE : null);
  const values = {
    business: HS, name: str(c.TITLE), legalAddress: str(c.ADDRESS_LEGAL) || str(c.REG_ADDRESS) || byLabel(custom, LEGAL_ADDRESS_LABEL_RE),
    regNo: byLabel(custom, REGNO_LABEL_RE), bank: byLabel(custom, BANK_LABEL_RE), phone, email, ownerId: userId(ctx, c.ASSIGNED_BY_ID), custom,
    externalSystem: SYS, createdAt: toDate(c.DATE_CREATE) ?? new Date(), updatedAt: new Date(),
    ...(iban ? { accountEnc: encrypt(iban), accountKid: currentKid() } : {}),
  };
  let localId = ref?.localId ?? null;
  if (localId) {
    const [cur] = await tx.select().from(schema.companies).where(eq(schema.companies.id, localId));
    await tx.update(schema.companies).set({
      ...values, regNo: values.regNo ?? cur?.regNo ?? null, bank: values.bank ?? cur?.bank ?? null, legalAddress: values.legalAddress || cur?.legalAddress || null,
    }).where(eq(schema.companies.id, localId));
  } else {
    const [row] = await tx.insert(schema.companies).values(values).returning({ id: schema.companies.id });
    localId = row.id;
  }
  await sealAll(tx, "company", localId, secrets);
  await archive(tx, "company", id, redacted);
  await putRef(tx, "company", id, "companies", localId, hash);
}

/** crm.requisite.list (компании): регистрационный номер / PVN. Реквизиты контактов — только архив. */
async function importRequisite(tx: Tx, _ctx: Ctx, r: Raw) {
  const id = str(r.ID);
  if (!id) throw new SkipItem("bad_item");
  await archive(tx, "requisite", id, r);
  if (str(r.ENTITY_TYPE_ID) !== "4" || !idOf(r.ENTITY_ID)) { await putRef(tx, "requisite", id, null, null, hashOf(r)); return; }
  const companyId = await ensureCompany(tx, str(r.ENTITY_ID));
  const regNo = str(r.RQ_VAT_ID) || str(r.RQ_INN) || str(r.RQ_COMPANY_REG_NO) || str(r.RQ_OGRN) || null;
  const name = str(r.RQ_COMPANY_NAME) || str(r.RQ_COMPANY_FULL_NAME);
  await tx.update(schema.companies).set({ ...(regNo ? { regNo } : {}), updatedAt: new Date() }).where(eq(schema.companies.id, companyId));
  if (name) await tx.update(schema.companies).set({ name }).where(and(eq(schema.companies.id, companyId), eq(schema.companies.name, "")));
  await putRef(tx, "requisite", id, "companies", companyId, hashOf(r));
}

/** crm.requisite.bankdetail.list: банк и номер счёта (счёт — только шифротекстом). */
async function importBankDetail(tx: Tx, _ctx: Ctx, b: Raw) {
  const id = str(b.ID);
  if (!id) throw new SkipItem("bad_item");
  const account = str(b.RQ_ACC_NUM) || str(b.RQ_IIK) || str(b.RQ_IBAN);
  const redacted: Raw = { ...b };
  for (const k of ["RQ_ACC_NUM", "RQ_IIK", "RQ_IBAN", "RQ_COR_ACC_NUM"]) if (str(b[k])) redacted[k] = SENSITIVE_MARK;
  await archive(tx, "bankDetail", id, redacted);
  const req = idOf(b.ENTITY_ID) ? await getRef(tx, "requisite", str(b.ENTITY_ID)) : undefined;
  if (req?.localTable === "companies" && req.localId) {
    await tx.update(schema.companies).set({
      ...(str(b.RQ_BANK_NAME) ? { bank: str(b.RQ_BANK_NAME) } : {}),
      ...(account ? { accountEnc: encrypt(account.replace(/\s/g, "")), accountKid: currentKid() } : {}), updatedAt: new Date(),
    }).where(eq(schema.companies.id, req.localId));
  }
  await putRef(tx, "bankDetail", id, req?.localId ? "companies" : null, req?.localId ?? null, hashOf(redacted));
}

type ContactIn = { name: string; phones: { value: string; type?: string }[]; emails: { value: string; type?: string }[] };

function multi(v: unknown, kind: "phone" | "email"): { value: string; type?: string }[] {
  const out: { value: string; type?: string }[] = [];
  for (const x of Array.isArray(v) ? (v as Raw[]) : []) {
    const value = kind === "phone" ? toE164(x?.VALUE) : normEmail(x?.VALUE);
    if (value && !out.some((o) => o.value === value)) out.push({ value, ...(str(x?.VALUE_TYPE) ? { type: str(x.VALUE_TYPE) } : {}) });
  }
  return out;
}

/** Существующая карточка того же человека: по любому телефону (E.164) или почте. Демо-карточки не используются. */
async function matchContact(tx: Tx, c: ContactIn): Promise<string | null> {
  const phones = c.phones.map((p) => p.value), emails = c.emails.map((e) => e.value);
  if (!phones.length && !emails.length) return null;
  const C = schema.contacts;
  const list = (xs: string[]) => sql.join(xs.map((x) => sql`${x}`), sql`, `);
  const conds = [
    phones.length ? sql`${C.phone} in (${list(phones)})` : null,
    phones.length ? sql`exists (select 1 from jsonb_array_elements(${C.phones}) e where e->>'value' in (${list(phones)}))` : null,
    emails.length ? sql`lower(${C.email}) in (${list(emails)})` : null,
    emails.length ? sql`exists (select 1 from jsonb_array_elements(${C.emails}) e where e->>'value' in (${list(emails)}))` : null,
  ].filter(Boolean);
  const [row] = await tx.select({ id: C.id }).from(C).where(sql`not (${C.tags} ? 'demo') and (${sql.join(conds as ReturnType<typeof sql>[], sql` or `)})`)
    .orderBy(sql`(${C.externalSystem} is null) desc`, asc(C.createdAt)).limit(1);
  return row?.id ?? null;
}

const unionBy = (a: { value: string; type?: string }[], b: { value: string; type?: string }[]) => [...a, ...b.filter((x) => !a.some((y) => y.value === x.value))];

/** Слить данные в карточку: телефоны и почты добавляются; имя и прочее — только в пустые поля (карточку панели не перетираем). */
async function mergeIntoContact(tx: Tx, id: string, c: ContactIn, extra: Partial<typeof schema.contacts.$inferInsert>, own: boolean) {
  const [cur] = await tx.select().from(schema.contacts).where(eq(schema.contacts.id, id));
  if (!cur) return;
  const phones = unionBy(cur.phones ?? [], c.phones);
  const emails = unionBy(cur.emails ?? [], c.emails);
  const set: Partial<typeof schema.contacts.$inferInsert> = {
    phones, emails, phone: cur.phone ?? phones[0]?.value ?? null, email: cur.email ?? emails[0]?.value ?? null,
    businesses: cur.businesses.includes(HS) ? cur.businesses : [...cur.businesses, HS],
  };
  if (own || !cur.name) set.name = c.name || cur.name;
  for (const [k, v] of Object.entries(extra) as [keyof typeof cur, unknown][]) {
    if (v === null || v === undefined || v === "") continue;
    if (k === "custom") { set.custom = { ...(cur.custom ?? {}), ...(v as CustomValues) }; continue; }
    if (own || cur[k] === null || cur[k] === undefined || cur[k] === "") (set as Record<string, unknown>)[k] = v;
  }
  await tx.update(schema.contacts).set(set).where(eq(schema.contacts.id, id));
}

async function insertContact(tx: Tx, c: ContactIn, extra: Partial<typeof schema.contacts.$inferInsert>): Promise<string> {
  const [row] = await tx.insert(schema.contacts).values({
    ...extra, name: c.name || c.phones[0]?.value || c.emails[0]?.value || "", phone: c.phones[0]?.value ?? null, email: c.emails[0]?.value ?? null,
    phones: c.phones, emails: c.emails, businesses: [HS], externalSystem: SYS,
  }).returning({ id: schema.contacts.id });
  return row.id;
}

/** Контакт Bitrix по ID: уже перенесённый или пустая заготовка (её заполнит пачка контактов). */
async function ensureContact(tx: Tx, bxId: string): Promise<string> {
  const ref = await getRef(tx, "contact", bxId);
  if (ref?.localId) return ref.localId;
  const id = await insertContact(tx, { name: "", phones: [], emails: [] }, {});
  await putRef(tx, "contact", bxId, "contacts", id, null);
  return id;
}

async function importContact(tx: Tx, ctx: Ctx, c: Raw) {
  const id = str(c.ID);
  if (!id) throw new SkipItem("bad_item");
  const hash = hashOf(c);
  const ref = await getRef(tx, "contact", id);
  if (ref?.hash === hash && ref.localId) return "skipped" as const;
  const { custom, secrets, redacted } = splitFields("contact", c, ctx);
  const input: ContactIn = {
    name: [str(c.NAME), str(c.SECOND_NAME), str(c.LAST_NAME)].filter(Boolean).join(" "),
    phones: multi(c.PHONE, "phone"), emails: multi(c.EMAIL, "email"),
  };
  const src = str(c.SOURCE_ID);
  const srcName = sourceName(ctx, src);
  const lang = langOf(byLabel(custom, LANG_LABEL_RE));
  const address = [str(c.ADDRESS), str(c.ADDRESS_CITY)].filter(Boolean).join(", ");
  const extra: Partial<typeof schema.contacts.$inferInsert> = {
    address: address || null, birthday: toDay(c.BIRTHDATE), ownerId: userId(ctx, c.ASSIGNED_BY_ID), sourceDetail: srcName ?? (src || null),
    source: channelOf(src, srcName ?? ""), ...(lang ? { language: lang } : {}), custom,
    note: str(c.COMMENTS) && !secrets.some((s) => s.field === "COMMENTS") ? bbToText(c.COMMENTS) : undefined,
    createdAt: toDate(c.DATE_CREATE) ?? undefined,
  };
  let localId = ref?.localId ?? null;
  let own = false;
  if (localId) {
    const [cur] = await tx.select({ ext: schema.contacts.externalSystem }).from(schema.contacts).where(eq(schema.contacts.id, localId));
    if (!cur) localId = null; else own = cur.ext === SYS;
  }
  if (!localId) {
    localId = await matchContact(tx, input);
    // склейка: найденная карточка (панели или другого контакта Bitrix) дополняется, но не перетирается
    own = false;
  }
  if (localId) await mergeIntoContact(tx, localId, input, extra, own);
  else localId = await insertContact(tx, input, extra);
  await sealAll(tx, "contact", localId, secrets);
  const companyIds = [...new Set([idOf(c.COMPANY_ID), ...(Array.isArray(c.COMPANY_IDS) ? (c.COMPANY_IDS as unknown[]).map(idOf) : [])].filter((x): x is string => !!x))];
  for (const bx of companyIds) {
    const companyId = await ensureCompany(tx, bx);
    await tx.insert(schema.contactCompanies).values({ contactId: localId, companyId }).onConflictDoNothing();
  }
  await archive(tx, "contact", id, redacted);
  await putRef(tx, "contact", id, "contacts", localId, hash);
}

// ------------------------------------------------------------------ лиды и сделки

async function addHistory(tx: Tx, dealId: string, from: string | null, to: string, at: Date) {
  await tx.insert(schema.dealStageHistory).values({ dealId, fromStage: from, toStage: to, at, actor: SYS, source: SYS });
}

/** Строка ленты сделки «из Bitrix» (без уведомлений и без обновления «последней активности»). */
async function timeline(tx: Tx, refKind: string, ext: string, row: { contactId: string; dealId: string | null; kind: string; text: string; at: Date }) {
  const ref = await getRef(tx, refKind, ext);
  const values = { contactId: row.contactId, business: HS, kind: row.kind, text: row.text.slice(0, 2000), ref: row.dealId ? `deal:${row.dealId}` : null, actor: SYS, createdAt: row.at };
  if (ref?.localId) { await tx.update(schema.activities).set(values).where(eq(schema.activities.id, ref.localId)); return ref.localId; }
  const [a] = await tx.insert(schema.activities).values(values).returning({ id: schema.activities.id });
  await putRef(tx, refKind, ext, "activities", a.id, null);
  return a.id;
}

async function contactForDeal(tx: Tx, ctx: Ctx, d: Raw, ext: string): Promise<string> {
  const cid = idOf(d.CONTACT_ID) ?? (Array.isArray(d.CONTACT_IDS) ? (d.CONTACT_IDS as unknown[]).map(idOf).find(Boolean) ?? null : null);
  if (cid) return ensureContact(tx, cid);
  const company = idOf(d.COMPANY_ID);
  if (company) {
    const companyId = await ensureCompany(tx, company);
    const [link] = await tx.select({ id: schema.contactCompanies.contactId }).from(schema.contactCompanies).where(eq(schema.contactCompanies.companyId, companyId)).limit(1);
    if (link) return link.id;
  }
  const ref = await getRef(tx, "dealContact", ext);
  if (ref?.localId) return ref.localId;
  let name = str(d.TITLE);
  if (company) { const [co] = await tx.select({ name: schema.companies.name }).from(schema.companies).innerJoin(schema.externalRefs, eq(schema.externalRefs.localId, schema.companies.id)).where(and(eq(schema.externalRefs.kind, "company"), eq(schema.externalRefs.externalId, company))); if (co?.name) name = co.name; }
  const id = await insertContact(tx, { name, phones: [], emails: [] }, { ownerId: userId(ctx, d.ASSIGNED_BY_ID) });
  await putRef(tx, "dealContact", ext, "contacts", id, null);
  return id;
}

async function importDeal(tx: Tx, ctx: Ctx, d: Raw) {
  const id = str(d.ID);
  if (!id) throw new SkipItem("bad_item");
  const hash = hashOf(d);
  const ref = await getRef(tx, "deal", id);
  if (ref?.hash === hash && ref.localId) return "skipped" as const;
  const { custom, secrets, redacted } = splitFields("deal", d, ctx);
  const st = await dealStage(tx, ctx, str(d.CATEGORY_ID) || "0", str(d.STAGE_ID), str(d.STAGE_SEMANTIC_ID));
  const contactId = await contactForDeal(tx, ctx, d, id);
  const companyId = idOf(d.COMPANY_ID) ? await ensureCompany(tx, str(d.COMPANY_ID)) : null;
  const src = str(d.SOURCE_ID), srcName = sourceName(ctx, src);
  const created = toDate(d.DATE_CREATE) ?? new Date();
  const moved = toDate(d.MOVED_TIME) ?? toDate(d.DATE_MODIFY) ?? created;
  const status = st.semantics === "won" ? "won" : st.semantics === "lost" ? "lost" : "open";
  const comments = str(d.COMMENTS) && !secrets.some((s) => s.field === "COMMENTS") ? bbToText(d.COMMENTS) : "";
  if (comments) custom.COMMENTS = { label: tl("orders.bitrix.comment"), type: "string", value: comments };
  const values = {
    business: HS, contactId, title: str(d.TITLE) || tl("orders.bitrix.dealN", { id }), stage: st.stage, pipelineId: st.pipelineId, stageKey: st.sk, status,
    value: centsToNumeric(toCents(d.OPPORTUNITY)), currency: str(d.CURRENCY_ID) || "EUR", source: channelOf(src, srcName ?? ""), sourceDetail: srcName ?? (src || null),
    campaign: str(d.UTM_CAMPAIGN) || null, ownerId: userId(ctx, d.ASSIGNED_BY_ID), lostReason: status === "lost" ? st.stageName : null,
    expectedAt: status === "open" ? toDate(d.CLOSEDATE) : null, stageChangedAt: moved, createdAt: created,
    closedAt: status !== "open" ? toDate(d.CLOSEDATE) ?? moved : null, custom, companyId, externalSystem: SYS, externalId: `deal:${id}`,
  } as const;
  let localId = ref?.localId ?? null;
  if (!localId && idOf(d.LEAD_ID)) {
    // Заявка этой сделки уже перенесена отдельной сделкой в «Заявки»: сделка занимает её место (одна сделка, история заявки остаётся).
    const leadRef = await getRef(tx, "lead", str(d.LEAD_ID));
    if (leadRef?.localId) {
      const [ld] = await tx.select({ id: schema.deals.id, stage: schema.deals.stage, externalId: schema.deals.externalId }).from(schema.deals).where(eq(schema.deals.id, leadRef.localId));
      // Только если заявку ещё не заняла другая сделка Bitrix: из одной заявки бывает несколько сделок (выигранная и проигранная),
      // и вторая не должна перезаписать первую.
      if (ld && !ld.externalId?.startsWith("deal:")) localId = ld.id;
    }
  }
  if (localId) {
    const [cur] = await tx.select({ stage: schema.deals.stage }).from(schema.deals).where(eq(schema.deals.id, localId));
    if (!cur) localId = null;
    else {
      await tx.update(schema.deals).set(values).where(eq(schema.deals.id, localId));
      if (cur.stage !== st.stage) await addHistory(tx, localId, cur.stage, st.stage, moved);
    }
  }
  if (!localId) {
    const [row] = await tx.insert(schema.deals).values(values).returning({ id: schema.deals.id });
    localId = row.id;
    await addHistory(tx, localId, null, st.stage, moved);
  }
  // значение, которое в Bitrix стёрли, не остаётся у нас (заявочные `lead:*` не трогаем)
  await tx.delete(schema.sensitiveValues).where(and(eq(schema.sensitiveValues.entityType, "deal"), eq(schema.sensitiveValues.entityId, localId),
    sql`${schema.sensitiveValues.field} not like 'lead:%'`, sql`${schema.sensitiveValues.field} not in (${sql.join([...secrets.map((s) => sql`${s.field}`), sql`''`], sql`, `)})`));
  await sealAll(tx, "deal", localId, secrets);
  if (idOf(d.LEAD_ID)) await leadNote(tx, str(d.LEAD_ID), localId, contactId);
  await archive(tx, "deal", id, redacted);
  await putRef(tx, "deal", id, "deals", localId, hash);
}

/** Заявка, ставшая сделкой: строка истории «Заявка №… от …» в ленте сделки (один раз) и ссылка заявки на сделку. */
async function leadNote(tx: Tx, leadId: string, dealId: string, contactId: string) {
  const [lead] = await tx.select({ data: schema.sourceArchive.data }).from(schema.sourceArchive)
    .where(and(eq(schema.sourceArchive.system, SYS), eq(schema.sourceArchive.kind, "lead"), eq(schema.sourceArchive.externalId, leadId)));
  const lref = await getRef(tx, "lead", leadId);
  if (lref?.localId !== dealId) await putRef(tx, "lead", leadId, "deals", dealId, lref?.hash ?? null);
  if (!lead) return;
  const at = toDate(lead.data.DATE_CREATE) ?? new Date();
  await timeline(tx, "leadNote", leadId, { contactId, dealId, kind: "lead", text: tl("orders.bitrix.leadNote", { id: leadId, title: str(lead.data.TITLE) }), at });
}

async function importLead(tx: Tx, ctx: Ctx, l: Raw) {
  const id = str(l.ID);
  if (!id) throw new SkipItem("bad_item");
  const hash = hashOf(l);
  const ref = await getRef(tx, "lead", id);
  if (ref?.hash === hash && ref.localId) return "skipped" as const;
  const { custom, secrets, redacted } = splitFields("lead", l, ctx);
  await archive(tx, "lead", id, redacted);
  // У заявки есть сделка: вторая сделка не создаётся, заявка ссылается на неё.
  const [dealArch] = await tx.select({ ext: schema.sourceArchive.externalId }).from(schema.sourceArchive)
    .where(and(eq(schema.sourceArchive.system, SYS), eq(schema.sourceArchive.kind, "deal"), sql`${schema.sourceArchive.data}->>'LEAD_ID' = ${id}`)).limit(1);
  const dealRef = dealArch ? await getRef(tx, "deal", dealArch.ext) : undefined;
  if (dealRef?.localId) {
    const [d] = await tx.select({ contactId: schema.deals.contactId }).from(schema.deals).where(eq(schema.deals.id, dealRef.localId));
    await putRef(tx, "lead", id, "deals", dealRef.localId, hash);
    if (d) {
      await sealAll(tx, "deal", dealRef.localId, secrets.map((s) => ({ ...s, field: `lead:${s.field}` })));
      await timeline(tx, "leadNote", id, { contactId: d.contactId, dealId: dealRef.localId, kind: "lead", text: tl("orders.bitrix.leadNote", { id, title: str(l.TITLE) }), at: toDate(l.DATE_CREATE) ?? new Date() });
    }
    return;
  }
  let localId = ref?.localId ?? null;
  if (localId) {
    const [cur] = await tx.select({ externalId: schema.deals.externalId }).from(schema.deals).where(eq(schema.deals.id, localId));
    if (!cur) localId = null;
    else if (!cur.externalId?.startsWith("lead:")) { await putRef(tx, "lead", id, "deals", localId, hash); return; } // заявку уже заняла сделка
  }
  // Контакт заявки: контакт Bitrix, иначе карточка из полей заявки (со склейкой по телефону и почте).
  let contactId: string;
  const cid = idOf(l.CONTACT_ID);
  if (cid) contactId = await ensureContact(tx, cid);
  else {
    const lc = await getRef(tx, "leadContact", id);
    const input: ContactIn = { name: [str(l.NAME), str(l.SECOND_NAME), str(l.LAST_NAME)].filter(Boolean).join(" ") || str(l.TITLE), phones: multi(l.PHONE, "phone"), emails: multi(l.EMAIL, "email") };
    const src0 = str(l.SOURCE_ID);
    const extra = { ownerId: userId(ctx, l.ASSIGNED_BY_ID), sourceDetail: sourceName(ctx, src0) ?? (src0 || null), source: channelOf(src0, sourceName(ctx, src0) ?? ""), createdAt: toDate(l.DATE_CREATE) ?? undefined };
    const found = lc?.localId ?? (await matchContact(tx, input));
    if (found) { await mergeIntoContact(tx, found, input, extra, false); contactId = found; }
    else contactId = await insertContact(tx, input, extra);
    await putRef(tx, "leadContact", id, "contacts", contactId, null);
  }
  const pipelineId = await ensurePipeline(tx, ctx, LEADS_PIPELINE);
  const sk = stageKeyOf(str(l.STATUS_ID) || "NEW");
  const [stRow] = await tx.select().from(schema.pipelineStages).where(and(eq(schema.pipelineStages.pipelineId, pipelineId), eq(schema.pipelineStages.key, sk)));
  if (!stRow) await ensureStage(tx, pipelineId, sk, { semantics: str(l.STATUS_SEMANTIC_ID) === "S" ? "won" : str(l.STATUS_SEMANTIC_ID) === "F" ? "lost" : "process" });
  const sem: StageSemantics = str(l.STATUS_SEMANTIC_ID) === "S" ? "won" : str(l.STATUS_SEMANTIC_ID) === "F" ? "lost" : stRow?.semantics ?? "process";
  const status = sem === "won" ? "won" : sem === "lost" ? "lost" : "open";
  const created = toDate(l.DATE_CREATE) ?? new Date();
  const moved = toDate(l.DATE_MODIFY) ?? created;
  const src = str(l.SOURCE_ID), srcName = sourceName(ctx, src);
  const comments = str(l.COMMENTS) && !secrets.some((s) => s.field === "COMMENTS") ? bbToText(l.COMMENTS) : "";
  if (comments) custom.COMMENTS = { label: tl("orders.bitrix.comment"), type: "string", value: comments };
  const stage = `${LEADS_PIPELINE}:${sk}`;
  const values = {
    business: HS, contactId, title: str(l.TITLE) || tl("orders.bitrix.leadN", { id }), stage, pipelineId, stageKey: sk, status,
    value: centsToNumeric(toCents(l.OPPORTUNITY)), currency: str(l.CURRENCY_ID) || "EUR", source: channelOf(src, srcName ?? ""), sourceDetail: srcName ?? (src || null),
    campaign: str(l.UTM_CAMPAIGN) || null, ownerId: userId(ctx, l.ASSIGNED_BY_ID), lostReason: status === "lost" ? stRow?.name ?? sk : null,
    stageChangedAt: moved, createdAt: created, closedAt: status !== "open" ? toDate(l.DATE_CLOSED) ?? moved : null, custom,
    externalSystem: SYS, externalId: `lead:${id}`,
  } as const;
  if (localId) {
    const [cur] = await tx.select({ stage: schema.deals.stage }).from(schema.deals).where(eq(schema.deals.id, localId));
    await tx.update(schema.deals).set(values).where(eq(schema.deals.id, localId));
    if (cur && cur.stage !== stage) await addHistory(tx, localId, cur.stage, stage, moved);
  } else {
    const [row] = await tx.insert(schema.deals).values(values).returning({ id: schema.deals.id });
    localId = row.id;
    await addHistory(tx, localId, null, stage, moved);
  }
  await sealAll(tx, "deal", localId, secrets.map((s) => ({ ...s, field: `lead:${s.field}` })));
  await putRef(tx, "lead", id, "deals", localId, hash);
}

// ------------------------------------------------------------------ товары

async function importSection(tx: Tx, _ctx: Ctx, s: Raw) {
  const id = str(s.ID);
  if (!id) throw new SkipItem("bad_item");
  await archive(tx, "productSection", id, s);
  await putRef(tx, "productSection", id, null, null, hashOf(s));
  const name = str(s.NAME);
  if (name) {
    await tx.execute(sql`update price_items p set "group" = ${name} from external_refs r join source_archive a on a.system = r.system and a.kind = 'product' and a.external_id = r.external_id
      where r.system = ${SYS} and r.kind = 'product' and r.local_id = p.id and a.data->>'SECTION_ID' = ${id}`);
  }
}

async function importProduct(tx: Tx, _ctx: Ctx, p: Raw) {
  const id = str(p.ID);
  if (!id) throw new SkipItem("bad_item");
  const hash = hashOf(p);
  const ref = await getRef(tx, "product", id);
  if (ref?.hash === hash && ref.localId) return "skipped" as const;
  const sectionId = idOf(p.SECTION_ID);
  const [sec] = sectionId ? await tx.select({ name: sql<string>`${schema.sourceArchive.data}->>'NAME'` }).from(schema.sourceArchive)
    .where(and(eq(schema.sourceArchive.system, SYS), eq(schema.sourceArchive.kind, "productSection"), eq(schema.sourceArchive.externalId, sectionId))) : [];
  const values = { business: HS, group: sec?.name ?? "", name: str(p.NAME) || tl("orders.bitrix.productN", { id }), price: centsToNumeric(toCents(p.PRICE)), active: str(p.ACTIVE) !== "N", sort: Number(str(p.SORT)) || 0 };
  let localId = ref?.localId ?? null;
  if (localId) { const r = await tx.update(schema.priceItems).set(values).where(eq(schema.priceItems.id, localId)).returning({ id: schema.priceItems.id }); if (!r.length) localId = null; }
  if (!localId) { const [row] = await tx.insert(schema.priceItems).values(values).returning({ id: schema.priceItems.id }); localId = row.id; }
  await archive(tx, "product", id, p);
  await putRef(tx, "product", id, "price_items", localId, hash);
}

async function dealOf(tx: Tx, ownerType: string, ownerId: string): Promise<{ id: string; contactId: string } | null> {
  const kind = ownerType === "1" || ownerType === "L" ? "lead" : ownerType === "2" || ownerType === "D" ? "deal" : null;
  if (!kind) return null;
  const ref = await getRef(tx, kind, ownerId);
  if (!ref?.localId || ref.localTable !== "deals") return null;
  const [d] = await tx.select({ id: schema.deals.id, contactId: schema.deals.contactId }).from(schema.deals).where(eq(schema.deals.id, ref.localId));
  return d ?? null;
}

async function importProductRows(tx: Tx, _ctx: Ctx, item: Raw) {
  const ownerType = str(item.ownerType) || "D", ownerId = str(item.ownerId);
  if (!ownerId || !Array.isArray(item.rows)) throw new SkipItem("bad_item");
  const deal = await dealOf(tx, ownerType, ownerId);
  if (!deal) throw new SkipItem("no_owner");
  const ext = `${ownerType}:${ownerId}`;
  await archive(tx, "productRows", ext, item);
  await tx.delete(schema.dealProductRows).where(eq(schema.dealProductRows.dealId, deal.id));
  let i = 0;
  for (const r of item.rows as Raw[]) {
    await tx.insert(schema.dealProductRows).values({
      dealId: deal.id, externalId: str(r.ID) || null, productExternalId: idOf(r.PRODUCT_ID), name: str(r.PRODUCT_NAME) || str(r.ORIGINAL_PRODUCT_NAME),
      quantity: String(Number(str(r.QUANTITY).replace(",", ".")) || 0), unit: str(r.MEASURE_NAME), priceCents: toCents(r.PRICE),
      discountCents: toCents(r.DISCOUNT_SUM), taxRate: str(r.TAX_RATE) ? String(Number(str(r.TAX_RATE))) : null, taxIncluded: str(r.TAX_INCLUDED) !== "N",
      sort: Number(str(r.SORT)) || (i += 10),
    });
  }
  await putRef(tx, "productRows", ext, "deals", deal.id, hashOf(item));
}

// ------------------------------------------------------------------ дела, комментарии, смарт-процессы

const ACT = { meeting: "1", call: "2", task: "3", email: "4" } as const;

async function importActivity(tx: Tx, ctx: Ctx, a: Raw) {
  const id = str(a.ID);
  if (!id) throw new SkipItem("bad_item");
  const hash = hashOf(a);
  const ref = await getRef(tx, "activity", id);
  if (ref?.hash === hash) return "skipped" as const;
  const ownerType = str(a.OWNER_TYPE_ID), ownerId = str(a.OWNER_ID);
  const deal = await dealOf(tx, ownerType, ownerId);
  const comms = Array.isArray(a.COMMUNICATIONS) ? (a.COMMUNICATIONS as Raw[]) : [];
  let contactId = deal?.contactId ?? null;
  if (!contactId && ownerType === "3") contactId = (await getRef(tx, "contact", ownerId))?.localId ?? null;
  if (!contactId) { const c = comms.find((x) => str(x.ENTITY_TYPE_ID) === "3" && idOf(x.ENTITY_ID)); if (c) contactId = (await getRef(tx, "contact", str(c.ENTITY_ID)))?.localId ?? null; }
  if (!contactId && ownerType === "4") {
    const co = await getRef(tx, "company", ownerId);
    if (co?.localId) { const [l] = await tx.select({ id: schema.contactCompanies.contactId }).from(schema.contactCompanies).where(eq(schema.contactCompanies.companyId, co.localId)).limit(1); contactId = l?.id ?? null; }
  }
  if (!contactId) throw new SkipItem("no_contact");
  const type = str(a.TYPE_ID), provider = str(a.PROVIDER_ID).toUpperCase();
  const at = toDate(a.START_TIME) ?? toDate(a.CREATED) ?? new Date();
  const subject = str(a.SUBJECT);
  const incoming = str(a.DIRECTION) === "1";
  const responsible = userId(ctx, a.RESPONSIBLE_ID);
  const dealId = deal?.id ?? null;
  const redacted = { ...a };
  let mainTable: string | null = null, mainId: string | null = ref?.localId ?? null;

  if (type === ACT.call || provider.includes("CALL")) {
    const start = toDate(a.START_TIME), end = toDate(a.END_TIME);
    const dur = start && end ? Math.round((end.getTime() - start.getTime()) / 1000) : null;
    const phone = toE164(comms.find((x) => str(x.TYPE) === "PHONE")?.VALUE);
    const values = { business: HS, startedAt: at, durationSec: dur !== null && dur >= 0 && dur < 6 * 3600 ? dur : null, callerHash: phone ? hashPersonal(phone) : null, contactId, sourceManual: SYS, createdBy: responsible };
    if (mainId) { const r = await tx.update(schema.callEvents).set(values).where(eq(schema.callEvents.id, mainId)).returning({ id: schema.callEvents.id }); if (!r.length) mainId = null; }
    if (!mainId) { const [r] = await tx.insert(schema.callEvents).values(values).returning({ id: schema.callEvents.id }); mainId = r.id; }
    mainTable = "call_events";
    const mins = values.durationSec ? Math.max(1, Math.round(values.durationSec / 60)) : null;
    await timeline(tx, "activity.timeline", id, { contactId, dealId, kind: "call", at, text: (incoming ? tl("orders.bitrix.callIn", { minutes: mins ?? "—", subject }) : tl("orders.bitrix.callOut", { minutes: mins ?? "—", subject })).trim() });
  } else if (type === ACT.email || provider === "CRM_EMAIL") {
    const addr = normEmail(comms.find((x) => str(x.TYPE) === "EMAIL")?.VALUE);
    const thread = addr ?? `bitrix:email:${contactId}`;
    const C = schema.conversations;
    const [conv] = await tx.insert(C).values({ business: HS, channel: "email", externalId: thread, contactId, status: "closed", unread: 0, lastMessageAt: at, lastPreview: subject.slice(0, 140), createdAt: at })
      .onConflictDoUpdate({ target: [C.channel, C.externalId, C.business], set: { lastMessageAt: sql`greatest(${C.lastMessageAt}, ${at.toISOString()}::timestamptz)` } }).returning({ id: C.id });
    const body = htmlToText(a.DESCRIPTION);
    const text = [subject, body].filter(Boolean).join("\n\n").slice(0, 20000);
    const M = schema.messages;
    const [m] = await tx.insert(M).values({ conversationId: conv.id, direction: incoming ? "in" : "out", text, externalId: `bitrix:activity:${id}`, authorId: incoming ? null : responsible, delivery: "sent", createdAt: at })
      .onConflictDoUpdate({ target: M.externalId, set: { text, direction: incoming ? "in" : "out" } }).returning({ id: M.id });
    mainTable = "messages"; mainId = m.id;
    if (body) redacted.DESCRIPTION = body;
    await timeline(tx, "activity.timeline", id, { contactId, dealId, kind: "email", at, text: incoming ? tl("orders.bitrix.emailIn", { subject: subject || "—" }) : tl("orders.bitrix.emailOut", { subject: subject || "—" }) });
  } else if (provider.startsWith("IMOPENLINES")) {
    // Переписка открытых линий переносится отдельно: здесь только отметка в истории.
    await timeline(tx, "activity.timeline", id, { contactId, dealId, kind: "chat", at, text: tl("orders.bitrix.chat", { subject: subject || "—" }) });
  } else {
    const done = str(a.COMPLETED) === "Y";
    const meeting = type === ACT.meeting || provider === "CRM_MEETING";
    const descr = bbToText(a.DESCRIPTION);
    if (!done) {
      const T = schema.tasks;
      const values = {
        business: HS, title: (subject || (meeting ? tl("orders.bitrix.meeting") : tl("orders.bitrix.todo"))).slice(0, 300), dueAt: toDate(a.DEADLINE) ?? toDate(a.END_TIME),
        description: descr || null, contactId, dealId, assigneeId: responsible, labels: [SYS], data: { source: SYS, bitrixId: id }, refKey: `bitrix:activity:${id}`, createdAt: toDate(a.CREATED) ?? at,
      };
      const [t] = await tx.insert(T).values(values).onConflictDoUpdate({ target: T.refKey, targetWhere: sql`${T.refKey} is not null`, set: { title: values.title, dueAt: values.dueAt, description: values.description, assigneeId: values.assigneeId, dealId, contactId } }).returning({ id: T.id });
      mainTable = "tasks"; mainId = t.id;
    }
    await timeline(tx, "activity.timeline", id, { contactId, dealId, kind: meeting ? "meeting" : "task", at, text: done ? tl("orders.bitrix.todoDone", { subject: subject || "—" }) : tl("orders.bitrix.todoOpen", { subject: subject || "—" }) });
  }
  await archive(tx, "activity", id, redacted);
  await putRef(tx, "activity", id, mainTable, mainId, hash);
}

async function importComment(tx: Tx, ctx: Ctx, c: Raw) {
  const id = str(c.ID);
  if (!id) throw new SkipItem("bad_item");
  const hash = hashOf(c);
  const ref = await getRef(tx, "comment", id);
  if (ref?.hash === hash && ref.localId) return "skipped" as const;
  const et = str(c.ENTITY_TYPE).toLowerCase(), eid = str(c.ENTITY_ID);
  let entityType: "deal" | "contact" | null = null, entityId: string | null = null;
  if (et === "deal" || et === "lead") { const d = await dealOf(tx, et === "deal" ? "D" : "L", eid); if (d) { entityType = "deal"; entityId = d.id; } }
  else if (et === "contact") { const r = await getRef(tx, "contact", eid); if (r?.localId) { entityType = "contact"; entityId = r.localId; } }
  if (!entityType || !entityId) throw new SkipItem("no_owner");
  const author = userId(ctx, c.AUTHOR_ID);
  const body = bbToText(c.COMMENT) || "—";
  const values = { entityType, entityId, authorKind: author ? ("user" as const) : ("system" as const), authorId: author, body, createdAt: toDate(c.CREATED) ?? new Date() };
  let localId = ref?.localId ?? null;
  if (localId) { const r = await tx.update(schema.comments).set(values).where(eq(schema.comments.id, localId)).returning({ id: schema.comments.id }); if (!r.length) localId = null; }
  if (!localId) { const [r] = await tx.insert(schema.comments).values(values).returning({ id: schema.comments.id }); localId = r.id; }
  await archive(tx, "comment", id, c);
  await putRef(tx, "comment", id, "comments", localId, hash);
}

async function importSmartItem(tx: Tx, _ctx: Ctx, s: Raw) {
  const typeId = str(s.entityTypeId);
  const item = (s.item && typeof s.item === "object" ? s.item : null) as Raw | null;
  const id = item ? str(item.id ?? item.ID) : "";
  if (!typeId || !id) throw new SkipItem("bad_item");
  const ext = `${typeId}:${id}`;
  await archive(tx, "smartItem", ext, s);
  const parent = idOf(item!.parentId2 ?? item!.PARENT_ID_2);
  const deal = parent ? await dealOf(tx, "D", parent) : null;
  await putRef(tx, "smartItem", ext, deal ? "deals" : null, deal?.id ?? null, hashOf(s));
}

// ------------------------------------------------------------------ переписка открытых линий

const OL_DIR = { client: "in", operator: "out", bot: "out", system: "note" } as const;

/** Клиент переписки: контакт Bitrix, затем сделка или заявка, затем дело открытой линии (его клиент уже найден при переносе дел). */
async function olContact(tx: Tx, it: Raw): Promise<{ contactId: string; dealId: string | null } | null> {
  const deal = idOf(it.dealExternalId) ? await dealOf(tx, "D", str(it.dealExternalId)) : idOf(it.leadExternalId) ? await dealOf(tx, "L", str(it.leadExternalId)) : null;
  const cref = idOf(it.contactExternalId) ? await getRef(tx, "contact", str(it.contactExternalId)) : undefined;
  if (cref?.localId) return { contactId: cref.localId, dealId: deal?.id ?? null };
  if (deal) return { contactId: deal.contactId, dealId: deal.id };
  if (idOf(it.activityExternalId)) {
    const aref = await getRef(tx, "activity.timeline", str(it.activityExternalId));
    if (aref?.localId) {
      const [a] = await tx.select({ contactId: schema.activities.contactId, ref: schema.activities.ref }).from(schema.activities).where(eq(schema.activities.id, aref.localId));
      if (a?.contactId) return { contactId: a.contactId, dealId: a.ref?.startsWith("deal:") ? a.ref.slice(5) : null };
    }
  }
  return null;
}

/**
 * Переписка открытой линии (WhatsApp, Telegram, Instagram, чат сайта через Bitrix): один чат Bitrix — один диалог клиента
 * (`bitrix:ol:<chatId>`, закрыт, непрочитанных нет), сообщение — по своему ID один раз. Отметка в истории («Чат открытой линии»)
 * остаётся от переноса дел. Ни уведомлений, ни событий, ни «последней активности» клиента.
 */
async function importOlChat(tx: Tx, ctx: Ctx, it: Raw) {
  const chatId = str(it.chatId);
  const msgs = Array.isArray(it.messages) ? (it.messages as Raw[]) : [];
  if (!chatId) throw new SkipItem("bad_item");
  const who = await olContact(tx, it);
  if (!who) throw new SkipItem("no_contact");
  const channel = olChannelOf(it.channel);
  const mark = tl("orders.bitrix.hiddenValue");
  const rows = msgs.map((m) => {
    const files = (Array.isArray(m.files) ? (m.files as Raw[]) : []).map((f) => {
      const u = str(f.url);
      const url = /^https:\/\//.test(u) ? u : u.startsWith("/") ? `${BITRIX_ORIGIN}${u}` : "";
      return { url, mime: str(f.mime) || "application/octet-stream", name: str(f.name) || tl("orders.bitrix.fileN", { n: 1 }) };
    }).filter((f) => f.url);
    const raw = bbToText(m.text);
    const masked = maskSensitive(raw, mark);
    const text = (masked.text || files.map((f) => f.name).join(", ")).slice(0, 20000);
    const author = String(m.authorType) as keyof typeof OL_DIR;
    return {
      id: str(m.id), at: toDate(m.date) ?? new Date(), direction: OL_DIR[author] ?? "note", text, files, secret: masked.hit ? raw : null,
      authorId: author === "operator" ? userId(ctx, m.authorId) : null,
    };
  })
    // 16.12 owner: «не делай лишнего мусора» — служебные строки Bitrix («Создана новая сделка», «Обращение направлено…»,
    // «В данном канале у оператора ограничено время…») и пустые сообщения не переносим: только то, что писали люди.
    .filter((m) => m.id && m.direction !== "note" && (m.text.trim() || m.files.length))
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  const first = rows[0]?.at ?? new Date(), last = rows.at(-1);
  const C = schema.conversations;
  const [conv] = await tx.insert(C).values({
    business: HS, channel, externalId: `bitrix:ol:${chatId}`, contactId: who.contactId, status: "closed", unread: 0,
    lastMessageAt: last?.at ?? first, lastPreview: (last?.text ?? "").slice(0, 140), createdAt: first,
  }).onConflictDoUpdate({ target: [C.channel, C.externalId, C.business], set: { contactId: who.contactId } }).returning({ id: C.id });
  const M = schema.messages;
  let added = 0;
  for (const m of rows) {
    const [r] = await tx.insert(M).values({
      conversationId: conv.id, direction: m.direction, text: m.text, attachments: m.files, externalId: `bitrix:ol:${m.id}`, authorId: m.authorId, delivery: "sent", createdAt: m.at,
    }).onConflictDoNothing({ target: M.externalId }).returning({ id: M.id });
    if (!r) continue;
    added++;
    if (m.secret) await seal(tx, "message", r.id, "text", tl("orders.bitrix.chatText"), m.secret);
  }
  // дата и строка диалога — по самому позднему сообщению (пачки одного чата приходят в любом порядке)
  await tx.execute(sql`update conversations c set last_message_at = m.created_at, last_preview = left(m.text, 140),
    created_at = least(c.created_at, (select min(created_at) from messages where conversation_id = c.id))
    from (select created_at, text from messages where conversation_id = ${conv.id} order by created_at desc limit 1) m where c.id = ${conv.id}`);
  const ext = `${chatId}:${str(it.sessionId) || "-"}:${rows[0]?.id ?? "0"}`;
  await archive(tx, "olChat", ext, { ...it, messages: rows.map((m) => ({ id: m.id, direction: m.direction, text: m.text, at: m.at.toISOString(), files: m.files })) });
  await putRef(tx, "olChat", ext, "conversations", conv.id, null);
  if (!added) return "skipped" as const;
}

// ------------------------------------------------------------------ вход

type Handler = (tx: Tx, ctx: Ctx, item: Raw) => Promise<void | "skipped">;
const HANDLERS: Record<BitrixKind, Handler> = {
  users: importUser, statuses: importStatus, categories: importCategory, fields: importFields, productSections: importSection, products: importProduct,
  companies: importCompany, requisites: importRequisite, bankDetails: importBankDetail, contacts: importContact, leads: importLead, deals: importDeal,
  productRows: importProductRows, activities: importActivity, timelineComments: importComment, smartItems: importSmartItem, olChats: importOlChat,
};

const itemId = (kind: BitrixKind, it: Raw) => str(kind === "productRows" ? it.ownerId : kind === "smartItems" ? (it.item as Raw | undefined)?.id : kind === "fields" ? it.entity : kind === "olChats" ? it.chatId : it.ID) || "?";

/** Одна пачка одного вида. Каждая запись — своя транзакция: ошибка одной не откатывает соседей. */
/** Нулевой символ (\u0000) Postgres в тексте не принимает, а в Bitrix он встречается в названиях: убираем во всём объекте. */
function stripNul<T>(v: T): T {
  if (typeof v === "string") return v.replace(/\u0000/g, "") as T;
  if (Array.isArray(v)) return v.map(stripNul) as T;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, stripNul(x)])) as T;
  return v;
}

export async function importBitrixBatch(kind: BitrixKind, rawItems: Raw[]): Promise<BatchResult> {
  const items = rawItems.map(stripNul);
  const need = NEEDS_FIELDS[kind];
  if (need) {
    const [f] = await db().select({ id: schema.customFieldDefs.id }).from(schema.customFieldDefs).where(and(eq(schema.customFieldDefs.system, SYS), eq(schema.customFieldDefs.entity, need))).limit(1);
    const [fa] = f ? [f] : await db().select({ id: schema.sourceArchive.id }).from(schema.sourceArchive).where(and(eq(schema.sourceArchive.system, SYS), eq(schema.sourceArchive.kind, "fields"), eq(schema.sourceArchive.externalId, need))).limit(1);
    if (!fa) throw new FieldsFirstError(need);
  }
  const ctx = await loadCtx();
  const res: BatchResult = { saved: 0, skipped: 0, failed: 0, errors: [] };
  for (const it of items) {
    try {
      const r = await db().transaction((tx) => HANDLERS[kind](tx, ctx, it));
      if (r === "skipped") res.skipped++; else res.saved++;
    } catch (e) {
      res.failed++;
      if (res.errors.length < 50) res.errors.push(e instanceof SkipItem ? { id: itemId(kind, it), code: e.code } : { id: itemId(kind, it), code: "failed", detail: e instanceof Error ? e.message.slice(0, 200) : String(e) });
      if (!(e instanceof SkipItem)) console.error(`[bitrix] ${kind} ${itemId(kind, it)}`, e);
    }
  }
  return res;
}

// ------------------------------------------------------------------ сводка

export type ImportSummary = {
  kinds: Record<string, number>;
  pipelines: { key: string; name: string; deals: number; sumCents: number }[];
  contacts: number; companies: number; people: number; sensitive: number;
};

export async function bitrixSummary(): Promise<ImportSummary> {
  const kinds = await db().select({ kind: schema.sourceArchive.kind, n: sql<number>`count(*)::int` }).from(schema.sourceArchive).where(eq(schema.sourceArchive.system, SYS)).groupBy(schema.sourceArchive.kind);
  const P = schema.pipelines, D = schema.deals;
  const pipes = await db().select({ key: P.key, name: P.name, deals: sql<number>`count(${D.id})::int`, sum: sql<string>`coalesce(sum(${D.value}), 0)::text` })
    .from(P).leftJoin(D, eq(D.pipelineId, P.id)).where(eq(P.source, SYS)).groupBy(P.id, P.key, P.name, P.sort).orderBy(asc(P.sort), asc(P.key));
  const [[c], [co], [u], [s]] = await Promise.all([
    db().select({ n: sql<number>`count(*)::int` }).from(schema.contacts).where(eq(schema.contacts.externalSystem, SYS)),
    db().select({ n: sql<number>`count(*)::int` }).from(schema.companies).where(eq(schema.companies.externalSystem, SYS)),
    db().select({ n: sql<number>`count(*)::int` }).from(schema.externalRefs).where(and(eq(schema.externalRefs.system, SYS), eq(schema.externalRefs.kind, "user"))),
    db().select({ n: sql<number>`count(*)::int` }).from(schema.sensitiveValues),
  ]);
  return {
    kinds: Object.fromEntries(kinds.map((k) => [k.kind, k.n])),
    pipelines: pipes.map((p) => ({ key: p.key, name: p.name, deals: p.deals, sumCents: toCents(p.sum) })),
    contacts: c?.n ?? 0, companies: co?.n ?? 0, people: u?.n ?? 0, sensitive: s?.n ?? 0,
  };
}

/** Для тестов и сверки: пометка чувствительного в архиве. */
export const isSensitiveMark = (v: unknown) => !!v && typeof v === "object" && (v as Raw).$sensitive === true;
