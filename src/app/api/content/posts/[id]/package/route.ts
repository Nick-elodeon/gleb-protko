import { eq } from "drizzle-orm";
import { requireSession, HttpError } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, uuidParam } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { buildPackageZip, describePackage } from "@/lib/content/publish/package";
import { isNetwork, NETWORKS, type DeliveryFormat, type Network } from "@/lib/content/publish/types";

type Ctx = { params: Promise<{ id: string }> };

/** «Опубликовать вручную»: `?networks=instagram,facebook,threads&format=feed|story` → JSON list; `&download=1` → the ZIP. */
export const GET = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  const id = uuidParam((await params).id);
  const [post] = await db().select({ business: schema.posts.business }).from(schema.posts).where(eq(schema.posts.id, id));
  if (!post) throw new HttpError(404, "Пост не найден.");
  assertCan(s, "content.write", { type: "post", business: post.business }, "Нет права выгружать пакеты.");
  const url = new URL(req.url);
  const wanted = (url.searchParams.get("networks") ?? "").split(",").map((x) => x.trim()).filter(isNetwork) as Network[];
  const nets = wanted.length ? wanted : [...NETWORKS];
  const f = url.searchParams.get("format");
  const format: DeliveryFormat | undefined = f === "story" ? "story" : f === "feed" ? "feed" : undefined;
  try {
    if (url.searchParams.get("download") !== "1") return json(await describePackage(id, nets, format));
    const z = await buildPackageZip(id, nets, format);
    return new Response(new Uint8Array(z.bytes), { headers: { "content-type": "application/zip", "content-disposition": `attachment; filename="${z.name}"`, "cache-control": "private, no-store" } });
  } catch (e) {
    throw new HttpError(409, e instanceof Error ? e.message : "Не удалось собрать пакет.");
  }
});
