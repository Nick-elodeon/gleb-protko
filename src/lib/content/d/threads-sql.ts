/** SQL helpers shared by the content plan and «Лента Threads» (no imports from the plan modules: no cycles). */
import { sql } from "drizzle-orm";
import { schema } from "@/lib/db";

/**
 * Feed drafts of «Лента Threads» (source `threads`, not born in the unified plan) are not plan ideas: the plan grid, the free-slot
 * search and the rubric history leave them out. Ideas of the unified plan (`details.threads.origin = 'plan'`) stay plan ideas.
 */
export const notThreadsFeedRow = sql`(${schema.contentIdeas.source} <> 'threads' or coalesce(${schema.contentIdeas.details}->'threads'->>'origin', '') = 'plan')`;
