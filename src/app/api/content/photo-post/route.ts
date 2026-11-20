import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { route, json, uuidParam } from "@/lib/http";
import { BusinessId } from "@/lib/content/carousel/guard";
import { createPostFromPhotos, photoPostStatus, switchPhotoProposal } from "@/lib/content/photo-post";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";

const Body = z.object({
  business: BusinessId, assetIds: z.array(z.string().uuid()).min(1).max(40), note: z.string().max(1000).optional(), language: z.enum(["lv", "ru", "en"]).optional(),
});

/** «Пост из фото»: uploaded photos (already in the pool) → carousel draft → one `post.publish` card. */
export const POST = route(async (req: Request) => {
  const b = Body.parse(await req.json());
  const s = await requireSession("staff");
  if (!can(s, "content.write", { business: b.business })) throw new HttpError(403, "Недостаточно прав для этого бизнеса");
  const r = await createPostFromPhotos({ ...b, userId: s.userId, actor: { kind: "user", id: s.userId }, session: s });
  return json(r);
});

/** Progress of one photo post (the studio polls it): building → asked (card in «Решения») / draft / needs_fix / failed. */
export const GET = route(async (req: Request) => {
  const id = uuidParam(new URL(req.url).searchParams.get("id"));
  const s = await requireSession("staff");
  const [p] = await db().select({ b: schema.posts.business }).from(schema.posts).where(eq(schema.posts.id, id));
  if (!p) return json({ error: "Пост не найден" }, 404);
  if (!can(s, "content.write", { business: p.b })) throw new HttpError(403, "Недостаточно прав для этого бизнеса");
  return json(await photoPostStatus(id));
});

/** «Другой формат» из студии: убрать карточку карусели этой серии фото (пост из другого формата уже создан). */
export const PUT = route(async (req: Request) => {
  const { proposalId } = z.object({ proposalId: z.string().uuid() }).parse(await req.json());
  const s = await requireSession("staff");
  return json(await switchPhotoProposal(proposalId, s));
});
