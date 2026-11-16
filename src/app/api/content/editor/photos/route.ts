import { z } from "zod";
import { route, json } from "@/lib/http";
import { HttpError } from "@/lib/auth";
import { editorGuard, Biz } from "@/lib/content/editor/guard";
import { listBrandPhotos, uploadBrandPhoto, setPhotoAiAllowed, setPhotoPeople, deleteBrandPhoto, MAX_PHOTO_BYTES } from "@/lib/content/editor/photo-store";

export const GET = route(async (req: Request) => {
  const business = Biz.parse(new URL(req.url).searchParams.get("business"));
  await editorGuard(business);
  return json({ photos: (await listBrandPhotos(business)).map((p) => ({ ...p, url: `/api/content/editor/photos/${p.id}` })), maxBytes: MAX_PHOTO_BYTES });
});

export const POST = route(async (req: Request) => {
  const form = await req.formData();
  const business = Biz.parse(form.get("business"));
  const { actor } = await editorGuard(business);
  const files = form.getAll("file").filter((f): f is File => f instanceof File && f.size > 0);
  if (!files.length) throw new HttpError(400, "Выберите фото.");
  if (files.length > 10) throw new HttpError(400, "За один раз можно загрузить до 10 фото.");
  const out = [], errors: { name: string; error: string }[] = [];
  for (const f of files) {
    if (f.size > MAX_PHOTO_BYTES) { errors.push({ name: f.name, error: "Фото больше 15 МБ." }); continue; }
    try { out.push(await uploadBrandPhoto({ business, fileName: f.name, data: Buffer.from(await f.arrayBuffer()), hasPeople: form.get("people") === "1", actor })); }
    catch (e) { errors.push({ name: f.name, error: e instanceof Error ? e.message : "Не удалось загрузить." }); }
  }
  return json({ ok: out.length > 0, photos: out, errors }, out.length ? 200 : 422);
});

const Patch = z.discriminatedUnion("action", [
  z.object({ action: z.literal("ai"), id: z.string().uuid(), business: Biz, allowed: z.boolean(), confirm: z.boolean().optional(), peopleConsent: z.boolean().optional() }),
  z.object({ action: z.literal("people"), id: z.string().uuid(), business: Biz, hasPeople: z.boolean() }),
]);

export const PATCH = route(async (req: Request) => {
  const a = Patch.parse(await req.json());
  // «Можно показывать ИИ» is the owner's call (it opens the photo to the model).
  const { actor } = await editorGuard(a.business, a.action === "ai" ? "content.publish" : "content.write");
  const p = a.action === "ai" ? await setPhotoAiAllowed({ id: a.id, business: a.business, allowed: a.allowed, confirm: a.confirm, peopleConsent: a.peopleConsent, actor }) : await setPhotoPeople({ id: a.id, business: a.business, hasPeople: a.hasPeople, actor });
  return json({ ok: true, photo: p });
});

export const DELETE = route(async (req: Request) => {
  const q = new URL(req.url).searchParams;
  const business = Biz.parse(q.get("business"));
  const { actor } = await editorGuard(business);
  await deleteBrandPhoto(String(q.get("id")), business, actor);
  return json({ ok: true });
});
