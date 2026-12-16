import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { CHECKLIST_IDS, setChecklist } from "@/lib/import/bitrix/migration";

const Body = z.object({ id: z.enum(CHECKLIST_IDS), done: z.boolean() });

/** PUT: tick or untick one item of the WhatsApp-day checklist (who and when are stored). Owner only. */
export const PUT = route(async (req: Request) => {
  const s = await requireSession("owner");
  const b = await parseBody(req, Body);
  await setChecklist(b.id, b.done, { userId: s.userId, name: s.name || null });
  return json({ ok: true });
});
