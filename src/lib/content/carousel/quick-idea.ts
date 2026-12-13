/**
 * The quiet plan idea of a carousel started outside the plan (`/content/carousel/new`). Redesign 13.12: opening the screen creates
 * nothing — the idea is made (or the person's open one is reused) only when «Сделать» is pressed (`POST /api/content/plan/realise`
 * with `quickNew`). One open quick idea per person and business is reused, never a pile of empty ones.
 */
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import { createIdea } from "@/lib/content/d/ideas";
import { QUICK_CAROUSEL_SOURCE, quickCarouselTitle } from "./quick-start";

type Idea = typeof schema.contentIdeas.$inferSelect;

/** The person's open quick idea of this business (nothing started from it yet), or null. */
export async function findOpenQuickIdea(userId: string, business: Business): Promise<string | null> {
  const [open] = await db().select({ id: schema.contentIdeas.id }).from(schema.contentIdeas).where(and(
    eq(schema.contentIdeas.business, business), eq(schema.contentIdeas.source, QUICK_CAROUSEL_SOURCE), isNull(schema.contentIdeas.postId),
    sql`${schema.contentIdeas.details}->>'quickBy' = ${userId}`, sql`not (coalesce(${schema.contentIdeas.details}, '{}'::jsonb) ? 'realise')`,
  )).orderBy(desc(schema.contentIdeas.createdAt)).limit(1);
  return open?.id ?? null;
}

/** The open quick idea with this request (reused and updated), else a new one. */
export async function openQuickIdea(s: Session, business: Business, brief: string): Promise<string> {
  const id = await findOpenQuickIdea(s.userId, business);
  if (id) {
    await db().update(schema.contentIdeas).set({ title: quickCarouselTitle(brief), details: sql`coalesce(${schema.contentIdeas.details}, '{}'::jsonb) || ${JSON.stringify({ quickBrief: brief })}::jsonb`, updatedAt: new Date() }).where(eq(schema.contentIdeas.id, id));
    return id;
  }
  return (await createIdea(s, { business, title: quickCarouselTitle(brief), format: "carousel", source: QUICK_CAROUSEL_SOURCE, details: { quickBrief: brief, quickBy: s.userId } })).id;
}

/** The id of a quick carousel that has no idea yet (the screen before «Сделать»). */
export const NEW_QUICK_IDEA_ID = "00000000-0000-0000-0000-000000000000";

/** The not-yet-saved idea the screen shows before «Сделать»: nothing of it is in the database. */
export function virtualQuickIdea(userId: string, business: Business, brief: string): Idea {
  const now = new Date();
  return {
    id: NEW_QUICK_IDEA_ID, title: quickCarouselTitle(brief), format: "carousel", pillar: "experience", hook: "", cta: "", business, plannedAt: null, status: "new",
    details: { quickBrief: brief, quickBy: userId }, source: QUICK_CAROUSEL_SOURCE, planRunId: null, postId: null, used: false, parentIdeaId: null, lineage: null, createdAt: now, updatedAt: now,
  } as unknown as Idea;
}
