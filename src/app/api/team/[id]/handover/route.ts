import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { NotFound } from "@/lib/crm/errors";
import { deliverMany } from "@/lib/notify";
import { handOver, handoverCandidates, workOf, workLine } from "@/lib/team/handover";
import { t } from "@/i18n";

type Ctx = { params: Promise<{ id: string }> };

/** Что висит на человеке и кому можно передать. */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  assertCan(s, "user.manage", {}, t("team.api.onlyOwnerHandover"));
  const id = uuidParam((await params).id, t("team.api.employee"));
  const [u] = await db().select({ id: schema.users.id, name: schema.users.name, email: schema.users.email, active: schema.users.active }).from(schema.users).where(eq(schema.users.id, id));
  if (!u) throw new NotFound(t("team.err.notFound"));
  const work = await workOf(id);
  return json({ person: { id: u.id, name: u.name || u.email, active: u.active }, work, line: workLine(work), candidates: await handoverCandidates(id) });
});

/** Передать открытые дела выбранному человеку. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  assertCan(s, "user.manage", {}, t("team.api.onlyOwnerHandover"));
  const id = uuidParam((await params).id, t("team.api.employee"));
  const { to } = await parseBody(req, z.object({ to: z.string().uuid() }));
  const r = await handOver(id, to, s.userId);
  void deliverMany(r.notificationIds);
  return json({ moved: r.moved, left: r.left, line: workLine(r.moved) });
});
