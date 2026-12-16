import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { HttpError } from "@/lib/auth";
import { canEditRules, estimatesSession, saveBracketsLine } from "@/lib/estimates/service";
import { applyFormula, impactOf, listFormulas, listGolden, listRequests, rollbackFormula, setRequestStatus } from "@/lib/estimates/formulas/service";
import { t } from "@/i18n";

export const dynamic = "force-dynamic";

/** «Правила расчёта»: every calculation formula with its history, the «Ждёт доработки» queue and the golden set. Estimate readers. */
export const GET = route(async () => {
  const s = await estimatesSession(false);
  const [slots, requests, golden] = await Promise.all([listFormulas(), listRequests(), listGolden()]);
  return json({ slots, requests, golden, canEdit: canEditRules(s) });
});

const Key = z.string().min(1).max(60);
const Op = z.discriminatedUnion("op", [
  /** Check a formula and show its impact (last 20 + golden estimates); nothing is saved. */
  z.object({ op: z.literal("preview"), key: Key, text: z.string().max(1000), estimateId: z.string().uuid().optional() }),
  /** A new version for all new estimates (owner / estimator). */
  z.object({ op: z.literal("apply"), key: Key, text: z.string().max(1000), note: z.string().max(600).default("") }),
  /** «Вернуть эту версию». */
  z.object({ op: z.literal("rollback"), key: Key, version: z.number().int().min(1).max(100_000), note: z.string().max(600).default("") }),
  /** «Ждёт доработки»: новая / в работе / сделано. */
  z.object({ op: z.literal("request"), id: z.string().uuid(), status: z.enum(["new", "in_progress", "done"]) }),
  /** «Кронштейны отдельной строкой: да / нет» for new estimates. */
  z.object({ op: z.literal("brackets"), on: z.boolean() }),
]);

/** Writes: owner and estimators only (others 403); existing estimates are never changed here — only new ones follow. */
export const POST = route(async (req: Request) => {
  const s = await estimatesSession(true);
  if (!canEditRules(s)) throw new HttpError(403, t("estimates.api.deny"));
  const b = await parseBody(req, Op);
  const actor = { id: s.userId, name: s.name };
  if (b.op === "preview") return json(await impactOf(b.key, b.text, { estimateId: b.estimateId ?? null }));
  if (b.op === "apply") return json({ applied: await applyFormula({ key: b.key, text: b.text, note: b.note, source: "editor" }, actor), slots: await listFormulas() });
  if (b.op === "brackets") return json(await saveBracketsLine(b.on, s.name));
  if (b.op === "rollback") return json({ applied: await rollbackFormula(b.key, b.version, b.note, actor), slots: await listFormulas() });
  return json({ request: await setRequestStatus(b.id, b.status), requests: await listRequests() });
});
