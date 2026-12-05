/**
 * Idea engine (IE2/IE3, migration 0035_idea_engine; ported from Social Assist docs/design/IDEA-ENGINE.md §B.4).
 *   idea_analysis — the analysis card and the three forecast scores of an idea at the moment it was shown (for calibration later);
 *   idea_outcomes — what a published post really did at its measurement windows (early / final), read from `media_insights`;
 *   idea_leaders  — the weekly leaders (posts that clearly beat the brand's usual post), used by the next plan.
 * Only additive. Read-only towards Meta: the numbers come from the existing insights sync.
 */
import { pgTable, uuid, text, integer, jsonb, boolean, index, uniqueIndex, real } from "drizzle-orm/pg-core";
import { ts } from "./_helpers";
import { businessEnum } from "./core";
import { contentIdeas } from "./content";

export const ideaAnalysis = pgTable("idea_analysis", {
  id: uuid("id").primaryKey().defaultRandom(),
  ideaId: uuid("idea_id").notNull().references(() => contentIdeas.id, { onDelete: "cascade" }),
  business: businessEnum("business"),
  /** Idea engine policy (2 = unified plan + analysis + scores). */
  policyVersion: integer("policy_version").notNull(),
  /** The analysis card (`AnalysisCard`). */
  card: jsonb("card").$type<Record<string, unknown>>().notNull(),
  trend: integer("trend").notNull(),
  viral: integer("viral").notNull(),
  sell: integer("sell").notNull(),
  /** Parts of the formulas, weights, n_own, the formula version: everything the «?» showed. */
  components: jsonb("components").$type<Record<string, unknown>>().notNull().default({}),
  /** Model tier / judge state («main+fast», «rules»). */
  model: text("model"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("idea_analysis_idea_idx").on(t.ideaId), index("idea_analysis_created_idx").on(t.createdAt)]);

export const ideaOutcomes = pgTable("idea_outcomes", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  /** null = a post of the brand that came from no idea (it still counts for the brand's norm). */
  ideaId: uuid("idea_id"),
  postId: uuid("post_id"),
  /** instagram | facebook | threads */
  network: text("network").notNull(),
  /** Comparable group: reel | story | feed (Instagram) | post (Facebook). */
  format: text("format").notNull(),
  /** Instagram media id / Facebook post id. */
  remoteId: text("remote_id").notNull(),
  /** early | final */
  windowKind: text("window_kind").notNull(),
  /** likes, comments, engagement, late, and whatever the read permissions already give (reach, saves, shares, views). */
  metrics: jsonb("metrics").$type<Record<string, unknown>>().notNull().default({}),
  /** likes + 3 × comments; null when the counters are unreadable. */
  engagement: real("engagement"),
  /** Followers of the account at measurement time (null = unknown). */
  exposure: integer("exposure"),
  boosted: boolean("boosted").notNull().default(false),
  publishedAt: ts("published_at").notNull(),
  measuredAt: ts("measured_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("idea_outcomes_remote_window_idx").on(t.remoteId, t.windowKind), index("idea_outcomes_biz_idx").on(t.business, t.network, t.format, t.publishedAt)]);

export const ideaLeaders = pgTable("idea_leaders", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  outcomeId: uuid("outcome_id").notNull().references(() => ideaOutcomes.id, { onDelete: "cascade" }),
  ideaId: uuid("idea_id").notNull(),
  network: text("network").notNull(),
  format: text("format").notNull(),
  lift: real("lift").notNull(),
  liftShrunk: real("lift_shrunk").notNull(),
  groupSize: integer("group_size").notNull(),
  /** Hypotheses from the idea's own card (format, hook type, topic, motive, proof). */
  reasons: jsonb("reasons").$type<{ kind: string; value: string }[]>().notNull().default([]),
  /** Only likes and comments were readable (no reach / saves): «по неполным метрикам». */
  incomplete: boolean("incomplete").notNull().default(true),
  /** candidate | used | expired */
  status: text("status").notNull().default("candidate"),
  usedInIdeaIds: jsonb("used_in_idea_ids").$type<string[]>().notNull().default([]),
  /** Monday (YYYY-MM-DD, Riga) of the weekly decision. */
  weekStart: text("week_start").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("idea_leaders_outcome_idx").on(t.outcomeId), index("idea_leaders_biz_idx").on(t.business, t.weekStart)]);
