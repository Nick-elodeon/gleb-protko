/** Facts for the messaging agents (package 5A): catalog, knowledge base, thread. Server only. */
import { and, asc, desc, eq, ne } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import { getSetting } from "../settings";
import { toCents } from "../money";
import type { CatalogLine, Corpus, KnowledgeLine } from "./guard";

const MAX_CATALOG = 80;
const MAX_KB = 14;
const KB_CHARS = 700;

/** Catalog of a business: HomeStory `price_items`, Polar services and passes with a price. Prices come from here only. */
export async function loadCatalog(business: Business): Promise<CatalogLine[]> {
  if (business === "homestory") {
    const rows = await db().select().from(schema.priceItems).where(and(eq(schema.priceItems.business, "homestory"), eq(schema.priceItems.active, true)))
      .orderBy(asc(schema.priceItems.sort), asc(schema.priceItems.name)).limit(MAX_CATALOG);
    return rows.map((r): CatalogLine => ({ id: r.id, name: r.name, unit: r.unit, group: r.group, price: toCents(r.price) / 100 }));
  }
  const [services, passes] = await Promise.all([getSetting("polar.services"), getSetting("polar.passTypes")]);
  return ([
    ...services.map((s): CatalogLine => ({ id: `service:${s.key}`, name: s.name, unit: "сеанс", price: s.price, durationMin: s.durationMin })),
    ...passes.map((p): CatalogLine => ({ id: `pass:${p.key}`, name: p.title, unit: "абонемент", price: p.price })),
  ] as CatalogLine[]).filter((l) => l.price !== null || l.durationMin);
}

/** Active knowledge of the business (FAQ, rules). Truncated; nothing personal lives here. */
export async function loadKnowledge(business: Business): Promise<KnowledgeLine[]> {
  const rows = await db().select().from(schema.knowledgeEntries)
    .where(and(eq(schema.knowledgeEntries.business, business), eq(schema.knowledgeEntries.status, "active"), ne(schema.knowledgeEntries.kind, "lesson")))
    .orderBy(desc(schema.knowledgeEntries.updatedAt)).limit(MAX_KB);
  return rows.map((r) => ({ title: r.title, content: r.content.slice(0, KB_CHARS) }));
}

const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
const DAY_RU = { mon: "пн", tue: "вт", wed: "ср", thu: "чт", fri: "пт", sat: "сб", sun: "вс" } as const;

/** Opening hours as text (Polar, only after the owner confirmed them). */
export async function hoursLine(business: Business): Promise<string | null> {
  if (business !== "polar") return null;
  if (!(await getSetting("polar.hoursConfirmed"))) return null;
  const h = await getSetting("polar.hours");
  return DAYS.map((d) => `${DAY_RU[d]} ${h[d] ? `${h[d]![0]}–${h[d]![1]}` : "закрыто"}`).join(", ");
}

export async function loadCorpus(business: Business): Promise<Corpus> {
  const [catalog, knowledge, hours, presets] = await Promise.all([
    loadCatalog(business), loadKnowledge(business), hoursLine(business),
    business === "homestory" ? getSetting("homestory.discountPresets") : Promise.resolve([]),
  ]);
  const extra = [...(hours ? [`Часы работы: ${hours}`] : []), ...presets.map((p) => `Скидка «${p.label}» ${p.percent} %`)];
  return { catalog, knowledge, extra };
}

/** Last messages of a conversation, oldest first; internal notes are never included. */
export async function threadMessages(conversationId: string, limit = 20) {
  const rows = await db().select().from(schema.messages)
    .where(and(eq(schema.messages.conversationId, conversationId), ne(schema.messages.direction, "note")))
    .orderBy(desc(schema.messages.createdAt)).limit(limit);
  return rows.reverse();
}

export async function lastInbound(conversationId: string) {
  const [m] = await db().select().from(schema.messages)
    .where(and(eq(schema.messages.conversationId, conversationId), eq(schema.messages.direction, "in"))).orderBy(desc(schema.messages.createdAt)).limit(1);
  return m ?? null;
}
