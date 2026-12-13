/**
 * «Опубликовать вручную»: a ready package for a person — pictures/video in publish order, the caption per network with its
 * limits applied, hashtags, alt texts and a short how-to. Works for every network and with no connected account at all
 * (this is the mode the panel lives in until Meta keys exist). Files are read from storage on the server only.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { assetBuffer, getAssets } from "@/lib/assets";
import { carouselAltTexts } from "@/lib/content-core/carousel-alt-text";
import { captionFor, LIMITS, cleanTags } from "./limits";
import { NETWORKS, NETWORK_LABEL, type DeliveryFormat, type Network } from "./types";
import { mediaIdsFor } from "./deliveries";
import { createStoredZip, type ZipEntry } from "./zip";

export type ManualPackage = {
  postId: string;
  networks: Network[];
  format: DeliveryFormat;
  files: { name: string; assetId: string | null; kind: "image" | "video" | "text"; bytes: number }[];
  texts: Record<Network, string>;
  warnings: string[];
  zipName: string;
  /** Total size of the media in bytes. */
  mediaBytes: number;
};

const HOW: Record<Network, (f: DeliveryFormat) => string> = {
  instagram: (f) => f === "story"
    ? "Instagram → «+» → «Сторис»: добавьте кадры по порядку (01, 02…). Ссылки и опросы ставятся стикерами вручную."
    : "Instagram → «+» → «Публикация»: выберите все картинки по порядку (до 10), вставьте подпись из caption-instagram.txt, при желании добавьте описание картинок из alt-text.txt (Расширенные настройки → Альтернативный текст).",
  facebook: (f) => f === "story"
    ? "Facebook-страница → «Создать историю»: загрузите кадры по порядку."
    : "Facebook-страница → «Создать публикацию» → «Фото/видео»: добавьте файлы по порядку, вставьте текст из caption-facebook.txt.",
  threads: () => "Threads → «+»: добавьте картинки по порядку (до 20), вставьте текст из caption-threads.txt (до 500 знаков, один тег темы).",
};

const ext = (mime: string, kind: string) => (kind === "video" ? "mp4" : /png/i.test(mime) ? "png" : /webp/i.test(mime) ? "webp" : "jpg");

/** What the package holds (no file bytes): the UI lists it and offers the ZIP. */
export async function describePackage(postId: string, networks: readonly Network[] = NETWORKS, format?: DeliveryFormat): Promise<ManualPackage> {
  const [post] = await db().select().from(schema.posts).where(eq(schema.posts.id, postId));
  if (!post) throw new Error("Пост не найден.");
  if (!post.outputAssetIds.length) throw new Error("Пост ещё готовится: файлов для выгрузки пока нет. Подождите минуту.");
  const fmt: DeliveryFormat = format ?? (post.format === "story" || (post.format === "carousel" && post.carouselOptions?.format === "9:16") ? "story" : "feed");
  const nets = networks.length ? [...networks] : [...NETWORKS];
  const mediaIds = mediaIdsFor(post, fmt);
  const assets = await getAssets(mediaIds);
  const order = new Map(mediaIds.map((id, i) => [id, i]));
  assets.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  const cover = post.coverAssetId ? (await getAssets([post.coverAssetId]))[0] : null;
  const warnings: string[] = [];
  const files: ManualPackage["files"] = [];
  const pad = (n: number) => String(n).padStart(2, "0");
  assets.forEach((a, i) => files.push({ name: `${fmt === "story" ? "story" : "slide"}-${pad(i + 1)}.${ext(a.mime, a.kind)}`, assetId: a.id, kind: a.kind === "video" ? "video" : "image", bytes: a.bytes }));
  if (cover) files.push({ name: `cover.${ext(cover.mime, cover.kind)}`, assetId: cover.id, kind: "image", bytes: cover.bytes });
  const texts = {} as Record<Network, string>;
  for (const n of nets) {
    texts[n] = captionFor(n, post.caption, post.hashtags, fmt);
    files.push({ name: `caption-${n}.txt`, assetId: null, kind: "text", bytes: Buffer.byteLength(texts[n]) });
  }
  const tags = cleanTags(post.hashtags);
  if (tags.length) files.push({ name: "hashtags.txt", assetId: null, kind: "text", bytes: Buffer.byteLength(tags.join(" ")) });
  const alts = altTexts(post.composition, assets.length);
  if (alts.length) files.push({ name: "alt-text.txt", assetId: null, kind: "text", bytes: Buffer.byteLength(alts.join("\n")) });
  files.push({ name: "README.txt", assetId: null, kind: "text", bytes: 0 });
  const mediaBytes = assets.reduce((s, a) => s + a.bytes, 0) + (cover?.bytes ?? 0);
  if (mediaBytes > LIMITS.carouselBytes) warnings.push("Файлы весят больше 120 МБ вместе: выгрузите частями.");
  if (nets.includes("instagram") && fmt === "feed" && assets.length > LIMITS.igCarouselMax) warnings.push("В карусели Instagram не больше 10 кадров.");
  if (nets.includes("instagram") && assets.some((a) => a.kind === "image" && !/jpe?g/i.test(a.mime))) warnings.push("Instagram лучше принимает JPEG: PNG может загрузиться хуже.");
  if (nets.includes("threads") && fmt === "story") warnings.push("В Threads нет сторис.");
  if (nets.includes("threads") && post.caption.trim().length > LIMITS.threadsText) warnings.push("Текст длиннее 500 знаков: для Threads он обрезан.");
  const ma = post.format === "reel" ? post.videoOptions?.metaAudio : null;
  if (ma && nets.includes("instagram")) warnings.push(`К Reels выбран трек Instagram «${ma.title}${ma.artist ? ` — ${ma.artist}` : ""}»: при ручной публикации добавьте его в приложении (Аудио → поиск).`);
  return { postId, networks: nets, format: fmt, files, texts, warnings, zipName: `post-${postId.slice(0, 8)}-${nets.length === 3 ? "all" : nets.join("-")}.zip`, mediaBytes };
}

function altTexts(composition: unknown, frames: number): string[] {
  try {
    const slides = (composition as { slides?: unknown[] } | null)?.slides;
    if (!Array.isArray(slides) || !slides.length) return [];
    return carouselAltTexts(composition as never).slice(0, Math.max(frames, 1)).map((t, i) => `${i + 1}. ${t}`);
  } catch { return []; }
}

/** The ZIP itself (bytes are read here, on the server). */
export async function buildPackageZip(postId: string, networks: readonly Network[] = NETWORKS, format?: DeliveryFormat): Promise<{ name: string; bytes: Buffer; pkg: ManualPackage }> {
  const pkg = await describePackage(postId, networks, format);
  if (pkg.mediaBytes > LIMITS.carouselBytes) throw new Error("Файлы весят больше 120 МБ вместе: выгрузите частями.");
  const [post] = await db().select().from(schema.posts).where(eq(schema.posts.id, postId));
  const entries: ZipEntry[] = [];
  for (const f of pkg.files) {
    if (f.kind === "text") continue;
    const [a] = await getAssets([f.assetId!]);
    if (!a) continue;
    entries.push({ name: f.name, bytes: await assetBuffer(a) });
  }
  const enc = (s: string) => new TextEncoder().encode(s.endsWith("\n") ? s : `${s}\n`);
  for (const n of pkg.networks) entries.push({ name: `caption-${n}.txt`, bytes: enc(pkg.texts[n]) });
  const tags = cleanTags(post.hashtags);
  if (tags.length) entries.push({ name: "hashtags.txt", bytes: enc(tags.join(" ")) });
  const alts = altTexts(post.composition, entries.length);
  if (alts.length) entries.push({ name: "alt-text.txt", bytes: enc(alts.join("\n")) });
  const readme = [
    "Пакет для ручной публикации",
    `Пост: ${post.caption.trim().split("\n")[0]?.slice(0, 80) || post.brief.slice(0, 80) || postId}`,
    "",
    ...pkg.networks.map((n) => `${NETWORK_LABEL[n]}: ${HOW[n](pkg.format)}`),
    "",
    ...(pkg.warnings.length ? ["Обратите внимание:", ...pkg.warnings.map((w) => `- ${w}`), ""] : []),
    "После публикации отметьте это в панели: пост → «Опубликовано вручную» (можно вставить ссылку).",
  ].join("\n");
  entries.push({ name: "README.txt", bytes: enc(readme) });
  return { name: pkg.zipName, bytes: createStoredZip(entries), pkg };
}
