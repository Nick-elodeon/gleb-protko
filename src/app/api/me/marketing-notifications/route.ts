import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { listPrefs, setPref } from "@/lib/marketing/notify/catalog";

/** M1-10: per-type switches of the marketing Telegram notifications. Critical types are always on (422 on an attempt to switch off). */
export const GET = route(async () => {
  const s = await requireSession("viewer");
  return json({ prefs: await listPrefs(s.userId) });
});

export const PUT = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const b = await parseBody(req, z.object({ type: z.string().min(1).max(60), enabled: z.boolean() }));
  await setPref(s.userId, b.type, b.enabled);
  return json({ prefs: await listPrefs(s.userId) });
});
