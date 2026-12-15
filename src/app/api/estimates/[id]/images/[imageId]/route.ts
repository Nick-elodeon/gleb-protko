import { route, json, uuidParam } from "@/lib/http";
import { estimatesSession } from "@/lib/estimates/service";
import { estimateImage } from "@/lib/estimates/assistant";
import { t } from "@/i18n";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string; imageId: string }> };

/** A photo attached to the estimate's assistant (estimate readers only; another estimate's photo is «not found»). */
export const GET = route(async (_req: Request, ctx: Ctx) => {
  await estimatesSession(false);
  const p = await ctx.params;
  const img = await estimateImage(uuidParam(p.id, "Смета"), p.imageId);
  if (!img) return json({ error: t("estimates.assistant.err.image") }, 404);
  return new Response(new Uint8Array(img.buf), {
    headers: { "content-type": img.mime, "content-length": String(img.buf.length), "cache-control": "private, no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox" },
  });
});
