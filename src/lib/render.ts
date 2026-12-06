import satori from "satori";
import { Resvg } from "@resvg/resvg-js";
import sharp from "sharp";
import { pngDataUri, rasterizeLogo } from "@/lib/svg-logo";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { templateById, sanitizeFields, type TemplateCtx } from "@/templates";
import type { Brand } from "./db/schema";
import { bundledFont, bundledFile } from "@/lib/content/editor/fonts-catalog";

type Font = { name: string; data: Buffer; weight: 500 | 700; style: "normal" };
const fontSets = new Map<string, Promise<Font[]>>();

function fontDir() {
  return path.resolve(process.cwd(), "assets/fonts");
}

/**
 * Fonts for the templates. The templates name two roles: "Unbounded" (headings) and "Manrope" (text). By default those are
 * Polar's own fonts; a brand whose style pack names a bundled free font (HomeStory: Oswald / Inter) gets that font under the
 * role name, so its stories and covers are not drawn in another brand's typeface (audit 30.11).
 */
async function loadFonts(brandFonts?: { heading?: string; body?: string }): Promise<Font[]> {
  const heading = brandFonts?.heading ? bundledFont(brandFonts.heading) : undefined;
  const body = brandFonts?.body ? bundledFont(brandFonts.body) : undefined;
  const key = `${heading?.dir ?? "-"}|${body?.dir ?? "-"}`;
  let p = fontSets.get(key);
  if (!p) {
    p = (async () => {
      const dir = fontDir();
      const free = path.join(dir, "free");
      const [ub, mm, mb] = await Promise.all([
        readFile(heading ? path.join(free, heading.dir, bundledFile(heading, 700)) : path.join(dir, "Unbounded-Bold.ttf")),
        readFile(body ? path.join(free, body.dir, bundledFile(body, 400)) : path.join(dir, "Manrope-Medium.ttf")),
        readFile(body ? path.join(free, body.dir, bundledFile(body, 700)) : path.join(dir, "Manrope-Bold.ttf")),
      ]);
      return [
        { name: "Unbounded", data: ub, weight: 700, style: "normal" },
        { name: "Manrope", data: mm, weight: 500, style: "normal" },
        { name: "Manrope", data: mb, weight: 700, style: "normal" },
      ] as Font[];
    })();
    // a missing file must not poison the cache forever
    p.catch(() => fontSets.delete(key));
    fontSets.set(key, p);
  }
  return p;
}

/** Resize a photo to exactly cover the canvas and return a JPEG data URI. */
export async function photoDataUri(buf: Buffer, width: number, height: number) {
  const out = await sharp(buf).rotate().resize(width, height, { fit: "cover", position: "attention" }).jpeg({ quality: 86 }).toBuffer();
  return `data:image/jpeg;base64,${out.toString("base64")}`;
}

export async function logoDataUri(buf: Buffer) {
  return pngDataUri(await rasterizeLogo(buf, 1200, 160)); // PNG/JPEG/WebP scaled, SVG drawn by resvg at this height
}

export type RenderInput = {
  templateId: string;
  fields: Record<string, string>;
  photo?: Buffer | null;
  logo?: Buffer | null;
  brand: Pick<Brand, "colors" | "name" | "handle" | "address">;
  index?: number;
  total?: number;
  lang?: "lv" | "ru" | "en";
  /** The brand's heading and text fonts (style pack); bundled free fonts only, others fall back to the defaults. */
  fonts?: { heading?: string; body?: string };
  /** reel_cover: title position chosen so it does not cover the face */
  layout?: "top" | "middle" | "bottom";
};

/** Render a frame to JPEG (Instagram accepts JPEG only for images). */
export async function renderFrame(input: RenderInput): Promise<{ jpeg: Buffer; width: number; height: number }> {
  const t = templateById[input.templateId];
  if (!t) throw new Error(`Unknown template ${input.templateId}`);
  if (t.photo === "required" && !input.photo) throw new Error(`Шаблон «${t.title}» требует фото`);
  const ctx: TemplateCtx = {
    colors: input.brand.colors,
    brandName: input.brand.name,
    handle: input.brand.handle,
    address: input.brand.address,
    photo: input.photo ? await photoDataUri(input.photo, t.width, t.height) : null,
    logo: input.logo ? await logoDataUri(input.logo) : null,
    fields: sanitizeFields(t, input.fields),
    index: input.index,
    total: input.total,
    lang: input.lang,
    layout: input.layout,
  };
  const svg = await satori(t.render(ctx) as Parameters<typeof satori>[0], {
    width: t.width,
    height: t.height,
    fonts: await loadFonts(input.fonts),
  });
  const png = new Resvg(svg, { fitTo: { mode: "width", value: t.width } }).render().asPng();
  const jpeg = await sharp(png).jpeg({ quality: 90, chromaSubsampling: "4:4:4" }).toBuffer();
  return { jpeg, width: t.width, height: t.height };
}
