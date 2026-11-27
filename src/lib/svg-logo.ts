/**
 * SVG logos of the brand kit. An SVG is a document, not a picture: it can carry scripts, event handlers, external
 * references and XML entities. Such a file is REJECTED (not silently «cleaned»), with a reason the owner understands;
 * an accepted file is stored as is and served with a CSP that forbids scripts (`/api/files`).
 * Everything that draws on the server (carousels, Reels covers, montage plaques) rasterises the logo here with resvg at
 * the size it needs: sharp would render an SVG at 72 dpi, so a logo with a small viewBox came out blurry.
 */
import sharp from "sharp";
import { Resvg } from "@resvg/resvg-js";

export const SVG_MIME = "image/svg+xml";
export const MAX_SVG_BYTES = 1024 * 1024;

export const isSvgBuffer = (buf: Buffer) => /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/iu.test(buf.subarray(0, 4096).toString("utf8").replace(/^﻿/u, ""));

const FORBIDDEN: Array<[RegExp, string]> = [
  [/<!DOCTYPE|<!ENTITY/iu, "DOCTYPE/ENTITY"],
  [/<\s*script\b/iu, "скрипт"],
  [/<\s*(?:foreignObject|iframe|embed|object|audio|video|canvas)\b/iu, "встроенный HTML или медиа"],
  [/\son[a-z]+\s*=/iu, "обработчик событий (on…)"],
  [/javascript:|vbscript:|data:text\/html/iu, "ссылка-скрипт"],
  [/<\s*(?:set|animate)\b[^>]*attributeName\s*=\s*["']?(?:xlink:)?href/iu, "подмена ссылки анимацией"],
  [/@import/iu, "внешние стили (@import)"],
];
/** Text in a logo is drawn by whatever font the viewer has: on the server it would come out in a different face or not at all. */
const TEXT = /<\s*(?:text|tspan|textPath)\b/iu;

/** Only in-document references and embedded raster pictures are allowed: no fetching from the network or the server. */
const okRef = (v: string) => /^#/u.test(v) || /^data:image\/(?:png|jpe?g|webp|gif);base64,/iu.test(v);

export type SvgCheck = { ok: true; svg: string; width: number; height: number } | { ok: false; reason: string };

/** Accept an uploaded SVG logo or say why not. Renders it once: a file resvg cannot draw is not a usable logo. */
export function checkSvgLogo(buf: Buffer): SvgCheck {
  if (buf.length > MAX_SVG_BYTES) return { ok: false, reason: "SVG больше 1 МБ — сохраните его без встроенных картинок." };
  const svg = buf.toString("utf8").replace(/^﻿/u, "");
  if (!isSvgBuffer(buf)) return { ok: false, reason: "Файл не похож на SVG." };
  for (const [re, what] of FORBIDDEN) if (re.test(svg)) return { ok: false, reason: `В SVG есть ${what} — такой файл небезопасен. Сохраните логотип заново как простой SVG (Illustrator/Figma: «Export SVG», без скриптов).` };
  if (TEXT.test(svg)) return { ok: false, reason: "В SVG текст набран шрифтом — на сервере он нарисуется другим шрифтом. Переведите текст в кривые (Illustrator: Type → Create Outlines; Figma: Outline stroke / Flatten) и загрузите снова." };
  for (const m of svg.matchAll(/(?:xlink:)?href\s*=\s*(["'])(.*?)\1/giu)) {
    if (!okRef(m[2].trim())) return { ok: false, reason: "SVG ссылается на внешний файл. Встройте картинки в файл или вставьте шрифты как кривые (Outline/Convert to curves)." };
  }
  for (const m of svg.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/giu)) {
    if (!okRef(m[2].trim())) return { ok: false, reason: "В стилях SVG есть внешняя ссылка url(…). Сохраните логотип без внешних ресурсов." };
  }
  try {
    const r = new Resvg(svg, { fitTo: { mode: "width", value: 64 } });
    const { width, height } = r;
    if (!(width > 0 && height > 0)) return { ok: false, reason: "У SVG нет размеров (width/height или viewBox)." };
    const px = r.render();
    if (!px.width || !px.height) return { ok: false, reason: "SVG не отрисовался." };
    return { ok: true, svg, width, height };
  } catch {
    return { ok: false, reason: "SVG не читается: файл повреждён или это не SVG." };
  }
}

/**
 * A logo (PNG, JPEG, WebP or SVG) as PNG that fits `maxW`×`maxH`. SVG is drawn by resvg straight at that size (sharp
 * would draw it at 72 dpi and blur it); raster files are only scaled down. Transparent background kept.
 */
export async function rasterizeLogo(buf: Buffer, maxW: number, maxH = maxW): Promise<Buffer> {
  if (isSvgBuffer(buf)) {
    const svg = buf.toString("utf8").replace(/^﻿/u, "");
    const probe = new Resvg(svg);
    const k = Math.min(maxW / probe.width, maxH / probe.height);
    const png = new Resvg(svg, { fitTo: { mode: "width", value: Math.max(1, Math.round(probe.width * k)) }, font: { loadSystemFonts: false } }).render().asPng();
    return Buffer.from(png);
  }
  return sharp(buf).rotate().resize(maxW, maxH, { fit: "inside", withoutEnlargement: true }).png().toBuffer();
}

export const pngDataUri = (png: Buffer) => `data:image/png;base64,${png.toString("base64")}`;
