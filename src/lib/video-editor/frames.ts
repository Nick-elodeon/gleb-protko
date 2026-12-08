/**
 * Frames for the AI montage. The footage stays in the browser: the editor samples small JPEG frames (≈1 fps, ≤ 360 px) and
 * sends them only after the person confirmed «в кадрах нет людей и ничего о здоровье». The server packs them into ≤ 4 contact
 * sheets (timestamps under each cell), stores each sheet as a pool material and lets the AI gate decide (`aiMayShowAsset`).
 * After the run the sheets are soft-deleted: they never appear in the pool.
 */
import path from "node:path";
import sharp from "sharp";
import { Resvg } from "@resvg/resvg-js";
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { storeSystemAsset } from "@/lib/assets";
import { aiMayShowAsset } from "@/lib/pool/gate";

export const FRAME_LIMITS = { maxFrames: 64, maxFrameBytes: 120_000, perSheet: 16, cols: 4, cell: 240, maxSheets: 4 } as const;

export type SampledFrame = { t: number; jpeg: Buffer };

/** Timestamp label row (resvg with the bundled Manrope: no system fonts). */
export function label(text: string, width: number): Buffer {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="28"><rect width="100%" height="100%" fill="#111"/><text x="8" y="20" font-family="Manrope" font-size="18" font-weight="700" fill="#fff">${text}</text></svg>`;
  return Buffer.from(new Resvg(svg, { font: { fontFiles: [path.resolve(process.cwd(), "assets/fonts/Manrope-Bold.ttf")], loadSystemFonts: false, defaultFontFamily: "Manrope" } }).render().asPng());
}

/** Frames → contact sheets (4×4 cells of 240 px, label «12.0 с» under each). Returns the sheets and the times of each cell. */
export async function contactSheets(frames: SampledFrame[]): Promise<Array<{ jpeg: Buffer; times: number[] }>> {
  const L = FRAME_LIMITS;
  const sorted = [...frames].sort((a, b) => a.t - b.t);
  // more frames than 4 sheets hold → keep an even spread
  const max = L.perSheet * L.maxSheets;
  const picked = sorted.length <= max ? sorted : Array.from({ length: max }, (_, i) => sorted[Math.floor((i * sorted.length) / max)]!);
  const out: Array<{ jpeg: Buffer; times: number[] }> = [];
  for (let i = 0; i < picked.length; i += L.perSheet) {
    const chunk = picked.slice(i, i + L.perSheet);
    const rows = Math.ceil(chunk.length / L.cols);
    const cellH = L.cell + 28;
    const tiles = await Promise.all(chunk.map(async (f, k) => {
      const img = await sharp(f.jpeg).rotate().resize(L.cell, L.cell, { fit: "contain", background: "#000" }).png().toBuffer();
      const x = (k % L.cols) * L.cell, y = Math.floor(k / L.cols) * cellH;
      return [{ input: img, left: x, top: y }, { input: label(`${f.t.toFixed(1)} с`, L.cell), left: x, top: y + L.cell }];
    }));
    const jpeg = await sharp({ create: { width: L.cols * L.cell, height: rows * cellH, channels: 3, background: "#000" } }).composite(tiles.flat()).jpeg({ quality: 78 }).toBuffer();
    out.push({ jpeg, times: chunk.map((f) => +f.t.toFixed(2)) });
  }
  return out;
}

export type StoredSheets = { assetIds: string[]; allowed: string[]; refused: number; times: number[][] };

/**
 * Store the sheets as pool materials of the business. `peopleFree` = the person's explicit confirmation for THESE frames
 * («людей нет», set by a human): only then the material is marked so; the gate still decides with the business setting.
 */
export async function storeSheets(sheets: Array<{ jpeg: Buffer; times: number[] }>, o: { business: Business; userId: string | null; peopleFree: boolean; aiAllowed?: boolean }): Promise<StoredSheets> {
  const assetIds: string[] = [];
  for (const [i, s] of sheets.entries()) {
    const a = await storeSystemAsset({ buf: s.jpeg, mime: "image/jpeg", name: `montage-frames-${i + 1}.jpg`, source: "system", userId: o.userId, business: o.business });
    await db().update(schema.materialItems).set({
      state: "archived", ...(o.peopleFree ? { peopleState: "none" as const, peopleSource: "human" as const } : {}), ...(o.aiAllowed ? { aiAllowed: true } : {}),
    }).where(eq(schema.materialItems.id, a.materialId));
    assetIds.push(a.id);
  }
  const allowed: string[] = [];
  for (const id of assetIds) if (await aiMayShowAsset(id)) allowed.push(id);
  return { assetIds, allowed, refused: assetIds.length - allowed.length, times: sheets.map((s) => s.times) };
}

/** The sheets are working files of one run: soft-deleted afterwards (pool and gate never see them again). */
export async function dropSheets(assetIds: string[]): Promise<void> {
  if (!assetIds.length) return;
  const now = new Date();
  await db().update(schema.materialItems).set({ deletedAt: now }).where(and(inArray(schema.materialItems.assetId, assetIds)));
  await db().update(schema.assets).set({ deletedAt: now }).where(inArray(schema.assets.id, assetIds));
}
