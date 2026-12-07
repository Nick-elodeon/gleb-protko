import { z } from "zod";
import { route, json } from "@/lib/http";
import { guard, BusinessId } from "@/lib/content/carousel/guard";
import { galleryView, logoUrlOf } from "@/lib/content/carousel/gallery";
import { parseStoredFormat } from "@/lib/content/carousel/format";
import { pinBrandDesign, removeStyle, renameStyle, saveStyle, setStyleText, SAVED_CHOICE } from "@/lib/content/carousel/design-store";
import { PICKABLE_TEMPLATES, type BrandDesign } from "@/lib/content/carousel/design";

/** «Дизайн» gallery of the studio (no carousel yet): every look laid out in the brand's colours for the chosen format. No AI. */
export const GET = route(async (req: Request) => {
  const url = new URL(req.url);
  const business = BusinessId.parse(url.searchParams.get("business"));
  await guard(business);
  const lang = url.searchParams.get("language");
  return json(await galleryView({
    business, format: parseStoredFormat(url.searchParams.get("format")), request: (url.searchParams.get("request") ?? "").slice(0, 400),
    language: lang === "ru" || lang === "lv" || lang === "en" ? lang : undefined, logoUrl: await logoUrlOf(business),
  }));
});

const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("style-text"), text: z.string().max(400) }),
  z.object({ action: z.literal("save"), dna: z.record(z.string(), z.unknown()), name: z.string().max(120).optional() }),
  z.object({ action: z.literal("rename"), hash: z.string().max(40), name: z.string().max(120) }),
  z.object({ action: z.literal("remove"), hash: z.string().max(40) }),
  /** The look every next carousel gets («Использовать для следующих каруселей», «Сделать дизайном бренда»). */
  z.object({ action: z.literal("default"), choice: z.string().max(60) }),
]);

/** «Мои стили» and the style description of a brand (SA POST /api/brands/[id]/carousel-design). */
export const POST = route(async (req: Request) => {
  const body = await req.json() as { business?: unknown };
  const business = BusinessId.parse(body.business);
  const { actor } = await guard(business);
  const a = Action.parse(body);
  switch (a.action) {
    case "style-text": return json({ ok: true, styleText: await setStyleText(business, a.text, actor) });
    case "save": return json({ ok: true, saved: await saveStyle(business, { dna: a.dna, name: a.name }, actor) });
    case "rename": await renameStyle(business, a.hash, a.name, actor); return json({ ok: true });
    case "remove": await removeStyle(business, a.hash, actor); return json({ ok: true });
    case "default": {
      const c = a.choice;
      const value: BrandDesign = SAVED_CHOICE.test(c) ? { mode: "saved", hash: c.slice(6) } : c === "style" ? { mode: "style" } : (PICKABLE_TEMPLATES as string[]).includes(c) ? { mode: "template", template: c as (typeof PICKABLE_TEMPLATES)[number] } : { mode: "unique", reroll: 0 };
      await pinBrandDesign(business, value, actor);
      return json({ ok: true });
    }
  }
});
