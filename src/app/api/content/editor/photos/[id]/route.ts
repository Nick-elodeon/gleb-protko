import { route, uuidParam } from "@/lib/http";
import { HttpError, requireSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { brandPhotoBytes, photoBusiness } from "@/lib/content/editor/photo-store";

/** A brand photo for the editor and its library. Session + `content.write` in the photo's own business; never public. */
export const GET = route(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const id = uuidParam((await ctx.params).id);
  const s = await requireSession("staff");
  const business = await photoBusiness(id);
  if (!business || !can(s, "content.write", { business })) throw new HttpError(404, "Фото не найдено");
  const buf = await brandPhotoBytes(id, business);
  if (!buf) throw new HttpError(404, "Фото не найдено");
  return new Response(new Uint8Array(buf), { headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff" } });
});
