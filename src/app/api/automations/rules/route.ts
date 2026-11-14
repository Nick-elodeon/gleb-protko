import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { getSetting, setSetting } from "@/lib/settings";

const Rule = z.object({ enabled: z.boolean(), offsetMin: z.number().int().min(-60 * 24 * 60).max(60 * 24 * 60), text: z.string().trim().min(1, "Текст правила не может быть пустым").max(1000) });
const Body = z.object({ rules: z.object({ new_lead: Rule, measure_reminder: Rule, quote_followup: Rule, no_show: Rule, debt: Rule }).partial() });

export const GET = route(async () => {
  await requireSession("viewer");
  return json({ rules: await getSetting("rules") });
});

/** Settings of the five auto-task rules (enabled, offset in minutes, text). Owner only. */
export const PUT = route(async (req: Request) => {
  await requireSession("owner");
  const { rules } = await parseBody(req, Body);
  const cur = await getSetting("rules");
  await setSetting("rules", { ...cur, ...rules });
  return json({ rules: await getSetting("rules") });
});
