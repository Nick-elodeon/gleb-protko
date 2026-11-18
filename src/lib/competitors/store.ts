/** Competitors, their domains and pages, scanner settings (M5-2, E.2 п.3 and п.5). Every function takes a business: there is no cross-business read. */
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { Competitor, CompetitorKind, CompetitorPagePlatform } from "@/lib/db/schema";
import { UserError, NotFound } from "@/lib/crm/errors";
import { mutate, withTx, type Actor } from "@/lib/mutate";
import { normalizeDomain, matchBase } from "./domain";

const C = () => schema.competitors, D = () => schema.competitorDomains, P = () => schema.competitorPages, S = () => schema.competitorSettings;

export type CompetitorInput = { name: string; domains?: string[]; kind?: CompetitorKind; notes?: string; priceNotes?: string; metaPageId?: string; instagram?: string };

export async function addCompetitor(business: Business, i: CompetitorInput, actor: Actor): Promise<Competitor> {
  const name = i.name.trim().slice(0, 80);
  if (!name) throw new UserError("Укажите название конкурента.");
  const domains = [...new Set((i.domains ?? []).map(normalizeDomain).filter(Boolean))];
  if ((i.domains ?? []).some((d) => d.trim() && !normalizeDomain(d))) throw new UserError("Адрес сайта выглядит неверно: нужен домен вида example.lv.");
  const kind = i.kind ?? "business";
  if (kind === "person" && domains.length === 0 && !i.metaPageId) { /* a person may be tracked by a link only */ }
  return withTx(async (tx) => {
    const taken = domains.length ? await tx.select({ d: D().domain, c: D().competitorId }).from(D()).where(and(eq(D().business, business), inArray(D().domain, domains))) : [];
    if (taken.length) throw new UserError(`Домен ${taken[0]!.d} уже закреплён за другим конкурентом.`, 409);
    const dup = await tx.select({ id: C().id }).from(C()).where(and(eq(C().business, business), sql`lower(${C().name}) = ${name.toLowerCase()}`));
    if (dup.length) throw new UserError("Конкурент с таким названием уже есть.", 409);
    const [row] = await tx.insert(C()).values({ business, name, kind, notes: (i.notes ?? "").slice(0, 1000), priceNotes: (i.priceNotes ?? "").slice(0, 500), createdBy: actor.kind === "user" ? actor.id ?? null : null }).returning();
    for (const d of domains) await tx.insert(D()).values({ competitorId: row.id, business, domain: d });
    if (i.metaPageId?.trim()) await tx.insert(P()).values({ competitorId: row.id, business, platform: "meta", externalId: i.metaPageId.trim().replace(/\D/g, "").slice(0, 30) });
    if (i.instagram?.trim()) await tx.insert(P()).values({ competitorId: row.id, business, platform: "instagram", handle: i.instagram.trim().replace(/^@/, "").slice(0, 60) });
    await mutate(tx, { entityType: "competitor", entityId: row.id, action: "create", actor, changes: { name: [null, name], domains: [null, domains] } });
    return row;
  });
}

/** Competitor of THIS business or 404: the id alone never opens another business's row. */
export async function getCompetitor(business: Business, id: string): Promise<Competitor> {
  const [row] = await db().select().from(C()).where(and(eq(C().id, id), eq(C().business, business)));
  if (!row) throw new NotFound("Конкурент не найден");
  return row;
}

export async function updateCompetitor(business: Business, id: string, patch: Partial<Pick<Competitor, "name" | "notes" | "priceNotes" | "status" | "kind">>, actor: Actor): Promise<Competitor> {
  const before = await getCompetitor(business, id);
  const next = { ...(patch.name !== undefined ? { name: patch.name.trim().slice(0, 80) } : {}), ...(patch.notes !== undefined ? { notes: patch.notes.slice(0, 1000) } : {}), ...(patch.priceNotes !== undefined ? { priceNotes: patch.priceNotes.slice(0, 500) } : {}), ...(patch.status ? { status: patch.status } : {}), ...(patch.kind ? { kind: patch.kind } : {}) };
  return withTx(async (tx) => {
    const [row] = await tx.update(C()).set({ ...next, updatedAt: new Date() }).where(and(eq(C().id, id), eq(C().business, business))).returning();
    await mutate(tx, { entityType: "competitor", entityId: id, action: "update", actor, changes: Object.fromEntries(Object.entries(next).map(([k, v]) => [k, [(before as Record<string, unknown>)[k], v]])) });
    return row;
  });
}

export async function addDomain(business: Business, competitorId: string, domain: string, actor: Actor): Promise<string> {
  await getCompetitor(business, competitorId);
  const d = normalizeDomain(domain);
  if (!d) throw new UserError("Адрес сайта выглядит неверно: нужен домен вида example.lv.");
  const [taken] = await db().select({ c: D().competitorId }).from(D()).where(and(eq(D().business, business), eq(D().domain, d)));
  if (taken && taken.c !== competitorId) throw new UserError(`Домен ${d} уже закреплён за другим конкурентом.`, 409);
  await withTx(async (tx) => {
    await tx.insert(D()).values({ competitorId, business, domain: d }).onConflictDoNothing();
    await tx.update(schema.serpItems).set({ competitorId }).where(and(eq(schema.serpItems.business, business), eq(schema.serpItems.domain, d), sql`${schema.serpItems.competitorId} is null`));
    await tx.update(schema.auctionInsightsRows).set({ competitorId }).where(and(eq(schema.auctionInsightsRows.business, business), eq(schema.auctionInsightsRows.domain, d), sql`${schema.auctionInsightsRows.competitorId} is null`));
    await mutate(tx, { entityType: "competitor", entityId: competitorId, action: "update", actor, changes: { domain: [null, d] } });
  });
  return d;
}

export async function removeDomain(business: Business, competitorId: string, domain: string, actor: Actor): Promise<void> {
  await getCompetitor(business, competitorId);
  const d = normalizeDomain(domain);
  await withTx(async (tx) => {
    await tx.delete(D()).where(and(eq(D().business, business), eq(D().competitorId, competitorId), eq(D().domain, d)));
    await mutate(tx, { entityType: "competitor", entityId: competitorId, action: "update", actor, changes: { domain: [d, null] } });
  });
}

export async function addPage(business: Business, competitorId: string, p: { platform: CompetitorPagePlatform; externalId?: string; handle?: string }, actor: Actor): Promise<void> {
  await getCompetitor(business, competitorId);
  await withTx(async (tx) => {
    await tx.insert(P()).values({ competitorId, business, platform: p.platform, externalId: (p.externalId ?? "").replace(/\D/g, "").slice(0, 30), handle: (p.handle ?? "").replace(/^@/, "").slice(0, 60) }).onConflictDoNothing();
    await mutate(tx, { entityType: "competitor", entityId: competitorId, action: "update", actor, changes: { page: [null, `${p.platform}:${p.externalId ?? p.handle ?? ""}`] } });
  });
}

export type DomainMap = Map<string, { id: string; name: string }>;
/** `domain → competitor` of one business (active competitors only). */
export async function competitorDomainMap(business: Business): Promise<DomainMap> {
  const rows = await db().select({ d: D().domain, id: C().id, name: C().name }).from(D()).innerJoin(C(), eq(C().id, D().competitorId)).where(and(eq(D().business, business), ne(C().status, "archived")));
  return new Map(rows.map((r) => [r.d, { id: r.id, name: r.name }]));
}
export const competitorFor = (map: DomainMap, domain: string): { id: string; name: string } | null => { const b = matchBase(domain, map.keys()); return b ? map.get(b)! : null; };

export type ScannerSettings = { business: Business; enabled: boolean; location: string; device: "mobile" | "desktop"; langs: string[]; hotExtra: boolean; ourDomains: string[] };
export async function getScannerSettings(business: Business): Promise<ScannerSettings> {
  const [r] = await db().select().from(S()).where(eq(S().business, business));
  return { business, enabled: r?.enabled ?? true, location: r?.location ?? "Riga,Latvia", device: r?.device ?? "mobile", langs: r?.langs ?? ["lv", "ru"], hotExtra: r?.hotExtra ?? true, ourDomains: r?.ourDomains ?? [] };
}
export async function saveScannerSettings(business: Business, p: Partial<Omit<ScannerSettings, "business">>, actor: Actor): Promise<ScannerSettings> {
  const cur = await getScannerSettings(business);
  const next: ScannerSettings = {
    ...cur, ...(p.enabled !== undefined ? { enabled: p.enabled } : {}), ...(p.location !== undefined ? { location: p.location.trim().slice(0, 80) || cur.location } : {}),
    ...(p.device ? { device: p.device === "desktop" ? "desktop" : "mobile" } : {}), ...(p.langs ? { langs: p.langs.filter((l) => ["lv", "ru", "en"].includes(l)) } : {}),
    ...(p.hotExtra !== undefined ? { hotExtra: p.hotExtra } : {}), ...(p.ourDomains ? { ourDomains: [...new Set(p.ourDomains.map(normalizeDomain).filter(Boolean))] } : {}),
  };
  await withTx(async (tx) => {
    await tx.insert(S()).values({ business, enabled: next.enabled, location: next.location, device: next.device, langs: next.langs, hotExtra: next.hotExtra, ourDomains: next.ourDomains })
      .onConflictDoUpdate({ target: S().business, set: { enabled: next.enabled, location: next.location, device: next.device, langs: next.langs, hotExtra: next.hotExtra, ourDomains: next.ourDomains, updatedAt: new Date() } });
    await mutate(tx, { entityType: "competitor_settings", entityId: business, action: "update", actor, changes: { settings: [cur, next] } });
  });
  return next;
}

/** Our own domains: from the settings and from the landing pages of the business. */
export async function ourDomains(business: Business): Promise<Set<string>> {
  const s = await getScannerSettings(business);
  const pages = await db().select({ u: schema.landingPages.url }).from(schema.landingPages).where(eq(schema.landingPages.business, business));
  return new Set([...s.ourDomains, ...pages.map((p) => normalizeDomain(p.u))].filter(Boolean));
}

// ------------------------------------------------------------------ keywords to watch (E.2 п.5)

/** «Следить» on a keyword of THIS business. The keyword id alone never changes another business's row. */
export async function setWatch(business: Business, keywordId: string, on: boolean, actor: Actor): Promise<void> {
  const K = schema.kwKeywords;
  const [k] = await db().select({ id: K.id, w: K.watchSerp, status: K.status }).from(K).where(and(eq(K.id, keywordId), eq(K.business, business)));
  if (!k) throw new NotFound("Ключ не найден");
  if (on && (k.status === "negative" || k.status === "rejected")) throw new UserError("Минус-слово или отклонённый ключ отслеживать нельзя.", 422);
  if (k.w === on) return;
  await withTx(async (tx) => {
    await tx.update(K).set({ watchSerp: on, updatedAt: new Date() }).where(eq(K.id, keywordId));
    await mutate(tx, { entityType: "kw_keyword", entityId: keywordId, action: "update", actor, changes: { watchSerp: [k.w, on] } });
  });
}

/** Mark up to `limit` hot keywords (then warm ones) as watched: the plan's 30 keys per business to start. */
export async function watchHot(business: Business, actor: Actor, limit = 30): Promise<number> {
  const K = schema.kwKeywords;
  const rows = await db().select().from(K).where(and(eq(K.business, business), ne(K.status, "negative"), ne(K.status, "rejected"), eq(K.watchSerp, false), inArray(K.intent, ["hot", "warm"])));
  const taken = (await db().select({ n: sql<number>`count(*)::int` }).from(K).where(and(eq(K.business, business), eq(K.watchSerp, true))))[0]?.n ?? 0;
  const pick = rows.sort((a, b) => Number(b.intent === "hot") - Number(a.intent === "hot") || a.text.localeCompare(b.text)).slice(0, Math.max(0, limit - taken));
  for (const k of pick) await setWatch(business, k.id, true, actor);
  return pick.length;
}
