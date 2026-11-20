import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { loadFeatureFlags } from "@/lib/auth/flags";

/** Текст клиентов Polar не уходит в ИИ (решение владельца). Включить можно только флагом `ai.polar_triage_text`. */
export const POLAR_NO_AI_TEXT = "Для клиентов Polar переписка не уходит в ИИ.";

async function polarTextAllowed(): Promise<boolean> {
  return (await loadFeatureFlags())["ai.polar_triage_text"] === true;
}

/** Контакт относится к Polar: в его бизнесах, в его диалогах или сделках. */
export async function contactIsPolar(contactId: string): Promise<boolean> {
  if (await polarTextAllowed()) return false;
  const [c] = await db().select({ b: schema.contacts.businesses }).from(schema.contacts).where(eq(schema.contacts.id, contactId));
  if (c && Array.isArray(c.b) && (c.b as string[]).includes("polar")) return true;
  const [v] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.conversations).where(and(eq(schema.conversations.contactId, contactId), eq(schema.conversations.business, "polar")));
  if ((v?.n ?? 0) > 0) return true;
  const [d] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.deals).where(and(eq(schema.deals.contactId, contactId), eq(schema.deals.business, "polar")));
  return (d?.n ?? 0) > 0;
}

export async function conversationIsPolar(business: string | null | undefined, contactId?: string | null): Promise<boolean> {
  if (await polarTextAllowed()) return false;
  if (business === "polar") return true;
  return contactId ? contactIsPolar(contactId) : false;
}
