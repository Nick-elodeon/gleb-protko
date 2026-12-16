import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { enqueue, Q } from "@/lib/queue";
import { t } from "@/i18n";
import { ActiveRunError, cancelRun, createRun, isDay, isStale, latestRun, lastDoneRun, runView, touchRun } from "@/lib/import/bitrix/export";
import { BitrixError, BitrixRest } from "@/lib/import/bitrix/rest";
import { readWebhook } from "@/lib/import/bitrix/webhook";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), mode: z.enum(["full", "delta"]), since: z.string().max(10).optional(), withFiles: z.boolean().optional() }),
  z.object({ action: z.literal("resume"), runId: z.string().uuid() }),
  z.object({ action: z.literal("cancel"), runId: z.string().uuid() }),
  z.object({ action: z.literal("peek"), since: z.string().max(10) }),
]);

/** GET: the latest run (counts per kind, errors, progress) and the date the next «changes» export would start from. Owner only. */
export const GET = route(async () => {
  await requireSession("owner");
  const [run, done] = await Promise.all([latestRun(), lastDoneRun()]);
  const sinceDefault = (done?.startedAt ?? done?.createdAt)?.toISOString().slice(0, 10) ?? null;
  return json({ run: run ? runView(run) : null, sinceDefault });
});

/** POST: start a full or «changes since a date» export, continue a stopped one, cancel, or count what is new in Bitrix. Owner only. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("owner");
  const b = await parseBody(req, Body);
  if (b.action === "start") {
    if (b.mode === "delta" && !isDay(b.since)) throw new HttpError(400, t("migration.err.sinceDate"));
    if (!(await readWebhook().catch(() => null))) throw new HttpError(409, t("migration.err.notConnected"));
    try {
      const run = await createRun({ mode: b.mode, since: b.since, withFiles: b.withFiles, userId: s.userId });
      await enqueue(Q.bitrixExport, { runId: run.id }, { singletonKey: `bitrix-export:${run.id}` });
      return json({ ok: true, run: runView(run) }, 202);
    } catch (e) {
      if (e instanceof ActiveRunError) throw new HttpError(409, t("migration.err.alreadyRunning"));
      throw e;
    }
  }
  if (b.action === "resume") {
    const [run] = await db().select().from(schema.bitrixExportRuns).where(eq(schema.bitrixExportRuns.id, b.runId));
    if (!run || !isStale(run)) throw new HttpError(409, t("migration.err.notStale"));
    await touchRun(run.id);
    await enqueue(Q.bitrixExport, { runId: run.id }, { singletonKey: `bitrix-export:${run.id}:${Date.now()}` });
    return json({ ok: true, run: runView({ ...run, heartbeatAt: new Date() }) }, 202);
  }
  if (b.action === "cancel") {
    const run = await cancelRun(b.runId);
    if (!run) throw new HttpError(404, t("migration.err.noRun"));
    return json({ ok: true, run: runView(run) });
  }
  // peek: how many contacts and deals appeared in Bitrix since a date (two reads, `total` only)
  if (!isDay(b.since)) throw new HttpError(400, t("migration.err.sinceDate"));
  const hook = await readWebhook().catch(() => null);
  if (!hook) throw new HttpError(409, t("migration.err.notConnected"));
  const rest = new BitrixRest({ base: hook.base });
  try {
    const [c, d] = [
      await rest.call("crm.contact.list", { filter: { ">=DATE_CREATE": `${b.since}T00:00:00` }, select: ["ID"], order: { ID: "ASC" } }),
      await rest.call("crm.deal.list", { filter: { ">=DATE_CREATE": `${b.since}T00:00:00` }, select: ["ID"], order: { ID: "ASC" } }),
    ];
    return json({ contacts: c.total ?? 0, deals: d.total ?? 0 });
  } catch (e) {
    if (e instanceof BitrixError) throw new HttpError(502, t("migration.err.hookFailed"));
    throw e;
  }
});
