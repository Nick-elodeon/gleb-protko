import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { db, schema } from "@/lib/db";

const Fields = z.object({
  title: z.string().min(1).max(200), ifThen: z.string().max(1000).default(""), metric: z.string().max(200).default(""),
  target: z.string().max(200).default(""), budget: z.string().max(100).default(""), owner: z.string().max(100).default(""),
  status: z.enum(["idea", "hypothesis", "testing", "result", "decided"]).default("idea"),
  startsOn: z.string().nullish(), endsOn: z.string().nullish(), result: z.string().max(2000).default(""), decision: z.string().max(40).default(""),
});

export const POST = route(async (req: Request) => {
  await requireSession("editor");
  const b = Fields.parse(await req.json());
  const [h] = await db().insert(schema.hypotheses).values({ ...b, startsOn: b.startsOn || null, endsOn: b.endsOn || null }).returning();
  return json(h);
});

export const PATCH = route(async (req: Request) => {
  await requireSession("editor");
  const body = await req.json();
  const { id, ...rest } = z.object({ id: z.string().uuid() }).passthrough().parse(body);
  const patch = Fields.partial().parse(rest);
  await db().update(schema.hypotheses).set({ ...patch, startsOn: patch.startsOn || undefined, endsOn: patch.endsOn || undefined, updatedAt: new Date() }).where(eq(schema.hypotheses.id, id));
  return json({ ok: true });
});

export const DELETE = route(async (req: Request) => {
  await requireSession("editor");
  const id = new URL(req.url).searchParams.get("id");
  if (id) await db().delete(schema.hypotheses).where(eq(schema.hypotheses.id, id));
  return json({ ok: true });
});
