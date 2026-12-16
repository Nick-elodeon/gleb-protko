import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { t } from "@/i18n";
import { getPlan, planError, savePlan } from "@/lib/import/bitrix/migration";

const Day = z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/);
const Body = z.object({ startDay: Day, whatsappDay: Day, finalDay: Day, offDay: Day });

/** PUT: dates of the move plan (start, WhatsApp day, final export, Bitrix off); an empty string means «not set». Owner only. */
export const PUT = route(async (req: Request) => {
  await requireSession("owner");
  const plan = await parseBody(req, Body);
  const bad = planError(plan);
  if (bad) throw new HttpError(400, t(bad));
  await savePlan(plan);
  return json({ ok: true, plan: await getPlan() });
});
