/**
 * Slides → pictures (rows 10, 12, 34). Layout (content-core SlideLayout v2: `buildDefaultSlideLayout`) → SVG
 * (`layoutToSvg`) → resvg with the bundled Manrope/Unbounded → sharp over the background picture. The same function draws
 * the preview, the approved JPEG and the PNG/ZIP export, so they are identical; editing text never needs a provider.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { pngDataUri, rasterizeLogo } from "@/lib/svg-logo";
import { Resvg } from "@resvg/resvg-js";
import {
  buildDefaultSlideLayout, layoutToSvg, hasProductCard, SLIDE_PICTURE, SLIDE_WIDTH, SLIDE_HEIGHT, withPhotoBackground, imageCrop, canvasOf, type SlideLayout, type ImageResolver,
} from "@/lib/content-core/carousel-layout";
import type { Business } from "@/lib/db/schema";
import { fontFilesFor } from "@/lib/content/editor/font-store";
import { presetThemeTone } from "@/lib/content-core";
import type { StylePresetId } from "@/lib/content-core/carousel-style-presets";
import type { CarouselComposition } from "@/lib/content-core";
import { getAsset, assetBuffer } from "@/lib/assets";
import type { Kit } from "./brand";
import { buildStyledSlideLayout } from "@/lib/content-core/carousel-styled-layout";
import { slideStyleOf } from "@/lib/content/style-pack";
import type { ProductPageEvidence } from "./evidence";

export type LayerOrigin = "product" | "ai" | "user" | null;
/** `post_versions.layers[]` — one per slide. `signature` identifies the picture request, so an unchanged slide reuses its picture. */
export type SlideLayer = {
  slide: number; layout: SlideLayout; backgroundAssetId: string | null; origin: LayerOrigin; strategy: string; signature: string;
  /** Plain-Russian line when the picture could not be made as asked (fallback to typography, text did not fit…). */
  note?: string; overflow?: boolean;
  /** The person arranged this slide in the layer editor: a later text edit patches the text, it does not rebuild the layout. */
  custom?: boolean;
};

let fonts: Promise<string[]> | null = null;
function fontFiles() {
  return (fonts ??= (async () => {
    const dir = path.resolve(process.cwd(), "assets/fonts");
    return ["Manrope-Medium.ttf", "Manrope-Bold.ttf", "Unbounded-Bold.ttf"].map((f) => path.join(dir, f));
  })());
}

export const slideSignature = (v: { strategy: string; prompt: string } & Record<string, unknown>, art?: string) =>
  createHash("sha1").update(JSON.stringify([v.strategy, v.prompt, v.sourceUrl ?? null, v.imageUrl ?? null, (v.referenceProduct as { imageUrl?: string } | undefined)?.imageUrl ?? null, art ?? ""])).digest("hex").slice(0, 16);

const dashless = (id: string) => id.replace(/-/gu, "");
const cur = (c: string | null) => (!c || c === "EUR" ? "€" : c);
function productOf(visual: { sourceUrl?: string }, evidence: ProductPageEvidence[]) {
  const e = visual.sourceUrl ? evidence.find((x) => x.sourceUrl === visual.sourceUrl) : undefined;
  if (!e) return undefined;
  const o = e.offers.find((x) => x.price);
  return { title: e.title ?? undefined, price: o?.price ? `${o.price.replace(/\.00$/u, "")} ${cur(o.currency)}` : undefined };
}

export type LayerInput = {
  composition: CarouselComposition; kit: Kit; preset: StylePresetId; evidence: ProductPageEvidence[];
  /** Per slide: picture asset and where it came from (null = typography). */
  backgrounds: Array<{ assetId: string | null; origin: LayerOrigin; note?: string }>;
};

/** Layers for every slide of a composition; an overflowing text is cut for the picture and flagged (`overflow`). */
export function buildLayers(i: LayerInput): SlideLayer[] {
  const total = i.composition.slides.length;
  const site = i.kit.websiteUrl ? new URL(i.kit.websiteUrl).hostname.replace(/^www\./u, "") : undefined;
  return i.composition.slides.map((s, idx) => {
    const bg = i.backgrounds[idx] ?? { assetId: null, origin: null };
    const base = {
      role: s.role, strategy: s.visual.strategy, brandName: i.kit.name, colors: i.kit.palette, index: idx, total, hasBackgroundImage: Boolean(bg.assetId),
      kicker: s.copy.kicker, accentWords: s.copy.accent ? [s.copy.accent] : undefined, cta: s.copy.cta, address: i.kit.address, site,
      logoAssetId: i.kit.logoAssetId ? dashless(i.kit.logoAssetId) : undefined, themeTone: presetThemeTone(i.preset),
      product: s.visual.strategy === "catalog-image" && bg.assetId ? productOf(s.visual, i.evidence) : undefined,
    } as const;
    let overflow = false;
    const style = i.kit.style ? slideStyleOf(i.kit.style, i.kit.palette) : null;
    // The brand style pack draws the slide; a kit without a pack (old callers, tests) keeps the house layout.
    const make = (headline: string, body: string) => style
      ? buildStyledSlideLayout({ ...base, headline, body, handle: i.kit.handle || undefined, style })
      : buildDefaultSlideLayout({ ...base, headline, body });
    let layout: SlideLayout;
    try { layout = make(s.copy.headline, s.copy.body); }
    catch {
      overflow = true;
      const short = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t);
      const words = i.kit.style?.voice.headlineMaxWords ?? 7;
      try { layout = make(s.copy.headline.split(/\s+/u).slice(0, words).join(" "), short(s.copy.body, Math.min(110, i.kit.style?.voice.bodyMaxChars ?? 110))); }
      catch { layout = make(short(s.copy.headline, 40), ""); }
    }
    if (bg.assetId && !hasProductCard(layout) && bg.origin === "user") layout = withPhotoBackground(layout);
    return {
      slide: idx + 1, layout, backgroundAssetId: bg.assetId, origin: bg.origin, strategy: s.visual.strategy,
      signature: slideSignature(s.visual as never, i.composition.artDirection), ...(bg.note ? { note: bg.note } : {}), ...(overflow ? { overflow: true, note: bg.note ?? "Текст не поместился в макет — сократите заголовок или текст слайда." } : {}),
    };
  });
}

async function dataUri(assetId: string, max: number): Promise<string | null> {
  const a = await getAsset(assetId);
  if (!a) return null;
  // SVG (logos) is drawn by resvg at the needed size; sharp would draw it at 72 dpi and blur it
  return pngDataUri(await rasterizeLogo(await assetBuffer(a), max));
}

/**
 * The background picture as the slide canvas: the SAME crop the editor preview draws (`imageCrop` with the layout's zoom and focal
 * point), not an "attention" crop, so what the person sees in the editor is what is exported.
 */
export async function backgroundCanvas(buf: Buffer, layout: SlideLayout): Promise<Buffer> {
  const size = canvasOf(layout);
  const meta = await sharp(buf).metadata();
  const swap = (meta.orientation ?? 1) >= 5;
  const natural = { width: (swap ? meta.height : meta.width) ?? size.width, height: (swap ? meta.width : meta.height) ?? size.height };
  const crop = imageCrop(natural, size, "cover", layout.background.zoom, layout.background.focusX, layout.background.focusY);
  const w = Math.max(size.width, Math.round(crop.width)), h = Math.max(size.height, Math.round(crop.height));
  const left = Math.min(w - size.width, Math.max(0, Math.round(-crop.x))), top = Math.min(h - size.height, Math.max(0, Math.round(-crop.y)));
  return sharp(buf).rotate().resize(w, h, { fit: "fill" }).extract({ left, top, width: size.width, height: size.height }).removeAlpha().png().toBuffer();
}

/** One slide as PNG 1080×1350. `business` lets the renderer find the brand's own fonts used by the layout. */
export async function renderLayer(layer: SlideLayer, ctx: { business?: Business | null; /** Sample renders: the picture bytes instead of an asset. */ backgroundBuffer?: Buffer } = {}): Promise<Buffer> {
  const images = new Map<string, string>();
  const bg = layer.backgroundAssetId ? await getAsset(layer.backgroundAssetId) : null;
  const bgBuf = ctx.backgroundBuffer ?? (bg ? await assetBuffer(bg) : null);
  const product = hasProductCard(layer.layout);
  const size = canvasOf(layer.layout);
  let base: ReturnType<typeof sharp>;
  if (bgBuf && !product) {
    base = sharp(await backgroundCanvas(bgBuf, layer.layout));
  } else {
    base = sharp({ create: { width: size.width, height: size.height, channels: 3, background: "#1E2022" } });
    if (bgBuf && product) images.set(SLIDE_PICTURE, `data:image/png;base64,${(await sharp(bgBuf).rotate().resize(1400, 1400, { fit: "inside", withoutEnlargement: true }).png().toBuffer()).toString("base64")}`);
  }
  for (const el of layer.layout.elements) {
    if ((el.kind === "logo" || el.kind === "image") && !el.hidden) {
      const m = el.assetId.match(/^([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})$/u);
      const uri = await dataUri(m ? m.slice(1).join("-") : el.assetId, el.kind === "image" ? 2000 : 600);
      if (uri) images.set(el.assetId, uri);
    }
  }
  const resolver: ImageResolver = (id) => (images.get(id) ? { href: images.get(id)! } : undefined);
  const svg = layoutToSvg(layer.layout, undefined, resolver);
  const extra = await fontFilesFor([layer.layout], ctx.business);
  const overlay = new Resvg(svg, { fitTo: { mode: "width", value: size.width }, font: { fontFiles: [...(await fontFiles()), ...extra], loadSystemFonts: false, defaultFontFamily: "Manrope" } }).render().asPng();
  return base.composite([{ input: Buffer.from(overlay) }]).png().toBuffer();
}

export const toJpeg = (png: Buffer) => sharp(png).jpeg({ quality: 90, chromaSubsampling: "4:4:4" }).toBuffer();

/** Where a 4:5 slide sits on the 1080×1920 story canvas: inside the story safe zones (top/bottom UI), centred, never upscaled. */
export function storyPlacement(safe: { safeTop: number; safeBottom: number } = { safeTop: 250, safeBottom: 340 }) {
  const room = 1920 - safe.safeTop - safe.safeBottom;
  const height = Math.min(1350, room), width = Math.round((height * 1080) / 1350);
  return { width, height, left: Math.round((1080 - width) / 2), top: safe.safeTop + Math.round((room - height) / 2) };
}

/** A 4:5 slide on a 1080×1920 story canvas: the slide itself inside the safe zones, its own blurred copy behind (nothing is cropped). */
export async function toStoryJpeg(slide: Buffer, safe?: { safeTop: number; safeBottom: number }): Promise<Buffer> {
  const at = storyPlacement(safe);
  const bg = await sharp(slide).resize(1080, 1920, { fit: "cover" }).blur(40).modulate({ brightness: 0.55 }).toBuffer();
  const front = await sharp(slide).resize(at.width, at.height, { fit: "fill" }).toBuffer();
  return sharp(bg).composite([{ input: front, top: at.top, left: at.left }]).jpeg({ quality: 90, chromaSubsampling: "4:4:4" }).toBuffer();
}
