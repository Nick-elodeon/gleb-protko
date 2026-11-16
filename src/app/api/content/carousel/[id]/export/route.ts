import { route, uuidParam } from "@/lib/http";
import { guard, postBusiness } from "@/lib/content/carousel/guard";
import { exportPost, type ExportKind } from "@/lib/content/carousel/export";

export const GET = route(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const id = uuidParam((await ctx.params).id);
  await guard(await postBusiness(id));
  const u = new URL(req.url);
  const kind = (["zip", "png", "jpeg"] as const).find((k) => k === u.searchParams.get("kind")) ?? "zip";
  const slide = Number(u.searchParams.get("slide")) || undefined;
  const f = await exportPost(id, kind as ExportKind, slide);
  return new Response(new Uint8Array(f.data), { headers: { "content-type": f.mime, "content-disposition": `attachment; filename="${f.filename}"`, "cache-control": "no-store" } });
});
