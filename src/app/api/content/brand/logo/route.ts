import { route, json } from "@/lib/http";
import { HttpError } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { newKey, putObject } from "@/lib/storage";
import { guard, BusinessId } from "@/lib/content/carousel/guard";
import { t } from "@/i18n";

const MAX = 5 * 1024 * 1024;
const TYPES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

/** Логотип бренда: PNG, JPG или WebP до 5 МБ. Файл остаётся как есть (прозрачность PNG сохраняется) и сразу доступен в выборе логотипа. */
export const POST = route(async (req: Request) => {
  const form = await req.formData();
  const business = BusinessId.parse(form.get("business"));
  const { s } = await guard(business, "content.knowledge");
  const f = form.get("file");
  if (!(f instanceof File) || f.size === 0) throw new HttpError(400, t("content.logo.vyberiteFaylSLogotipom"));
  const ext = TYPES[f.type];
  if (!ext) throw new HttpError(422, t("content.logo.logotipDolzhenBytKartinkoy"));
  if (f.size > MAX) throw new HttpError(422, t("content.logo.faylBolsheMbSozhmite"));
  const key = newKey("img", ext); // img/… — публичный ключ: /api/files отдаёт только img|vid|aud|out
  await putObject(key, Buffer.from(await f.arrayBuffer()), f.type);
  const [row] = await db().insert(schema.assets).values({
    kind: "image", storageKey: key, mime: f.type, bytes: f.size, source: "web", originalName: f.name.slice(0, 200), dataClass: "C1", visibility: "public", createdBy: s.userId,
  }).returning({ id: schema.assets.id, key: schema.assets.storageKey });
  return json({ ok: true, logo: row });
});
