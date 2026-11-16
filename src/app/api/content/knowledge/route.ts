import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { dSession, bizParam } from "../_d";
import { listKnowledge, createKnowledge, updateKnowledge, deleteKnowledge, importKnowledgeUrl, designLessonsOf } from "@/lib/content/d/knowledge";

/** GET /api/content/knowledge?business=&kind=&status= ; `?view=lessons` the design lessons (read-only). */
export const GET = route(async (req: Request) => {
  const s = await dSession("content.knowledge");
  const q = new URL(req.url).searchParams;
  const business = bizParam(s, q.get("business"));
  if (q.get("view") === "lessons") return json({ lessons: await designLessonsOf(s, business) });
  return json({ items: await listKnowledge(s, { business, kind: q.get("kind") ?? undefined, status: q.get("status") ?? undefined }) });
});

const Biz = z.enum(["polar", "homestory"]);
const Kind = z.enum(["document", "rule", "lesson"]);
const Status = z.enum(["active", "draft", "archived"]);
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), business: Biz, kind: Kind, title: z.string().max(200), content: z.string().max(20000), status: Status.optional() }),
  z.object({ action: z.literal("update"), id: z.string().uuid(), title: z.string().max(200).optional(), content: z.string().max(20000).optional(), status: Status.optional(), kind: Kind.optional() }),
  z.object({ action: z.literal("delete"), id: z.string().uuid() }),
  z.object({ action: z.literal("importUrl"), business: Biz, url: z.string().url().max(500) }),
]);

export const POST = route(async (req: Request) => {
  const s = await dSession("content.knowledge", true);
  const b = await parseBody(req, Body);
  switch (b.action) {
    case "create": { const { action: _a, ...rest } = b; return json({ item: await createKnowledge(s, rest) }); }
    case "update": { const { action: _a, id, ...patch } = b; return json({ item: await updateKnowledge(s, id, patch) }); }
    case "delete": await deleteKnowledge(s, b.id); return json({ ok: true });
    case "importUrl": return json({ item: await importKnowledgeUrl(s, b.business, b.url) });
  }
});
