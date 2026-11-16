/**
 * Brand fonts (package C, rows 29–30): upload, list, remove, and the files the renderer needs. Private by construction:
 * the file is an `att/…` asset (class C2, never public, never sent to a model); a business only sees its own fonts.
 */
import { createHash } from "node:crypto";
import { mkdir, writeFile, access } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { and, eq, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { withTx, mutate, type Actor } from "@/lib/mutate";
import { UserError } from "@/lib/crm/errors";
import { putObject, getObject } from "@/lib/storage";
import { attachmentKey } from "@/lib/files/keys";
import type { SlideLayout } from "@/lib/content-core/carousel-layout";
import { BUNDLED_FONTS, bundledFile, bundledFont, primaryFamily, isBrandAlias, type BundledFont } from "./fonts-catalog";
import { parseFont, renameFamily, FontError, MAX_FONTS_PER_BRAND } from "./font-file";

/** The alias a layout uses for a brand family: stable per business + family name. */
export const brandAlias = (business: Business, family: string) => `gpf-${createHash("sha1").update(`${business}:${family.trim().toLowerCase()}`).digest("hex").slice(0, 8)}`;

export type BrandFontView = { id: string; family: string; alias: string; weight: number; italic: boolean; scripts: string[]; missing: string; licenseConfirmed: boolean; createdAt: Date };
const F = () => schema.brandFonts;

export async function listBrandFonts(business: Business): Promise<BrandFontView[]> {
  const rows = await db().select().from(F()).where(and(eq(F().business, business), isNull(F().deletedAt))).orderBy(F().family, F().weight);
  return rows.map((r) => ({
    id: r.id, family: r.family, alias: brandAlias(business, r.family), weight: r.weight, italic: r.style === "italic", scripts: r.scripts, missing: r.missingGlyphs ?? "",
    licenseConfirmed: r.licenseConfirmed, createdAt: r.createdAt,
  }));
}

export type FontUpload = { business: Business; fileName: string; data: Buffer; licenseConfirmed: boolean; actor: Actor };

export async function uploadBrandFont(i: FontUpload): Promise<BrandFontView & { warnings: string[] }> {
  if (!i.licenseConfirmed) throw new UserError("Отметьте, что у вас есть право использовать этот шрифт на слайдах.", 422);
  let info;
  try { info = parseFont(i.data, i.fileName); } catch (e) { if (e instanceof FontError) throw new UserError(e.userText, 422); throw e; }
  const existing = await db().select({ id: F().id, family: F().family, weight: F().weight, style: F().style }).from(F()).where(and(eq(F().business, i.business), isNull(F().deletedAt)));
  if (existing.length >= MAX_FONTS_PER_BRAND) throw new UserError(`У бренда уже ${existing.length} шрифтов (максимум ${MAX_FONTS_PER_BRAND}). Удалите ненужные.`, 422);
  const style = info.italic ? "italic" : "normal";
  if (existing.some((e) => e.family.toLowerCase() === info.family.toLowerCase() && e.weight === info.weight && e.style === style)) throw new UserError(`Шрифт «${info.family}» этого начертания уже загружен.`, 409);
  const ext = info.format === "otf" ? "otf" : "ttf";
  const key = attachmentKey(ext);
  // The original bytes are stored (a WOFF stays a WOFF for the browser); the renderer always gets the renamed plain sfnt.
  await putObject(key, i.data, "application/octet-stream");
  const warnings: string[] = [];
  if (info.missing) warnings.push(`В шрифте нет символов: ${[...info.missing].slice(0, 30).join(" ")}${[...info.missing].length > 30 ? " …" : ""}. Такие буквы будут нарисованы запасным шрифтом или пропущены.`);
  if (!info.scripts.includes("cyrillic")) warnings.push("Нет кириллицы: русский текст этим шрифтом не нарисуется.");
  if (!info.scripts.includes("latinExt")) warnings.push("Нет латышских букв (ā, č, ē, ģ, ī, ķ, ļ, ņ, š, ū, ž).");
  const row = await withTx(async (tx) => {
    const [asset] = await tx.insert(schema.assets).values({
      kind: "other", storageKey: key, mime: "application/octet-stream", bytes: i.data.length, source: "web", originalName: i.fileName.replace(/[^\p{L}\p{N}._ -]/gu, "_").slice(0, 120),
      sha256: info.sha256, dataClass: "C2", visibility: "private", createdBy: i.actor.id ?? null,
    }).returning({ id: schema.assets.id });
    const [r] = await tx.insert(F()).values({
      business: i.business, assetId: asset!.id, family: info.family, weight: info.weight, style, scripts: info.scripts, missingGlyphs: info.missing || null,
      licenseConfirmed: true, uploadedBy: i.actor.id ?? null,
    }).returning();
    await mutate(tx, { entityType: "brand_font", entityId: r!.id, actor: i.actor, action: "create", changes: { шрифт: [null, `${info.family} ${info.weight}`], лицензия: [null, "подтверждена"] } });
    return r!;
  });
  return { id: row.id, family: row.family, alias: brandAlias(i.business, row.family), weight: row.weight, italic: info.italic, scripts: row.scripts, missing: info.missing, licenseConfirmed: true, createdAt: row.createdAt, warnings };
}

export async function deleteBrandFont(id: string, business: Business, actor: Actor): Promise<void> {
  const [r] = await db().select().from(F()).where(and(eq(F().id, id), eq(F().business, business), isNull(F().deletedAt)));
  if (!r) throw new UserError("Шрифт не найден.", 409);
  await withTx(async (tx) => {
    await tx.update(F()).set({ deletedAt: new Date() }).where(eq(F().id, id));
    await tx.update(schema.assets).set({ deletedAt: new Date() }).where(eq(schema.assets.id, r.assetId));
    await mutate(tx, { entityType: "brand_font", entityId: id, actor, action: "delete", changes: { шрифт: [`${r.family} ${r.weight}`, null] } });
  });
}

/** Original bytes of a brand font for the browser preview; the business must match. */
export async function brandFontBytes(id: string, business: Business): Promise<{ data: Buffer; format: "ttf" | "otf" | "woff" } | null> {
  const [r] = await db().select({ assetId: F().assetId }).from(F()).where(and(eq(F().id, id), eq(F().business, business), isNull(F().deletedAt)));
  if (!r) return null;
  const [a] = await db().select({ key: schema.assets.storageKey }).from(schema.assets).where(eq(schema.assets.id, r.assetId));
  if (!a) return null;
  const data = await getObject(a.key);
  const m = data.toString("latin1", 0, 4);
  return { data, format: m === "wOFF" ? "woff" : m === "OTTO" ? "otf" : "ttf" };
}

// ------------------------------------------------------------------ files for the renderer

const root = path.resolve(process.cwd(), "assets/fonts/free");
export const bundledPaths = (f: BundledFont) => ([400, 700] as const).map((w) => path.join(root, f.dir, bundledFile(f, w)));

/** Families a set of layouts draws text with. */
export function familiesOf(layouts: SlideLayout[]): string[] {
  const out = new Set<string>();
  for (const l of layouts) for (const e of l.elements) if (e.kind === "text" && e.fontFamily) { const f = primaryFamily(e.fontFamily); if (f) out.add(f); }
  return [...out];
}

const cache = path.join(os.tmpdir(), `gp-font-cache-${process.getuid?.() ?? 0}`);
async function cached(bytes: Buffer, ext: string): Promise<string> {
  const p = path.join(cache, `${createHash("sha256").update(bytes).digest("hex")}.${ext}`);
  try { await access(p); } catch { await mkdir(cache, { recursive: true, mode: 0o700 }); await writeFile(p, bytes, { mode: 0o600 }); }
  return p;
}

/** Font files the renderer must load for these layouts: bundled free fonts used, plus the business's own fonts used (renamed copies). */
export async function fontFilesFor(layouts: SlideLayout[], business?: Business | null): Promise<string[]> {
  const files: string[] = [];
  const brandAliases = new Set<string>();
  for (const fam of familiesOf(layouts)) {
    const b = bundledFont(fam);
    if (b) files.push(...bundledPaths(b));
    else if (isBrandAlias(fam)) brandAliases.add(fam);
  }
  if (brandAliases.size && business) {
    const rows = await db().select().from(F()).where(and(eq(F().business, business), isNull(F().deletedAt)));
    for (const r of rows) {
      const alias = brandAlias(business, r.family);
      if (!brandAliases.has(alias)) continue;
      const orig = await brandFontBytes(r.id, business);
      if (!orig) continue;
      try {
        const info = parseFont(orig.data, "brand-font");
        files.push(await cached(renameFamily(info.sfnt, alias, r.weight >= 600, r.style === "italic"), info.format === "otf" ? "otf" : "ttf"));
      } catch { /* a font that no longer parses is skipped: the text falls back to the default family */ }
    }
  }
  return [...new Set(files)];
}

export const bundledList = () => BUNDLED_FONTS.map((f) => ({ family: f.family, dir: f.dir, kind: f.kind, license: f.license }));
