import satori from "satori";
import { Resvg } from "@resvg/resvg-js";
import sharp from "sharp";
import { pngDataUri, rasterizeLogo } from "@/lib/svg-logo";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { templateById, sanitizeFields, type TemplateCtx } from "@/templates";
import type { Brand } from "./db/schema";

type Font = { name: string; data: Buffer; weight: 500 | 700; style: "normal" };
let fontsPromise: Promise<Font[]> | null = null;

function fontDir() {
  return path.resolve(process.cwd(), "assets/fonts");
}

async function loadFonts(): Promise<Font[]> {
  if (!fontsPromise) {
    fontsPromise = (async () => {
      const dir = fontDir();
      const [ub, mm, mb] = await Promise.all([
        readFile(path.join(dir, "Unbounded-Bold.ttf")),
        readFile(path.join(dir, "Manrope-Medium.ttf")),
        readFile(path.join(dir, "Manrope-Bold.ttf")),
      ]);
      return [
        { name: "Unbounded", data: ub, weight: 700, style: "normal" },
        { name: "Manrope", data: mm, weight: 500, style: "normal" },
        { name: "Manrope", data: mb, weight: 700, style: "normal" },
      ];
    })();
  }
  return fontsPromise;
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
  };
  const svg = await satori(t.render(ctx) as Parameters<typeof satori>[0], {
    width: t.width,
    height: t.height,
    fonts: await loadFonts(),
  });
  const png = new Resvg(svg, { fitTo: { mode: "width", value: t.width } }).render().asPng();
  const jpeg = await sharp(png).jpeg({ quality: 90, chromaSubsampling: "4:4:4" }).toBuffer();
  return { jpeg, width: t.width, height: t.height };
}
