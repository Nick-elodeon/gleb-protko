/**
 * Visual QA of the brand style packs: renders a sample carousel per brand (cover, content, list, quote, CTA) and the story
 * frame to `.samples/<business>/` (gitignored). No DB, no model: the kit is built from the code defaults.
 *   npx tsx --tsconfig tsconfig.worker.json scripts/render-style-samples.ts [polar|homestory] [photo.jpg,…]
 */
import { mkdir, writeFile, readFile } from "node:fs/promises";
import sharp from "sharp";
import { buildLayers, renderLayer, toStoryJpeg } from "../src/lib/content/carousel/render";
import { STYLE_PACK_DEFAULTS, packPaletteList } from "../src/lib/content/style-pack";
import { DEFAULT_BRAND, HOMESTORY_BRAND } from "../src/lib/brand-defaults";
import type { Kit } from "../src/lib/content/carousel/brand";
import type { CarouselComposition } from "../src/lib/content-core";

type Biz = "polar" | "homestory";
const COPY: Record<Biz, Array<{ role: string; headline: string; body: string; kicker?: string; cta?: string; accent?: string; photo?: boolean; strategy?: string }>> = {
  polar: [
    { role: "hook", headline: "Ko tas patiesībā dara?", body: "", kicker: "Ice talk", photo: true, strategy: "generated-context" },
    { role: "benefit", headline: "Auksts ūdens pēc treniņa", kicker: "no 1. septembra", body: "Treneris vada pirmās 30 sekundes: garš izelpas vilciens, pleci uz leju. Aukstums kļūst par sajūtu." },
    { role: "use-case", headline: "Ko ņemt līdzi", body: "Dvieli un čības\nPeldkostīmu vai šortus\nŪdeni un 15 minūtes tējai" },
    { role: "objection", headline: "«Pēc vannas diena jūtas citādi»", kicker: "Day of cold", body: "Tā saka tie, kas nāk no rīta." },
    { role: "cta", headline: "P.–Sv. 8:00 – 20:00", body: "Piņķi, 15 minūtes no Rīgas centra.", cta: "Pieraksties", photo: true, strategy: "generated-context" },
  ],
  homestory: [
    { role: "hook", headline: "Свет, который хочется оставить", body: "", photo: true, strategy: "generated-context" },
    { role: "problem", headline: "Окно в пол и прямое солнце", kicker: "Задача", body: "Клиентка хотела мягкий свет днём и полную темноту вечером, без тяжёлых штор в маленькой спальне." },
    { role: "benefit", headline: "Что мы предложили", kicker: "Решение", body: "Лён двойного плетения\nБлэкаут-подкладка на отдельном карнизе\nСкрытое потолочное крепление" },
    { role: "objection", headline: "«Комната стала выше и тише»", kicker: "Отзыв", body: "Анна, Межапаркс" },
    { role: "cta", headline: "Подберём ткань у вас дома", body: "Привезём образцы и замерим окна.", cta: "Записаться на консультацию" },
  ],
};

async function fakePhoto(biz: Biz) {
  const [a, b, c] = biz === "polar" ? ["#9ED8F2", "#3A7CA5", "#0B2238"] : ["#F6EBDD", "#C9B49A", "#5B4A3A"];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1500"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="0.5" stop-color="${b}"/><stop offset="1" stop-color="${c}"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/><circle cx="820" cy="420" r="260" fill="#FFFFFF" opacity="0.3"/><rect x="120" y="900" width="960" height="420" rx="40" fill="${c}" opacity="0.5"/></svg>`;
  return sharp(Buffer.from(svg)).jpeg().toBuffer();
}

function kitOf(biz: Biz): Kit {
  const b = biz === "polar" ? DEFAULT_BRAND : HOMESTORY_BRAND, style = STYLE_PACK_DEFAULTS[biz];
  return {
    business: biz, name: b.name, handle: b.handle, address: b.address, websiteUrl: b.websiteUrl, bookingUrl: b.bookingUrl, locale: "ru", palette: packPaletteList(style), colors: b.colors,
    logoAssetId: null, tone: b.tone, rules: [], forbiddenClaims: b.forbiddenClaims, about: "", typography: {}, nicheKeywords: [], trendGeo: "LV", competitors: [], ctas: b.ctas,
    hashtags: b.hashtags, shareDesign: false, defaultLanguages: b.defaultLanguages, style, styleCustomized: false, styleOwnerSections: [], aiNotes: "", carouselDesign: { mode: "style" },
  };
}

async function run(biz: Biz, photos: Buffer[]) {
  const copy = COPY[biz];
  const composition = {
    version: 1, language: "ru", artDirection: "sample", humanReviewRequired: true,
    slides: copy.map((c, i) => ({ number: i + 1, role: c.role, copy: { headline: c.headline, body: c.body, ...(c.kicker ? { kicker: c.kicker } : {}), ...(c.cta ? { cta: c.cta } : {}), ...(c.accent ? { accent: c.accent } : {}) }, visual: { strategy: c.strategy ?? "typographic", prompt: "sample", ...(c.strategy === "generated-context" ? { depictsExactProduct: false } : {}) }, claimsToReview: [] })),
  } as unknown as CarouselComposition;
  const kit = kitOf(biz);
  const backgrounds = copy.map((c) => ({ assetId: c.photo ? "00000000-0000-0000-0000-000000000000" : null, origin: (c.photo ? "ai" : null) as "ai" | null }));
  const layers = buildLayers({ composition, kit, preset: "auto", evidence: [], backgrounds });
  const dir = `.samples/${biz}`;
  await mkdir(dir, { recursive: true });
  let k = 0;
  for (const l of layers) {
    const photo = l.backgroundAssetId ? photos[k++ % photos.length] : undefined;
    const png = await renderLayer({ ...l, backgroundAssetId: null }, { backgroundBuffer: photo });
    await writeFile(`${dir}/slide-${l.slide}.png`, png);
    if (l.slide === 1) await writeFile(`${dir}/story-1.jpg`, await toStoryJpeg(png, kit.style.story));
    console.log(biz, l.slide, l.note ?? "", l.overflow ? "OVERFLOW" : "");
  }
}

async function main() {
  const only = process.argv[2] as Biz | undefined;
  const files = process.argv[3]?.split(",").filter(Boolean) ?? [];
  for (const biz of (only ? [only] : ["polar", "homestory"]) as Biz[]) {
    const photos = files.length ? await Promise.all(files.map((f) => readFile(f))) : [await fakePhoto(biz)];
    await run(biz, photos);
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
