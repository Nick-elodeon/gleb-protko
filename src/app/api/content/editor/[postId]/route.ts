import { z } from "zod";
import { route, json, uuidParam } from "@/lib/http";
import { editorGuard, rateLimit } from "@/lib/content/editor/guard";
import { postBusiness } from "@/lib/content/carousel/guard";
import { saveLayers, editorState } from "@/lib/content/editor/edit";
import { restoreVersion } from "@/lib/content/carousel/versions";
import { regenerateSlidePicture, regenCheck } from "@/lib/content/editor/regen";
import { rateSlide, ratingsOf, ratingInput } from "@/lib/content/editor/signals";
import { loadEditorView } from "@/lib/content/editor/view";
import { slideLayout } from "@/lib/content-core/carousel-layout";
import { renderLayer } from "@/lib/content/carousel/render";
import { UserError } from "@/lib/crm/errors";
import { assertLayoutAllowed } from "@/lib/content/editor/edit";

type Ctx = { params: Promise<{ postId: string }> };

export const GET = route(async (req: Request, ctx: Ctx) => {
  const id = uuidParam((await ctx.params).postId);
  const business = await postBusiness(id);
  const { s } = await editorGuard(business);
  const view = await loadEditorView(id, s);
  if (!view) return json({ error: "У поста ещё нет слоёв: соберите карусель." }, 409);
  const url = new URL(req.url);
  const slide = Number(url.searchParams.get("regen"));
  return json({ ...view, regen: Number.isInteger(slide) && slide > 0 ? await regenCheck(id, slide) : null, ratings: await ratingsOf(id, view.version, s.userId) });
});

const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("save"), slides: z.array(z.object({ slide: z.number().int().min(1).max(20), layout: z.unknown().optional(), alt: z.string().max(600).optional() })).min(1).max(20), version: z.number().int().min(1).optional() }),
  z.object({ action: z.literal("preview"), slide: z.number().int().min(1).max(20), layout: z.unknown() }),
  z.object({ action: z.literal("restore"), version: z.number().int().min(1) }),
  z.object({ action: z.literal("regenerate"), slide: z.number().int().min(1).max(20) }),
  z.object({ action: z.literal("rate") }).extend(ratingInput.shape),
]);

export const POST = route(async (req: Request, ctx: Ctx) => {
  const id = uuidParam((await ctx.params).postId);
  const business = await postBusiness(id);
  const { s, actor } = await editorGuard(business);
  const a = Action.parse(await req.json());
  switch (a.action) {
    case "save": { const r = await saveLayers(id, a.slides, actor, a.version); return json({ ok: true, ...r }); }
    case "restore": { const r = await restoreVersion(id, a.version, actor); return json({ ok: true, version: r.version, quality: r.quality }); }
    case "regenerate": { const r = await regenerateSlidePicture(id, a.slide, actor); return json({ ok: true, ...r }); }
    case "rate": { const { action: _a, ...rest } = a; const r = await rateSlide(id, rest, actor); return json({ ok: true, ...r }); }
    case "preview": {
      rateLimit(`editor-preview:${s.userId}`, 40, 60_000);
      const state = await editorState(id);
      const cur = state?.layers[a.slide - 1];
      if (!cur) throw new UserError("Такого слайда нет.", 400);
      const layout = slideLayout.safeParse(a.layout);
      if (!layout.success) throw new UserError("Макет слайда не принят.", 422);
      await assertLayoutAllowed(layout.data, business, id, state!.layers);
      let png: Buffer;
      try { png = await renderLayer({ ...cur, layout: layout.data }, { business }); } catch { throw new UserError("Текст не помещается в макет: сократите его или уменьшите шрифт.", 422); }
      return new Response(new Uint8Array(png), { headers: { "content-type": "image/png", "cache-control": "private, no-store" } });
    }
  }
});
