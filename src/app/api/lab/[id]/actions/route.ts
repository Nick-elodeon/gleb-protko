import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { withTx } from "@/lib/mutate";
import {
  cancelExperiment, createExperiment, excludeDay, mergeIdea, recordMeasurement, rejectIdea, restoreDay, runLabAgent, saveLearning, syncAuto,
  writeDecisionDraft, writeReportDraft, LAB_AGENT_KEYS, DecisionBody, resolveItemId, getItem, assertWrite,
} from "@/lib/lab";
import { open, type Ctx } from "../../_lib";

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Укажите день");
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("measure"), day: Day, value: z.number().finite(), n: z.number().int().min(0).nullish(), note: z.string().max(300).optional() }),
  z.object({ action: z.literal("exclude"), day: Day, reason: z.string().max(300) }),
  z.object({ action: z.literal("restore"), day: Day }),
  z.object({ action: z.literal("sync") }),
  z.object({ action: z.literal("report"), tested: z.string().max(1500).optional(), got: z.string().max(1500).optional(), caveats: z.array(z.string().max(300)).max(5).optional() }),
  z.object({ action: z.literal("decision"), body: DecisionBody }),
  z.object({ action: z.literal("learning"), statement: z.string().max(300) }),
  z.object({ action: z.literal("merge"), into: z.string() }),
  z.object({ action: z.literal("reject"), reason: z.string().max(500) }),
  z.object({ action: z.literal("cancel"), reason: z.string().max(500) }),
  z.object({ action: z.literal("hypothesis"), title: z.string().trim().min(1).max(200), if: z.string().max(600).default(""), then: z.string().max(600).default(""), because: z.string().max(600).default(""), metric_key: z.string().max(80).nullish() }),
  z.object({ action: z.literal("agent"), agent: z.enum(LAB_AGENT_KEYS as [string, ...string[]]), manual: z.boolean().optional() }),
]);

/** POST /api/lab/:id/actions — everything a person does on a card except moving it (see ./move). */
export const POST = route(async (req: Request, ctx: Ctx) => {
  const { s, id, item, actor } = await open(ctx, true);
  const b = await parseBody(req, Body);
  switch (b.action) {
    case "measure": return json({ measurement: await withTx((tx) => recordMeasurement(tx, { itemId: id, day: b.day, value: b.value, n: b.n ?? null, note: b.note }, actor)) });
    case "exclude": return json({ days: await withTx((tx) => excludeDay(tx, id, b.day, b.reason, actor)) });
    case "restore": return json({ days: await withTx((tx) => restoreDay(tx, id, b.day, actor)) });
    case "sync": return json(await syncAuto(id, new Date(), actor));
    case "report": return json({ report: await withTx((tx) => writeReportDraft(tx, id, { body: { tested: b.tested, got: b.got, caveats: b.caveats } }, actor)) });
    case "decision": return json(await withTx((tx) => writeDecisionDraft(tx, id, { body: b.body }, actor)));
    case "learning": return json({ item: await withTx((tx) => saveLearning(tx, id, b.statement, actor)) });
    case "merge": {
      const into = await resolveItemId(b.into);
      assertWrite(s, await getItem(into)); // the target's text is changed too: no merging into a card of another business
      return json({ item: await withTx((tx) => mergeIdea(tx, id, into, actor)) });
    }
    case "reject": return json({ item: await withTx((tx) => rejectIdea(tx, id, b.reason, actor)) });
    case "cancel": return json({ item: await withTx((tx) => cancelExperiment(tx, id, b.reason, actor)) });
    case "hypothesis": {
      const row = await withTx((tx) => createExperiment(tx, { title: b.title, parentId: item.kind === "idea" ? id : null, business: item.business, ownerId: item.ownerId, data: { if: b.if, then: b.then, because: b.because, metric_key: b.metric_key ?? null } }, actor));
      return json({ item: row });
    }
    case "agent": return json(await runLabAgent(b.agent as (typeof LAB_AGENT_KEYS)[number], id, actor, { forceManual: b.manual }));
  }
});

