import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { can } from "@/lib/auth/can";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { createConsentLink, whoDidNotConsent } from "@/lib/pool/consent";

async function load(id: string, s: Awaited<ReturnType<typeof requireSession>>) {
  const [c] = await db().select().from(schema.materialCollections).where(eq(schema.materialCollections.id, id));
  if (!c || (c.business && !s.businesses.includes(c.business))) throw new HttpError(404, "Съёмка не найдена");
  if (!can(s, "pool.consent")) throw new HttpError(403, "Согласия ведут владелец и менеджер");
  return c;
}

/** The list «кто не дал согласия» of a shoot (personal consents for ads). */
export const GET = route(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const s = await requireSession("viewer");
  const { id } = await ctx.params;
  await load(id, s);
  const invited = await whoDidNotConsent(id);
  return json({ invited, notConsented: invited.filter((i) => i.status !== "granted") });
});

/** A personal consent link for one person of the shoot (shown once). */
export const POST = route(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const s = await requireSession("viewer");
  const { id } = await ctx.params;
  await load(id, s);
  const b = z.object({ contactId: z.string().uuid(), lang: z.enum(["ru", "lv", "en"]).default("ru") }).parse(await req.json());
  return json({ link: await createConsentLink(id, b.contactId, { kind: "user", id: s.userId }, b.lang) });
});
