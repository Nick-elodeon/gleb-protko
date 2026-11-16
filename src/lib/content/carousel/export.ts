/** Download (row 18): PNG / JPEG / ZIP of the current version + alt texts + caption. A store-only ZIP is written here (no dependency). */
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { db, schema } from "@/lib/db";
import { carouselComposition } from "@/lib/content-core";
import { carouselAltTexts } from "@/lib/content-core/carousel-alt-text";
import { getAssets, assetBuffer } from "@/lib/assets";
import { UserError } from "@/lib/crm/errors";

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

export function zipStore(files: { name: string; data: Buffer }[]): Buffer {
  const parts: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, "utf8"), crc = crc32(f.data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(0, 8); h.writeUInt16LE(0, 10); h.writeUInt16LE(0x21, 12);
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(f.data.length, 18); h.writeUInt32LE(f.data.length, 22); h.writeUInt16LE(name.length, 26); h.writeUInt16LE(0, 28);
    parts.push(h, name, f.data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(0, 10); c.writeUInt16LE(0, 12); c.writeUInt16LE(0x21, 14);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(f.data.length, 20); c.writeUInt32LE(f.data.length, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += 30 + name.length + f.data.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

export type ExportKind = "zip" | "png" | "jpeg";
export async function exportPost(postId: string, kind: ExportKind, slide?: number): Promise<{ filename: string; mime: string; data: Buffer; alts: string[] }> {
  const [p] = await db().select().from(schema.posts).where(eq(schema.posts.id, postId));
  if (!p || !p.outputAssetIds.length) throw new UserError("Слайдов ещё нет — нечего скачивать.", 409);
  const composition = p.composition ? carouselComposition.parse(p.composition) : null;
  const alts = composition ? carouselAltTexts(composition) : [];
  const assets = await getAssets(p.outputAssetIds);
  const byId = new Map(assets.map((a) => [a.id, a]));
  const bufs = await Promise.all(p.outputAssetIds.map(async (id) => { const a = byId.get(id); if (!a) throw new UserError("Файл слайда не найден.", 404 as never); return assetBuffer(a); }));
  const pad = (i: number) => String(i + 1).padStart(2, "0");
  const slug = `karusel-${p.id.slice(0, 8)}`;
  if (kind === "jpeg" && slide) { const i = slide - 1; if (!bufs[i]) throw new UserError("Такого слайда нет.", 400); return { filename: `${slug}-${pad(i)}.jpg`, mime: "image/jpeg", data: bufs[i]!, alts }; }
  if (kind === "png" && slide) { const i = slide - 1; if (!bufs[i]) throw new UserError("Такого слайда нет.", 400); return { filename: `${slug}-${pad(i)}.png`, mime: "image/png", data: await sharp(bufs[i]!).png().toBuffer(), alts }; }
  const files: { name: string; data: Buffer }[] = [];
  for (let i = 0; i < bufs.length; i++) files.push({ name: `${pad(i)}.${kind === "png" ? "png" : "jpg"}`, data: kind === "png" ? await sharp(bufs[i]!).png().toBuffer() : bufs[i]! });
  files.push({ name: "podpis.txt", data: Buffer.from(`${p.caption}\n${p.hashtags.join(" ")}\n`, "utf8") });
  files.push({ name: "alt-teksty.txt", data: Buffer.from(alts.map((a, i) => `${i + 1}. ${a}`).join("\n") + "\n", "utf8") });
  return { filename: `${slug}.zip`, mime: "application/zip", data: zipStore(files), alts };
}
