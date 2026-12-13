/**
 * Job `content-idea-drafts` (worker, every 30 min): planned ideas of the next 72 h that have no post yet become written posts
 * (`draftFromIdea` with generation), so the owner finds them ready for approval. Plan carousels that the pipeline finished
 * («ready», checks passed) are put into «Решения» the same way a photo post is.
 *
 * Idempotent: each idea is claimed by an atomic update (`details.draftClaim`, released on failure, stale after 30 min);
 * `draftFromIdea` itself refuses a second post for an idea. Without the AI (no key, pause, budget) nothing happens and the next
 * run tries again; a gateway error on one idea releases its claim and the job goes on.
 */
import { and, eq, gt, inArray, isNotNull, isNull, lte, ne, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { aiReady, AiUnavailable } from "@/lib/ai";
import { UserError } from "@/lib/crm/errors";
import { draftFromIdea } from "./ideas";
import { DRAFT_AHEAD_MS, AUTO_DRAFTS_OFF } from "./plan-run";

export const IDEA_DRAFTS_CRON = "17,47 * * * *";
const CLAIM_STALE_MS = 30 * 60_000;
const MAX_PER_RUN = 12;

export type IdeaDraftsResult = { skipped?: string; drafted: string[]; failed: number; submitted: string[] };

const CI = () => schema.contentIdeas;

/** Claim one idea (true = this run owns it). */
export async function claimIdea(id: string, now = new Date()): Promise<boolean> {
  const stale = new Date(now.getTime() - CLAIM_STALE_MS).toISOString();
  const rows = await db().update(CI()).set({ details: sql`${CI().details} || ${JSON.stringify({ draftClaim: now.toISOString() })}::jsonb` })
    .where(and(eq(CI().id, id), isNull(CI().postId), eq(CI().status, "planned"),
      sql`(${CI().details}->>'draftClaim' is null or (${CI().details}->>'draftClaim')::timestamptz < ${stale}::timestamptz)`))
    .returning({ id: CI().id });
  return rows.length === 1;
}
async function releaseIdea(id: string, error?: string) {
  await db().update(CI()).set({ details: sql`(${CI().details} - 'draftClaim') || ${JSON.stringify(error ? { draftError: error.slice(0, 200) } : {})}::jsonb` }).where(eq(CI().id, id));
}

export async function runIdeaDrafts(now = new Date()): Promise<IdeaDraftsResult> {
  const out: IdeaDraftsResult = { drafted: [], failed: 0, submitted: [] };
  // owner 13.12: «не надо после добавления плана самому запускать создание всего подряд» — a plan idea becomes a post
  // ONLY by «Реализовать». The job just puts finished plan carousels into «Решения».
  if (AUTO_DRAFTS_OFF) { out.submitted = await submitReadyPlanCarousels().catch(() => []); return { ...out, skipped: "owner" }; }
  if (!(await aiReady().catch(() => false))) return { ...out, skipped: "ai" };
  const rows = await db().select().from(CI())
    // Threads posts are written and approved in the Threads week, never turned into Instagram posts here.
    .where(and(eq(CI().status, "planned"), isNull(CI().postId), isNotNull(CI().business), isNotNull(CI().plannedAt), gt(CI().plannedAt, now), lte(CI().plannedAt, new Date(now.getTime() + DRAFT_AHEAD_MS)), ne(CI().source, "threads")))
    .orderBy(CI().plannedAt).limit(MAX_PER_RUN);
  for (const idea of rows) {
    if (!(await claimIdea(idea.id, now))) continue;
    try {
      const r = await draftFromIdea(idea, null, { autoGenerate: true });
      if (r.created) out.drafted.push(r.post.id);
      await db().update(CI()).set({ details: sql`${CI().details} - 'draftClaim' - 'draftError'` }).where(eq(CI().id, idea.id));
    } catch (e) {
      out.failed++;
      await releaseIdea(idea.id, e instanceof AiUnavailable || e instanceof UserError ? (e as Error).message : "ошибка, повторим");
      if (!(e instanceof AiUnavailable) && !(e instanceof UserError)) console.error("[content-idea-drafts]", (e as Error).message);
    }
  }
  out.submitted = await submitReadyPlanCarousels().catch(() => []);
  return out;
}

/** Plan carousels the pipeline finished (version built, checks passed): ONE `post.publish` card each, as for a photo post. */
export async function submitReadyPlanCarousels(): Promise<string[]> {
  const P = schema.posts;
  const rows = await db().select({ id: P.id }).from(P)
    .where(and(eq(P.format, "carousel"), eq(P.status, "ready"), isNotNull(P.ideaId), inArray(P.origin, ["plan", "occasion", "trend"]), gt(P.currentVersion, 0))).limit(20);
  const done: string[] = [];
  const { submitCarousel } = await import("@/lib/content/carousel/pipeline");
  for (const r of rows) {
    try { if ((await submitCarousel(r.id, { kind: "system" })).approvalId) done.push(r.id); } catch { /* a blocking check: the studio shows what to fix */ }
  }
  return done;
}
