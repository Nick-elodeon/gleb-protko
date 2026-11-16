import { route, json } from "@/lib/http";
import { HttpError } from "@/lib/auth";
import { editorGuard, Biz } from "@/lib/content/editor/guard";
import { listBrandFonts, uploadBrandFont, deleteBrandFont, bundledList } from "@/lib/content/editor/font-store";
import { MAX_FONT_BYTES } from "@/lib/content/editor/font-file";

/** GET ?business= — free fonts + this brand's own fonts. */
export const GET = route(async (req: Request) => {
  const business = Biz.parse(new URL(req.url).searchParams.get("business"));
  await editorGuard(business);
  return json({ bundled: bundledList(), brand: await listBrandFonts(business), maxBytes: MAX_FONT_BYTES });
});

/** POST multipart: business, file (TTF / OTF / WOFF), license=1. */
export const POST = route(async (req: Request) => {
  const form = await req.formData();
  const business = Biz.parse(form.get("business"));
  const { actor } = await editorGuard(business);
  const f = form.get("file");
  if (!(f instanceof File) || f.size === 0) throw new HttpError(400, "Выберите файл шрифта.");
  if (f.size > MAX_FONT_BYTES) throw new HttpError(413, "Файл слишком большой для шрифта (больше 5 МБ).");
  const r = await uploadBrandFont({ business, fileName: f.name, data: Buffer.from(await f.arrayBuffer()), licenseConfirmed: form.get("license") === "1", actor });
  return json({ ok: true, font: r, warnings: r.warnings });
});

export const DELETE = route(async (req: Request) => {
  const q = new URL(req.url).searchParams;
  const business = Biz.parse(q.get("business"));
  const { actor } = await editorGuard(business);
  await deleteBrandFont(String(q.get("id")), business, actor);
  return json({ ok: true });
});
