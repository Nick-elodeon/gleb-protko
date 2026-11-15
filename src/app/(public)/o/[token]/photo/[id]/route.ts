import { resolveLink, goneResponse, maskPath } from "@/lib/links";
import { loadClientPhoto } from "@/lib/orders-public/photos";
import { getObject } from "@/lib/storage";
import { isAttachmentKey } from "@/lib/files/keys";

export const dynamic = "force-dynamic";

/**
 * Фото заказа для клиента: ссылка проверяется ещё раз (кроме middleware), файл должен принадлежать этому заказу и иметь
 * отметку «показать клиенту». Любая неудача с токеном — тот же 410; чужой/неотмеченный файл — 404 без подробностей.
 * `?thumb=1` — превью 320 px. Прямых ссылок на хранилище нет: байты идут через сервер.
 */
export async function GET(req: Request, { params }: { params: Promise<{ token: string; id: string }> }) {
  const { token, id } = await params;
  const r = await resolveLink(token, { purpose: "order" });
  if (!r.ok) return goneResponse();
  const notFound = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });
  try {
    const f = await loadClientPhoto(r.link.refId, id);
    if (!f) return notFound();
    const thumb = new URL(req.url).searchParams.get("thumb") === "1" && f.asset.thumbKey && isAttachmentKey(f.asset.thumbKey);
    const key = thumb ? f.asset.thumbKey! : f.asset.storageKey;
    if (!isAttachmentKey(key)) return notFound();
    const buf = await getObject(key);
    return new Response(new Uint8Array(buf), {
      headers: {
        "content-type": thumb ? "image/jpeg" : f.asset.mime, "content-length": String(buf.length), "cache-control": "private, no-store",
        "x-content-type-options": "nosniff", "content-disposition": "inline", "content-security-policy": "default-src 'none'; sandbox",
        "referrer-policy": "no-referrer", "x-robots-tag": "noindex",
      },
    });
  } catch (e) {
    console.error("[o.photo]", maskPath(new URL(req.url).pathname), e instanceof Error ? e.name : "error");
    return new Response("Сервис временно недоступен", { status: 503, headers: { "cache-control": "no-store", "retry-after": "30" } });
  }
}
