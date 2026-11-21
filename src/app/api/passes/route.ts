import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { listPasses, sellPass, PassError } from "@/lib/crm/passes";
import { assertBiz, assertContactBiz, assertPassId } from "@/lib/auth/biz-guard";

export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  if (s.role === "staff") throw new HttpError(403, "Абонементы вам недоступны.");
  const cid = new URL(req.url).searchParams.get("contactId") ?? undefined;
  if (cid && !/^[0-9a-f-]{36}$/i.test(cid)) throw new HttpError(400, "Неверный идентификатор клиента");
  return json({ passes: await listPasses({ contactId: cid }) });
});

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Body = z.object({
  id: z.string().uuid().optional(),
  contactId: z.string().uuid(),
  typeKey: z.string().max(60).optional(),
  title: z.string().max(120).optional(),
  sessions: z.number().int().min(1).max(500).nullable().optional(),
  validUntil: date.nullable().optional(),
  priceCents: z.number().int().min(0).max(100_000_000).optional(),
  paidCents: z.number().int().min(0).max(100_000_000).optional(),
  method: z.enum(["cash", "card", "transfer", "other"]).optional(),
});

export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  let raw: unknown;
  try { raw = await req.json(); } catch { throw new HttpError(400, "Пустой или повреждённый запрос"); }
  const b = Body.parse(raw);
  assertBiz(s, "polar");
  await assertContactBiz(s, b.contactId);
  if (b.id) await assertPassId(s, b.id);
  try {
    const r = await sellPass({ ...b, actor: { id: s.userId, name: s.name } });
    return json({ pass: r.pass, duplicate: r.duplicate });
  } catch (e) {
    if (e instanceof PassError) throw new HttpError(e.status, e.message);
    throw e;
  }
});
