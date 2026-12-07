import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession, HttpError } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, parseBody } from "@/lib/http";
import { assertVideoEnabled } from "@/lib/video-editor/service";
import { db, schema } from "@/lib/db";
import { decideMontageLink, readMontageBoard } from "@/lib/video-editor/montage-run";

// SA MG5 «Монтажи» on the idea board: the Reels the service found for each exported montage (one tap: «Да, это он» / «Нет»), the linked ones
// with their numbers and the business's montage leaders. Only our own database changes; nothing is published or fetched from Meta here.
const bizOf = (raw: string | null, allowed: string[]) => { const b = raw === "polar" || raw === "homestory" ? raw : allowed[0]; if (!b || !allowed.includes(b)) throw new HttpError(403, "Нет доступа к этому бизнесу."); return b as "polar" | "homestory"; };

export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const business = bizOf(new URL(req.url).searchParams.get("business"), s.businesses);
  return json({ board: await readMontageBoard(business) });
});

const Body = z.object({ planId: z.string().uuid(), remoteId: z.string().regex(/^\d{5,40}$/u), decision: z.enum(["yes", "no"]) }).strict();
export const POST = route(async (req: Request) => {
  const s = await requireSession("staff");
  await assertVideoEnabled();
  const b = await parseBody(req, Body);
  const [row] = await db().select({ business: schema.montageRuns.business }).from(schema.montageRuns).where(eq(schema.montageRuns.planId, b.planId)).limit(1);
  if (!row || !s.businesses.includes(row.business)) throw new HttpError(404, "Монтаж не найден.");
  assertCan(s, "content.write", { business: row.business }, "Недостаточно прав.");
  return json({ result: await decideMontageLink({ ...b, business: row.business }) });
});
