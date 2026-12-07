import { z } from "zod";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { route, json, uuidParam } from "@/lib/http";
import { guard, postBusiness, canSetBrandDesign } from "@/lib/content/carousel/guard";
import { galleryView, variantLooks, logoUrlOf } from "@/lib/content/carousel/gallery";
import { currentLayers } from "@/lib/content/carousel/build";
import { postDesignOfLayers } from "@/lib/content/carousel/design-store";
import { postFormat } from "@/lib/content/carousel/format";
import { carouselComposition } from "@/lib/content-core";
import { refineVariants, REFINE_AXES } from "@/lib/content-core/carousel-design/refine";
import { parseDna } from "@/lib/content-core/carousel-design/dna/schema";
import { withBrandType } from "@/lib/content/carousel/design";
import { getKit } from "@/lib/content/carousel/brand";
import { HttpError } from "@/lib/auth";

type Ctx = { params: Promise<{ id: string }> };

async function loadPost(id: string) {
  const [p] = await db().select().from(schema.posts).where(eq(schema.posts.id, id));
  if (!p) throw new HttpError(404, "Пост не найден");
  const layers = await currentLayers(id);
  const comp = p.composition ? carouselComposition.safeParse(p.composition) : null;
  const first = comp?.success ? comp.data.slides[0]?.copy : undefined;
  const lang = p.language === "ru" || p.language === "en" ? p.language : "lv" as const;
  return { p, layers, cover: first ? { headline: first.headline, body: first.body, accent: first.accent } : undefined, lang, format: postFormat(p, layers) };
}

/** «Дизайн» gallery of one carousel: every look on its own cover text and format; `current` = its look and own DNA («Стиль этой карусели»). */
export const GET = route(async (_req: Request, ctx: Ctx) => {
  const id = uuidParam((await ctx.params).id);
  const { s } = await guard(await postBusiness(id));
  const { p, layers, cover, lang, format } = await loadPost(id);
  return json({ ...(await galleryView({ business: p.business, format, language: lang, request: p.brief, cover, current: postDesignOfLayers(layers), logoUrl: await logoUrlOf(p.business) })), canSet: canSetBrandDesign(s) });
});

const Variants = z.object({ action: z.literal("variants"), text: z.string().max(120).default(""), chips: z.array(z.enum(REFINE_AXES)).max(4).default([]) });

/** «Доработать»: two or three variants of the carousel's own look (only the asked axes change), laid out on its own cover. Free, no AI. */
export const POST = route(async (req: Request, ctx: Ctx) => {
  const id = uuidParam((await ctx.params).id);
  await guard(await postBusiness(id));
  const a = Variants.parse(await req.json());
  const { p, layers, cover, lang, format } = await loadPost(id);
  const d = postDesignOfLayers(layers);
  if (d?.mode !== "unique") return json({ error: "Доработать можно только свой дизайн бренда." }, 409);
  const kit = await getKit(p.business);
  // the brand's fonts always win (panel rule): a variant differs in layout, colours and photo treatment
  const base = parseDna(d.dna).dna;
  const dnas = refineVariants(base, { text: a.text, chips: a.chips }).map((x) => withBrandType(x, kit.style)).filter((x, i, all) => x.hash !== base.hash && all.findIndex((y) => y.hash === x.hash) === i);
  const looks = await variantLooks(p.business, dnas, format, lang, cover);
  return json({ variants: dnas.map((dna, i) => ({ dna, slides: looks[i]!.slides })) });
});
