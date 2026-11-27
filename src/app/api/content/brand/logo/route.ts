import { route, json } from "@/lib/http";
import { HttpError } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { newKey, putObject } from "@/lib/storage";
import { guard, BusinessId } from "@/lib/content/carousel/guard";
import { t } from "@/i18n";
import { checkSvgLogo, isSvgBuffer, SVG_MIME } from "@/lib/svg-logo";

const MAX = 5 * 1024 * 1024;
const TYPES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", [SVG_MIME]: "svg" };

/**
 * Логотип бренда: PNG, JPG, WebP до 5 МБ или SVG до 1 МБ. Файл остаётся как есть (прозрачность сохраняется) и сразу доступен
 * в выборе логотипа. SVG проверяется (src/lib/svg-logo.ts): скрипты, внешние ссылки и текст шрифтом — отказ с понятной причиной.
 */
export const POST = route(async (req: Request) => {
  const form = await req.formData();
  const business = BusinessId.parse(form.get("business"));
  const { s } = await guard(business, "content.knowledge");
  const f = form.get("file");
  if (!(f instanceof File) || f.size === 0) throw new HttpError(400, t("content.logo.vyberiteFaylSLogotipom"));
  if (f.size > MAX) throw new HttpError(422, t("content.logo.faylBolsheMbSozhmite"));
  const buf = Buffer.from(await f.arrayBuffer());
  // browsers send SVG as image/svg+xml, some as an empty type: the content decides
  const mime = isSvgBuffer(buf) ? SVG_MIME : f.type;
  const ext = TYPES[mime];
  if (!ext) throw new HttpError(422, t("content.logo.logotipDolzhenBytKartinkoy"));
  let size: { width?: number; height?: number } = {};
  if (mime === SVG_MIME) {
    const c = checkSvgLogo(buf);
    if (!c.ok) throw new HttpError(422, c.reason);
    size = { width: Math.round(c.width), height: Math.round(c.height) };
  }
  const key = newKey("img", ext); // img/… — публичный ключ: /api/files отдаёт только img|vid|aud|out
  await putObject(key, buf, mime);
  const [row] = await db().insert(schema.assets).values({
    kind: "image", storageKey: key, mime, bytes: f.size, ...size, source: "web", originalName: f.name.slice(0, 200), dataClass: "C1", visibility: "public", createdBy: s.userId,
  }).returning({ id: schema.assets.id, key: schema.assets.storageKey });
  return json({ ok: true, logo: row });
});
