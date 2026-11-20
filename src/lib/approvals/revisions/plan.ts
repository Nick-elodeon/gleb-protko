/**
 * Версия 2 для контент-плана недели (`content.plan`): по комментарию («замени пятницу», «без поста в субботу») ИИ выбирает идеи,
 * которые заменить или убрать; новую идею пишет тот же `content_idea_writer`, что и кнопка «Заменить идею» (те же проверки: цен, акций и
 * обещаний ИИ не придумывает). Даты и слоты остаются как были: перенос на другой день ИИ не делает, это правка в плане.
 * Идеи плана меняются в той же транзакции, что и новая карточка: пока ответ ИИ не годен, прежний план остаётся как был.
 */
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/lib/db";
import type { Approval, ApprovalCheck } from "@/lib/db/schema";
import { defineAgent } from "@/lib/ai/define-agent";
import { textHasSpecialCategory } from "@/lib/ai/classes";
import { FORMAT_LABEL, labelYmd, type Fmt } from "@/lib/content/d/pure";
import { ymd } from "@/lib/time";
import { t as tl } from "@/i18n";
import { hash } from "../registry";
import { refuse, type PrepareOutcome, type RevisionHandler } from "./types";

type Idea = typeof schema.contentIdeas.$inferSelect;
const MAX_OPS = 5;

export const PlanReviseInput = z.object({ approvalId: z.string().uuid(), comment: z.string().max(2000) });
export type PlanReviseInput = z.infer<typeof PlanReviseInput>;
export const PlanReviseOutput = z.object({
  ops: z.array(z.object({
    idea: z.number().int().min(1).meta({ title: "Idea number", description: "From facts.ideas" }),
    action: z.enum(["replace", "drop"]).meta({ title: "Action", description: "See the field name; answer in the language of the owner comment" }),
    request: z.string().max(200).default("").meta({ title: "Wish for the new idea", description: "See the field name; answer in the language of the owner comment" }),
  })).max(MAX_OPS).default([]),
  changes: z.string().max(160).meta({ title: "What changed", description: "One short sentence in Russian" }),
  not_done: z.string().max(160).default("").meta({ title: "What could not be done" }),
});
export type PlanReviseOutput = z.infer<typeof PlanReviseOutput>;

export const PLAN_REVISE_RULES = [
  "You turn the owner's comment on a weekly content plan into actions on its ideas. The ideas are numbered in facts.ideas.",
  `Allowed actions: replace (another idea in the same slot; put the owner's wish in request) and drop (remove the idea from the plan). At most ${MAX_OPS} ideas per comment.`,
  "Moving an idea to another day, adding a new slot, changing a format or writing prices, offers and promises is NOT possible: say so in not_done.",
  "In `changes` write one short sentence in Russian: what you did. Rules of the owner (facts.owner_rules), if present, are mandatory.",
].join("\n");

const planIdeas = async (a: Approval): Promise<Idea[]> => {
  const ids = ((a.editedPayload ?? a.payload) as { ideaIds?: unknown }).ideaIds;
  const list = Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : [];
  if (!list.length) return [];
  const rows = await db().select().from(schema.contentIdeas).where(and(inArray(schema.contentIdeas.id, list), eq(schema.contentIdeas.status, "new")));
  return rows.sort((x, y) => (x.plannedAt?.getTime() ?? 0) - (y.plannedAt?.getTime() ?? 0) || x.id.localeCompare(y.id));
};
const hm = (d: Date | null) => (d ? new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Riga", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d) : "");
const lineOf = (i: Pick<Idea, "plannedAt" | "format" | "title">) => `${i.plannedAt ? labelYmd(ymd(i.plannedAt)) : tl("decisions.revise.planNoDate")} · ${FORMAT_LABEL[i.format as Fmt]} · ${i.title}`;
const textOf = (rows: Pick<Idea, "plannedAt" | "format" | "title">[]) => rows.map((r, i) => `${i + 1}. ${lineOf(r)}`).join("\n");

export const planReviseAgent = defineAgent<PlanReviseInput, PlanReviseOutput>({
  key: "card_plan_reviser", version: 1, title: "Content plan version 2 from a comment",
  purpose: "Turn the owner's comment on a weekly content plan into actions: replace or drop numbered ideas.",
  input: PlanReviseInput, output: PlanReviseOutput, model: "fast", feature: "revision", manualStep: false, approval: null,
  instructions: PLAN_REVISE_RULES,
  budgetHint: { maxOutputTokens: 700, timeoutMs: 40_000 },
  async context(_e, input) {
    const [a] = await db().select().from(schema.approvals).where(eq(schema.approvals.id, input.approvalId));
    const ideas = a ? await planIdeas(a) : [];
    if (!a || !ideas.length) throw new Error(tl("decisions.revise.kartochkuNelzyaPeredelat"));
    const { lessonsFor } = await import("@/lib/ai/loop");
    const rules = (await lessonsFor("content_plan_writer", a.business, "content.plan").catch(() => [])).map((r) => r.rule);
    return {
      business: a.business, classes: ["C1"], specialCategory: textHasSpecialCategory(input.comment),
      facts: {
        owner_comment: input.comment.slice(0, 600),
        ideas: ideas.map((i, n) => ({ idea: n + 1, day: i.plannedAt ? labelYmd(ymd(i.plannedAt)) : null, time: hm(i.plannedAt), format: FORMAT_LABEL[i.format as Fmt], title: i.title, hook: i.hook })),
        ...(rules.length ? { owner_rules: rules } : {}),
      },
    };
  },
  validate(out, ctx) {
    const n = (ctx.facts.ideas as unknown[]).length;
    const issues: string[] = [];
    const seen = new Set<number>();
    for (const o of out.ops) { if (o.idea > n) issues.push(`No idea number ${o.idea}`); if (seen.has(o.idea)) issues.push(`Idea ${o.idea} listed twice`); seen.add(o.idea); }
    if (!out.ops.length) issues.push("No actions");
    return issues;
  },
});

const sha = (v: string) => hash(v).slice(0, 12);

export const planHandler: RevisionHandler = {
  kinds: ["content.plan"],

  async refusal(a) {
    if (a.entityType !== "plan_run" || !a.entityId) return tl("decisions.revise.refuseNoText");
    const [run] = await db().select({ status: schema.planRuns.status }).from(schema.planRuns).where(eq(schema.planRuns.id, a.entityId));
    if (!run || run.status !== "done") return tl("decisions.revise.refusePlanDecided");
    if (!(await planIdeas(a)).length) return tl("decisions.revise.refusePlanEmpty");
    return null;
  },

  async prepare(a, comment): Promise<PrepareOutcome> {
    const ideas = await planIdeas(a);
    if (!ideas.length) return refuse(tl("decisions.revise.refusePlanEmpty"));
    if (textHasSpecialCategory(comment)) return refuse(tl("decisions.revise.refuseHealth"));
    const { runAgent } = await import("@/lib/ai/run-agent");
    const { SYSTEM } = await import("@/lib/mutate");
    const badAnswer = tl("decisions.revise.badAnswer");
    const r = await runAgent<PlanReviseInput, PlanReviseOutput>("card_plan_reviser", { type: "approval", id: a.id }, { approvalId: a.id, comment }, SYSTEM, {
      idempotencyKey: `revise:${a.id}:${sha(comment)}`, business: a.business, noManualStep: true,
    });
    if (r.mode !== "ai" && (r.reason === "ai_failed" || r.issues?.length)) return { ok: false, code: "bad_answer", message: badAnswer };
    if (r.mode !== "ai" || !r.output) return { ok: false, code: "ai_unavailable", message: tl("decisions.revise.aiUnavailable", { reason: r.reasonText ?? tl("decisions.revise.noAnswer") }) };
    const ops = r.output.ops;
    if (!ops.length || ops.some((o) => o.idea > ideas.length)) return { ok: false, code: "bad_answer", message: badAnswer };
    const drops = new Set(ops.filter((o) => o.action === "drop").map((o) => ideas[o.idea - 1].id));
    if (drops.size >= ideas.length) return refuse(tl("decisions.revise.refusePlanAllDropped"));

    // новые идеи пишет тот же агент, что и «Заменить идею»; пока все не получены, ничего не меняется
    const { ReplaceOutput } = await import("@/lib/content/d/agents");
    const replaced = new Map<string, z.infer<typeof ReplaceOutput>>();
    for (const o of ops.filter((x) => x.action === "replace")) {
      const idea = ideas[o.idea - 1];
      const rr = await runAgent("content_idea_writer", { type: "content_idea", id: idea.id }, { ideaId: idea.id, request: (o.request || comment).slice(0, 400) }, SYSTEM,
        { business: idea.business, noManualStep: true, idempotencyKey: `revise-plan:${a.id}:${sha(comment)}:${idea.id}` });
      const parsed = rr.mode === "ai" && rr.output ? ReplaceOutput.safeParse(rr.output) : null;
      if (!parsed?.success) return { ok: false, code: rr.mode === "ai" ? "bad_answer" : "ai_unavailable", message: rr.mode === "ai" ? badAnswer : tl("decisions.revise.aiUnavailable", { reason: rr.reasonText ?? tl("decisions.revise.noAnswer") }) };
      replaced.set(idea.id, parsed.data);
    }
    const after: Idea[] = ideas.filter((i) => !drops.has(i.id)).map((i) => {
      const n = replaced.get(i.id);
      return n ? { ...i, title: n.title, hook: n.hook, cta: n.cta } : i;
    });
    const placeholders = after.filter((i) => (i.details as { placeholder?: boolean }).placeholder && !replaced.has(i.id)).length;
    const single = a.business;
    const [run] = await db().select({ result: schema.planRuns.result }).from(schema.planRuns).where(eq(schema.planRuns.id, a.entityId!));
    const days = (run?.result as { days?: number } | null)?.days ?? 7;
    const title = tl("decisions.revise.planTitle", { count: after.length, biz: single ? ` · ${single === "polar" ? "Polar" : "HomeStory"}` : "" });
    const checks: ApprovalCheck[] = [
      { label: tl("decisions.revise.planCheckSlots"), ok: true }, { label: tl("decisions.revise.planCheckClaims"), ok: true },
      { label: placeholders ? tl("decisions.revise.planCheckPlaceholders", { count: placeholders }) : tl("decisions.revise.planCheckHooks"), ok: placeholders === 0 },
    ];
    const payload = { ...a.payload, ideaIds: after.map((i) => i.id) };
    const changes = [r.output.changes || tl("decisions.revise.planChanged"), r.output.not_done ? tl("decisions.revise.quoteNotDone", { what: r.output.not_done }) : ""].filter(Boolean).join(". ");
    return {
      ok: true, plan: {
        aiRunId: r.runId, changes, title, summary: tl("decisions.revise.planSummary", { count: after.length, days }), payload, checks,
        preview: { ...a.preview, lines: after.slice(0, 14).map(lineOf) },
        was: { title: a.title, text: textOf(ideas) }, now: { title, text: textOf(after) },
        async apply(tx) {
          const now = new Date();
          for (const i of ideas) {
            if (drops.has(i.id)) { await tx.update(schema.contentIdeas).set({ status: "dropped", used: true, updatedAt: now }).where(and(eq(schema.contentIdeas.id, i.id), eq(schema.contentIdeas.status, "new"))); continue; }
            const n = replaced.get(i.id);
            if (!n) continue;
            const history = ((i.details as { replaced?: unknown[] }).replaced ?? []).slice(-4);
            await tx.update(schema.contentIdeas).set({
              title: n.title.slice(0, 200), hook: n.hook, cta: n.cta, updatedAt: now,
              details: { ...i.details, why: n.why, placeholder: false, mode: "ai", replaced: [...history, { title: i.title, hook: i.hook, cta: i.cta, at: now.toISOString() }] },
            }).where(and(eq(schema.contentIdeas.id, i.id), eq(schema.contentIdeas.status, "new")));
          }
          return undefined;
        },
      },
    };
  },
};
