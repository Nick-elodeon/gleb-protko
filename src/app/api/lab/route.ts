import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { userActor, withTx } from "@/lib/mutate";
import { labSession } from "./_lib";
import { assertWrite, createIdea, hasUnmigrated, loadBoard, loadLearnings, migrateHypotheses, similarTo, stripIdeaPrefix } from "@/lib/lab";

/** GET /api/lab?business=&view=learnings&q= — the board «Цикл» or the knowledge list «Знания». */
export const GET = route(async (req: Request) => {
  const s = await labSession();
  const q = new URL(req.url).searchParams;
  if (await hasUnmigrated()) await migrateHypotheses();
  if (q.get("view") === "learnings") return json({ items: await loadLearnings(s, q.get("q") ?? "") });
  return json(await loadBoard(s, { business: q.get("business") ?? undefined }));
});

const Body = z.object({
  title: z.string().trim().min(1, "Напишите идею одной строкой").max(300), body: z.string().max(4000).optional(),
  business: z.enum(["polar", "homestory"]).nullable().optional(), source: z.enum(["human", "bot", "feedback", "conversation", "data"]).optional(),
});

/** POST /api/lab — an idea in one line (the field on the board, the mic, the bot «Идея: …»). Returns what looks similar. */
export const POST = route(async (req: Request) => {
  const s = await labSession(true);
  const b = await parseBody(req, Body);
  const title = stripIdeaPrefix(b.title);
  const business = b.business === undefined ? (s.businesses.length === 1 ? s.businesses[0] : null) : b.business;
  assertWrite(s, { business, ownerId: null, createdBy: s.userId });
  const idea = await withTx((tx) => createIdea(tx, { title, body: b.body, business, sourceKind: b.source }, userActor(s.userId)));
  return json({ item: idea, similar: await similarTo(s, `${idea.title} ${b.body ?? ""}`, { excludeId: idea.id }) });
});
