/**
 * Клиент один, способов связи много (0057). `contact_identities` — все телефоны, почты, Instagram, Telegram, WhatsApp, Messenger
 * клиента с уникальным (вид, значение): по нему `findOrCreateContact` находит человека, который написал с запасного номера.
 * Здесь же — поиск и оценка «возможных дублей» (`contact_duplicates`): общий телефон/почта/Instagram + похожее имя.
 *
 * Модуль не импортирует `service.ts` (service зовёт его): нормализация телефона повторяет `normalizePhone` (тест сверяет).
 */
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Contact } from "../db/schema";
import type { Tx } from "../mutate";
import type { IdentityKind, IdentitySource, DuplicateReason } from "../db/schema/identity";

type Q = Tx | ReturnType<typeof db>;

export const DUPLICATE_MIN_SCORE = 65;
/** Склейку можно расклеить столько дней. */
export const UNDO_DAYS = 30;

// ------------------------------------------------------------------ нормализация

/** То же, что `normalizePhone` в service.ts (E.164; 8 цифр — Латвия). */
export function normPhone(p?: string | null): string | null {
  if (!p) return null;
  const d = p.replace(/[^\d+]/g, "");
  if (!d) return null;
  if (d.startsWith("+")) return d;
  if (d.length === 8) return `+371${d}`;
  return `+${d}`;
}

export function normalizeIdentity(kind: IdentityKind, value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const v = String(value).trim();
  if (!v) return null;
  switch (kind) {
    case "phone": return normPhone(v);
    case "email": return v.toLowerCase();
    case "ig_username": return v.replace(/^@/, "").trim().toLowerCase() || null;
    case "wa_id": return v.replace(/\D/g, "") || null;
    default: return v;
  }
}

export type IdentityInput = { kind: IdentityKind; value: string; channel?: string | null; business?: string | null; source?: IdentitySource };

/** Ключ канала для подписи по каналу, из которого пришло обращение. */
export function channelKey(source: string | null | undefined, kind?: IdentityKind): string | null {
  if (kind === "ig_id" || kind === "ig_username") return "instagram";
  if (kind === "tg_id") return "telegram_bot";
  if (kind === "messenger_psid") return "messenger";
  switch (source) {
    case "whatsapp": return "whatsapp";
    case "instagram": return "instagram";
    case "telegram": return "telegram_bot";
    case "email": return "email";
    case "phone": return "calls";
    case "web": case "meta_lead": return "form";
    case "altegio": return "altegio";
    case "sms": return "sms";
    default: return source ?? null;
  }
}

type RowIds = Pick<Contact, "phone" | "email" | "phones" | "emails" | "igUserId" | "igUsername" | "telegramId">;
/** Все способы связи, записанные в самой карточке (основные и дополнительные, в т.ч. из Битрикса). */
export function identitiesOfRow(c: RowIds): IdentityInput[] {
  const out: IdentityInput[] = [];
  const add = (kind: IdentityKind, v: string | null | undefined) => { const value = normalizeIdentity(kind, v); if (value) out.push({ kind, value }); };
  add("phone", c.phone); for (const p of c.phones ?? []) add("phone", p?.value);
  add("email", c.email); for (const e of c.emails ?? []) add("email", e?.value);
  add("ig_id", c.igUserId); add("ig_username", c.igUsername); add("tg_id", c.telegramId);
  const seen = new Set<string>();
  return out.filter((i) => { const k = `${i.kind}:${i.value}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

// ------------------------------------------------------------------ запись

/**
 * Записать способы связи карточки. Значение, которое уже принадлежит другому клиенту, не переписывается — такие вернём как `taken`
 * (вызывающий решит: это «возможный дубль»). Своё значение только обновляет «видели».
 */
export async function recordIdentities(q: Q, contactId: string, items: IdentityInput[]): Promise<{ added: number; taken: { kind: IdentityKind; value: string; contactId: string }[] }> {
  const I = schema.contactIdentities;
  const taken: { kind: IdentityKind; value: string; contactId: string }[] = [];
  let added = 0;
  const seen = new Set<string>();
  for (const it of items) {
    const value = normalizeIdentity(it.kind, it.value);
    if (!value) continue;
    const key = `${it.kind}:${value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const [row] = await q.insert(I).values({ contactId, kind: it.kind, value, channel: it.channel ?? null, business: it.business ?? null, source: it.source ?? "contact" })
      .onConflictDoNothing().returning({ id: I.id });
    if (row) { added++; continue; }
    const [cur] = await q.select({ id: I.id, contactId: I.contactId, channel: I.channel, business: I.business }).from(I).where(and(eq(I.kind, it.kind), eq(I.value, value)));
    if (!cur) continue;
    if (cur.contactId === contactId) {
      await q.update(I).set({ lastSeenAt: new Date(), ...(cur.channel ? {} : { channel: it.channel ?? null }), ...(cur.business ? {} : { business: it.business ?? null }) }).where(eq(I.id, cur.id));
    } else taken.push({ kind: it.kind, value, contactId: cur.contactId });
  }
  return { added, taken };
}

/** Перечитать карточку и записать её способы связи; чужие совпадения становятся подсказками «возможный дубль». */
export async function syncContactIdentities(contactId: string, opts: { channel?: string | null; business?: string | null; source?: IdentitySource } = {}): Promise<void> {
  const [c] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, contactId));
  if (!c) return;
  const items = identitiesOfRow(c).map((i) => ({ ...i, channel: opts.channel ?? channelKey(c.source, i.kind), business: opts.business ?? null, source: opts.source ?? ("contact" as const) }));
  const { taken } = await recordIdentities(db(), contactId, items);
  for (const o of new Set(taken.map((t) => t.contactId))) await suggestPair(contactId, o, { forceReason: { kind: "shared_value", weight: 0 } });
}

/** Каждая карточка — её значения; одно значение у двух карточек достаётся более свежей по активности (как в миграции 0057). */
export async function syncAllIdentities(): Promise<number> {
  const r = await db().execute(sql`
    ${sql.raw(RAW_CTE)}
    INSERT INTO contact_identities (contact_id, kind, value, channel, source)
    SELECT DISTINCT ON (kind, value) contact_id, kind, value,
      CASE WHEN src = 'bitrix' THEN 'bitrix' WHEN kind IN ('ig_id','ig_username') THEN 'instagram' WHEN kind = 'tg_id' THEN 'telegram_bot'
           WHEN source_channel = 'whatsapp' THEN 'whatsapp' WHEN source_channel = 'email' THEN 'email' WHEN source_channel = 'phone' THEN 'calls'
           WHEN source_channel IN ('web','meta_lead') THEN 'form' ELSE NULL END, src
    FROM norm WHERE value IS NOT NULL
    ORDER BY kind, value, last_activity_at DESC
    ON CONFLICT DO NOTHING`);
  return (r as unknown as { count?: number }).count ?? 0;
}

/** Значения всех карточек одним запросом (тот же разбор, что в миграции 0057): `norm(contact_id, kind, value, last_activity_at, source_channel, src)`. */
const RAW_CTE = `
WITH raw AS (
  SELECT id AS contact_id, 'phone'::text AS kind, phone AS v, last_activity_at, source::text AS source_channel, CASE WHEN external_system = 'bitrix' THEN 'bitrix' ELSE 'contact' END AS src FROM contacts WHERE phone IS NOT NULL AND NOT (tags ? 'demo')
  UNION ALL SELECT c.id, 'phone', e->>'value', c.last_activity_at, c.source::text, CASE WHEN c.external_system = 'bitrix' THEN 'bitrix' ELSE 'contact' END FROM contacts c, jsonb_array_elements(c.phones) e WHERE NOT (c.tags ? 'demo')
  UNION ALL SELECT id, 'email', email, last_activity_at, source::text, CASE WHEN external_system = 'bitrix' THEN 'bitrix' ELSE 'contact' END FROM contacts WHERE email IS NOT NULL AND NOT (tags ? 'demo')
  UNION ALL SELECT c.id, 'email', e->>'value', c.last_activity_at, c.source::text, CASE WHEN c.external_system = 'bitrix' THEN 'bitrix' ELSE 'contact' END FROM contacts c, jsonb_array_elements(c.emails) e WHERE NOT (c.tags ? 'demo')
  UNION ALL SELECT id, 'ig_id', ig_user_id, last_activity_at, 'instagram', 'contact' FROM contacts WHERE ig_user_id IS NOT NULL AND NOT (tags ? 'demo')
  UNION ALL SELECT id, 'ig_username', ig_username, last_activity_at, 'instagram', 'contact' FROM contacts WHERE ig_username IS NOT NULL AND NOT (tags ? 'demo')
  UNION ALL SELECT id, 'tg_id', telegram_id, last_activity_at, 'telegram', 'contact' FROM contacts WHERE telegram_id IS NOT NULL AND NOT (tags ? 'demo')
), norm AS (
  SELECT contact_id, kind, last_activity_at, source_channel, src,
    CASE kind
      WHEN 'phone' THEN (CASE
        WHEN regexp_replace(v, '[^\\d+]', '', 'g') = '' THEN NULL
        WHEN regexp_replace(v, '[^\\d+]', '', 'g') LIKE '+%' THEN regexp_replace(v, '[^\\d+]', '', 'g')
        WHEN length(regexp_replace(v, '[^\\d+]', '', 'g')) = 8 THEN '+371' || regexp_replace(v, '[^\\d+]', '', 'g')
        ELSE '+' || regexp_replace(v, '[^\\d+]', '', 'g') END)
      WHEN 'email' THEN NULLIF(lower(btrim(v)), '')
      WHEN 'ig_username' THEN NULLIF(lower(regexp_replace(btrim(v), '^@', '')), '')
      ELSE NULLIF(btrim(v), '') END AS value
  FROM raw
)`;

// ------------------------------------------------------------------ поиск

export type IdentityHit = { contact: Contact; via: IdentityKind[] };

/**
 * Карточки, у которых есть хотя бы один из способов связи: по таблице способов и (на случай, если её ещё не дополнили) по самим полям карточки.
 * Карточки с тегом demo не возвращаются никогда.
 */
export async function findByIdentities(items: IdentityInput[], q: Q = db()): Promise<IdentityHit[]> {
  const list = items.map((i) => ({ kind: i.kind, value: normalizeIdentity(i.kind, i.value) })).filter((i): i is { kind: IdentityKind; value: string } => !!i.value);
  if (!list.length) return [];
  const C = schema.contacts, I = schema.contactIdentities;
  const by = (k: IdentityKind) => list.filter((i) => i.kind === k).map((i) => i.value);
  const phones = by("phone"), emails = by("email"), igIds = by("ig_id"), tgIds = by("tg_id");
  const idConds = list.map((i) => and(eq(I.kind, i.kind), eq(I.value, i.value)));
  const viaIdent = await q.select({ contactId: I.contactId, kind: I.kind }).from(I).where(or(...idConds));
  // only kinds that are card fields; none of them (e.g. only a Messenger PSID) — no query (an empty `or()` would match every card)
  const fieldConds = [
    phones.length ? inArray(C.phone, phones) : undefined, emails.length ? inArray(C.email, emails) : undefined,
    igIds.length ? inArray(C.igUserId, igIds) : undefined, tgIds.length ? inArray(C.telegramId, tgIds) : undefined,
  ].filter((x) => x !== undefined);
  const direct = fieldConds.length ? await q.select({ id: C.id }).from(C).where(or(...fieldConds)) : [];
  const via = new Map<string, Set<IdentityKind>>();
  for (const r of viaIdent) (via.get(r.contactId) ?? via.set(r.contactId, new Set()).get(r.contactId)!).add(r.kind);
  for (const r of direct) if (!via.has(r.id)) via.set(r.id, new Set());
  if (!via.size) return [];
  const rows = await q.select().from(C).where(and(inArray(C.id, [...via.keys()]), sql`not (${C.tags} ? 'demo')`));
  return rows.map((contact) => ({ contact, via: [...(via.get(contact.id) ?? [])] }));
}

/** Из нескольких найденных карточек — та, где было последнее движение (при равенстве — старшая по созданию). */
export function pickMostRecent<T extends { contact: Pick<Contact, "lastActivityAt" | "createdAt"> }>(hits: T[]): T {
  return [...hits].sort((a, b) => b.contact.lastActivityAt.getTime() - a.contact.lastActivityAt.getTime() || a.contact.createdAt.getTime() - b.contact.createdAt.getTime())[0];
}

// ------------------------------------------------------------------ оценка дублей

const CYR: Record<string, string> = { а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "j", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "c", ч: "ch", ш: "sh", щ: "sh", ъ: "", ы: "i", ь: "", э: "e", ю: "ju", я: "ja" };
/** Имя → слова латиницей без диакритики и знаков («Илзе Берзиня» → [ilze, berzinja]; «Ilze B.» → [ilze, b]). */
export function nameTokens(name: string | null | undefined): string[] {
  if (!name) return [];
  const base = name.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  const lat = [...base].map((ch) => CYR[ch] ?? ch).join("");
  return lat.split(/[^a-z0-9]+/).filter(Boolean);
}
/** Имя-заглушка (номер, «Новый клиент», пусто) ничего не говорит о человеке. */
export function isRealName(name: string | null | undefined): boolean {
  const t = nameTokens(name);
  if (!t.length) return false;
  if (/^(novyj|novyy|novyi|new|klient|client|bez|imeni|unknown)$/.test(t.join(""))) return false;
  if (/новый клиент|без имени/i.test(name ?? "")) return false;
  return !/^\d+$/.test(t.join(""));
}
function lev(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)] as number[]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return dp[a.length][b.length];
}
const ratio = (a: string, b: string) => 1 - lev(a, b) / Math.max(a.length, b.length, 1);

export type NameMatch = "exact" | "partial" | "similar" | "conflict" | "unknown";
export function compareNames(a: string | null | undefined, b: string | null | undefined): NameMatch {
  if (!isRealName(a) || !isRealName(b)) return "unknown";
  const ta = nameTokens(a), tb = nameTokens(b);
  if ([...ta].sort().join(" ") === [...tb].sort().join(" ")) return "exact";
  const [s, l] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  let initials = 0, solid = 0;
  const used = new Set<number>();
  for (const w of s) {
    let hit = -1, isInitial = false;
    l.forEach((x, i) => {
      if (hit >= 0 || used.has(i)) return;
      if (x === w || ratio(x, w) >= 0.8) hit = i;
      else if (w.length === 1 && x.startsWith(w)) { hit = i; isInitial = true; } else if (x.length === 1 && w.startsWith(x)) { hit = i; isInitial = true; }
    });
    if (hit < 0) { initials = -1; break; }
    used.add(hit);
    if (isInitial) initials++; else solid++;
  }
  if (initials >= 0 && solid >= 1) return "partial";
  const avg = ta.reduce((acc, w) => acc + Math.max(...tb.map((x) => ratio(w, x))), 0) / ta.length;
  if (avg >= 0.75) return "similar";
  return avg < 0.5 ? "conflict" : "unknown";
}

const W = { phone: 0.8, email: 0.8, ig_username: 0.6, ig_id: 0.97, tg_id: 0.97, wa_id: 0.9, messenger_psid: 0.97, name_exact: 0.6, name_partial: 0.5, name_similar: 0.3 } as const;

export type PairSide = { name: string | null | undefined; keys: Iterable<string> };
/** Оценка пары карточек 0–99 и причины. Одно только имя — не повод (нужен общий способ связи). */
export function scorePair(a: PairSide, b: PairSide): { score: number; reasons: DuplicateReason[] } {
  const ka = new Set(a.keys), reasons: DuplicateReason[] = [];
  let miss = 1;
  for (const k of new Set(b.keys)) {
    if (!ka.has(k)) continue;
    const kind = k.slice(0, k.indexOf(":")) as IdentityKind;
    const w = W[kind] ?? 0.5;
    reasons.push({ kind, value: k.slice(k.indexOf(":") + 1), weight: w });
    miss *= 1 - w;
  }
  if (!reasons.length) return { score: 0, reasons: [] };
  const nm = compareNames(a.name, b.name);
  const nw = nm === "exact" ? W.name_exact : nm === "partial" ? W.name_partial : nm === "similar" ? W.name_similar : 0;
  if (nw) { reasons.push({ kind: `name_${nm}`, weight: nw }); miss *= 1 - nw; }
  let p = 1 - miss;
  if (nm === "conflict") { p *= 0.85; reasons.push({ kind: "name_conflict", weight: 0 }); }
  return { score: Math.min(99, Math.round(p * 100)), reasons };
}

const pairOrder = (x: string, y: string): [string, string] => (x < y ? [x, y] : [y, x]);

async function keysOf(q: Q, ids: string[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>(ids.map((i) => [i, new Set()]));
  if (!ids.length) return out;
  const rows = await q.select().from(schema.contacts).where(inArray(schema.contacts.id, ids));
  for (const r of rows) for (const i of identitiesOfRow(r)) out.get(r.id)!.add(`${i.kind}:${i.value}`);
  const idr = await q.select({ contactId: schema.contactIdentities.contactId, kind: schema.contactIdentities.kind, value: schema.contactIdentities.value }).from(schema.contactIdentities).where(inArray(schema.contactIdentities.contactId, ids));
  for (const r of idr) out.get(r.contactId)!.add(`${r.kind}:${r.value}`);
  return out;
}

/** Предложить пару: считает оценку, пропускает пары, про которые человек сказал «разные люди». Возвращает запись или null. */
export async function suggestPair(x: string, y: string, opts: { forceReason?: DuplicateReason; min?: number } = {}): Promise<{ id: string; score: number } | null> {
  if (x === y) return null;
  const [a, b] = pairOrder(x, y);
  const D = schema.contactDuplicates;
  const [cur] = await db().select().from(D).where(and(eq(D.contactA, a), eq(D.contactB, b)));
  if (cur && cur.status !== "open") return null;
  const rows = await db().select({ id: schema.contacts.id, name: schema.contacts.name, tags: schema.contacts.tags }).from(schema.contacts).where(inArray(schema.contacts.id, [a, b]));
  if (rows.length !== 2 || rows.some((r) => r.tags.includes("demo"))) return null;
  const keys = await keysOf(db(), [a, b]);
  const na = rows.find((r) => r.id === a)!.name, nb = rows.find((r) => r.id === b)!.name;
  let { score, reasons } = scorePair({ name: na, keys: keys.get(a)! }, { name: nb, keys: keys.get(b)! });
  if (opts.forceReason) { reasons = [...reasons, opts.forceReason]; score = Math.max(score, DUPLICATE_MIN_SCORE + 5); }
  if (score < (opts.min ?? DUPLICATE_MIN_SCORE)) return null;
  const [row] = await db().insert(D).values({ contactA: a, contactB: b, score, reasons }).onConflictDoUpdate({
    target: [D.contactA, D.contactB], set: { score, reasons, updatedAt: new Date() }, setWhere: eq(D.status, "open"),
  }).returning({ id: D.id, score: D.score });
  return row ?? null;
}

/** Для одной карточки: найти похожих по способам связи и записать подсказки. Не бросает ошибок (вызывается при приёме сообщений). */
export async function suggestDuplicatesFor(contactId: string): Promise<number> {
  try {
    const [c] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, contactId));
    if (!c || c.tags.includes("demo")) return 0;
    const items = identitiesOfRow(c);
    const hits = await findByIdentities(items);
    const I = schema.contactIdentities;
    const ig = items.find((i) => i.kind === "ig_username");
    const sameLogin = ig ? await db().select({ id: I.contactId }).from(I).where(and(eq(I.kind, "ig_username"), eq(I.value, ig.value))) : [];
    const others = new Set([...hits.map((h) => h.contact.id), ...sameLogin.map((r) => r.id)]);
    others.delete(contactId);
    let n = 0;
    for (const o of others) if (await suggestPair(contactId, o)) n++;
    return n;
  } catch (e) {
    console.error("[identity] suggestDuplicatesFor", e);
    return 0;
  }
}

/** Ночной обход: дописать способы связи всех карточек, найти пары с общим значением, оценить, убрать устаревшие снимки склеек. */
export async function sweepDuplicates(): Promise<{ identities: number; candidates: number; suggested: number; purged: number }> {
  const identities = await syncAllIdentities();
  const D = schema.contactDuplicates;
  const pairs = (await db().execute(sql`
    ${sql.raw(RAW_CTE)}
    SELECT DISTINCT least(a.contact_id, b.contact_id)::text AS a, greatest(a.contact_id, b.contact_id)::text AS b
    FROM norm a JOIN norm b ON a.kind = b.kind AND a.value = b.value AND a.contact_id < b.contact_id
    WHERE a.value IS NOT NULL
    UNION
    SELECT least(i.contact_id, c.contact_id)::text, greatest(i.contact_id, c.contact_id)::text
    FROM contact_identities i JOIN norm c ON c.kind = i.kind AND c.value = i.value AND c.contact_id <> i.contact_id`)) as unknown as { a: string; b: string }[];
  let suggested = 0;
  for (const p of pairs) if (await suggestPair(p.a, p.b)) suggested++;
  // подсказки, у которых одна из карточек уже склеена, тут не остаются (внешний ключ), а «открытые» без причины не нужны
  await db().delete(D).where(and(eq(D.status, "open"), sql`${D.score} < ${DUPLICATE_MIN_SCORE}`));
  // срок «Расклеить» вышел: из журнала склейки уходят персональные данные карточки-источника
  const purged = await db().update(schema.contactMerges).set({ absorbed: {}, keptBefore: {}, moved: {} })
    .where(and(sql`${schema.contactMerges.undoUntil} < now()`, sql`${schema.contactMerges.absorbed} <> '{}'::jsonb`)).returning({ id: schema.contactMerges.id });
  return { identities, candidates: pairs.length, suggested, purged: purged.length };
}

// ------------------------------------------------------------------ показ

export type OpenDuplicate = { id: string; score: number; reasons: DuplicateReason[]; other: Pick<Contact, "id" | "name" | "phone" | "email" | "businesses" | "createdAt" | "lastActivityAt"> };
/** Открытые подсказки для карточки (только про клиентов, которых человек может видеть — фильтр по предприятиям вызывающий). */
export async function openDuplicatesOf(contactId: string, q: Q = db()): Promise<OpenDuplicate[]> {
  const D = schema.contactDuplicates, C = schema.contacts;
  const rows = await q.select().from(D).where(and(eq(D.status, "open"), or(eq(D.contactA, contactId), eq(D.contactB, contactId))));
  if (!rows.length) return [];
  const otherIds = rows.map((r) => (r.contactA === contactId ? r.contactB : r.contactA));
  const others = await q.select({ id: C.id, name: C.name, phone: C.phone, email: C.email, businesses: C.businesses, createdAt: C.createdAt, lastActivityAt: C.lastActivityAt }).from(C).where(inArray(C.id, otherIds));
  return rows.map((r) => ({ id: r.id, score: r.score, reasons: r.reasons, other: others.find((o) => o.id === (r.contactA === contactId ? r.contactB : r.contactA))! }))
    .filter((r) => r.other).sort((a, b) => b.score - a.score);
}

export type ReachRow = { id: string; kind: IdentityKind; value: string; channel: string | null; business: string | null; source: string; lastSeenAt: Date };
export async function reachOf(contactId: string, q: Q = db()): Promise<ReachRow[]> {
  const I = schema.contactIdentities;
  const rows = await q.select().from(I).where(eq(I.contactId, contactId));
  const order: Record<string, number> = { phone: 0, email: 1, ig_id: 2, ig_username: 3, tg_id: 4, wa_id: 5, messenger_psid: 6 };
  return rows.map((r) => ({ id: r.id, kind: r.kind, value: r.value, channel: r.channel, business: r.business, source: r.source, lastSeenAt: r.lastSeenAt }))
    // ig_id скрыт, если есть логин: человеку нужен логин, а числовой id — только для поиска
    .filter((r, _i, all) => !(r.kind === "ig_id" && all.some((x) => x.kind === "ig_username")))
    .sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9) || a.value.localeCompare(b.value));
}
