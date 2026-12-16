import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { mergeContacts } from "@/lib/crm/merge";

const Choice = z.enum(["keep", "other"]);
const Body = z.object({
  /** Карточка, которую склеиваем с этой (она исчезнет, её данные переедут). */
  otherId: z.string().uuid(),
  choices: z.object({ name: Choice, phone: Choice, email: Choice, address: Choice, language: Choice, owner: Choice }).partial().default({}),
});
type Ctx = { params: Promise<{ id: string }> };

/** «Склеить»: эта карточка остаётся, `otherId` переезжает в неё. Права и предприятия обеих карточек проверяет `mergeContacts` (assertCanMerge). */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const id = uuidParam((await params).id, "Клиент");
  const b = await parseBody(req, Body);
  const r = await mergeContacts(s, id, b.otherId, b.choices);
  return json({ ok: true, mergeId: r.mergeId, counts: r.counts, undoUntil: r.undoUntil });
});
