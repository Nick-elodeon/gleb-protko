/**
 * Visual QA of the carousel designs (DNA archetypes and templates) in a brand's colours and fonts: renders a sample carousel
 * per look to `<out>/<brand>-<look>-<n>.png`. No DB, no model: the kit is built from the code defaults plus the given colours.
 *   npx tsx scripts/render-design-samples.ts [out-dir] [brand:look,…]
 *   looks: an archetype (masthead, ledger, giant-numeral…), a template (editorial, steps, aurora…), `auto` or `reroll-<n>`.
 */
import { mkdir, writeFile } from "node:fs/promises";
import sharp from "sharp";
import { buildLayers, renderLayer } from "../src/lib/content/carousel/render";
import { STYLE_PACK_DEFAULTS, type StylePack } from "../src/lib/content/style-pack";
import { DEFAULT_BRAND, HOMESTORY_BRAND } from "../src/lib/brand-defaults";
import type { Kit } from "../src/lib/content/carousel/brand";
import type { CarouselComposition } from "../src/lib/content-core";
import { autoBrandOf, brandDna, packTags, withBrandType, PICKABLE_TEMPLATES, type DesignBrand, type PostDesign } from "../src/lib/content/carousel/design";
import { generateDna } from "../src/lib/content-core/carousel-design/dna/generate";
import { ARCHETYPES, type Archetype } from "../src/lib/content-core/carousel-design/dna/types";

type Biz = "polar" | "homestory";
/** Colours and fonts as given for the samples (HomeStory graphite / rust / gold; Polar navy / steel / ice), Oswald + Inter. */
const PALETTE: Record<Biz, string[]> = { homestory: ["#0D0F10", "#81361E", "#C8955A"], polar: ["#103159", "#4782A1", "#EDEDEF"] };
const COPY: Record<Biz, Array<{ role: string; headline: string; body: string; kicker?: string; cta?: string; accent?: string; photo?: boolean }>> = {
  homestory: [
    { role: "hook", headline: "Шторы, которые держат тепло", body: "", kicker: "HomeStory", accent: "тепло", photo: true },
    { role: "problem", headline: "3 ошибки при выборе штор", body: "Короткая ткань, тонкая подкладка и карниз без запаса: тепло уходит через окно.", accent: "ошибки" },
    { role: "benefit", headline: "Что мы предлагаем", body: "Лён двойного плетения\nБлэкаут-подкладка\nСкрытое потолочное крепление", kicker: "Решение" },
    { role: "proof", headline: "Замер и образцы у вас дома", body: "Дизайнер привезёт ткани и посчитает всё за один визит.", photo: true },
    { role: "cta", headline: "Запишитесь на консультацию", body: "Шоурум на Brīvības 148A, Рига.", cta: "Записаться" },
  ],
  polar: [
    { role: "hook", headline: "Auksts ūdens pēc treniņa", body: "", kicker: "Ice talk", accent: "Auksts", photo: true },
    { role: "benefit", headline: "3 minūtes 4 °C ūdenī", body: "Treneris vada pirmās 30 sekundes: garš izelpas vilciens, pleci uz leju.", accent: "minūtes" },
    { role: "use-case", headline: "Ko ņemt līdzi", body: "Dvieli un čības\nPeldkostīmu vai šortus\nŪdeni tējai" },
    { role: "proof", headline: "Pirts un ledus vanna vienā vietā", body: "Piņķi, 15 minūtes no Rīgas centra.", photo: true },
    { role: "cta", headline: "Pieraksties uz pirmo reizi", body: "P.–Sv. 8:00–20:00", cta: "Pieraksties" },
  ],
};

async function fakePhoto(biz: Biz, n: number) {
  const [a, b, c] = biz === "polar" ? ["#CFE7F5", "#5E93B5", "#0B2238"] : ["#E9D8C2", "#9C7B5C", "#2A211A"];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="1750"><defs><linearGradient id="g" x1="0" y1="0" x2="${n % 2}" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="0.55" stop-color="${b}"/><stop offset="1" stop-color="${c}"/></linearGradient><radialGradient id="r"><stop offset="0" stop-color="#FFFFFF" stop-opacity=".7"/><stop offset="1" stop-color="#FFFFFF" stop-opacity="0"/></radialGradient></defs><rect width="100%" height="100%" fill="url(#g)"/><circle cx="${900 - n * 300}" cy="520" r="420" fill="url(#r)"/><rect x="${160 + n * 80}" y="760" width="520" height="820" rx="12" fill="${c}" opacity="0.55"/><rect x="${720 - n * 60}" y="980" width="460" height="600" rx="12" fill="${b}" opacity="0.7"/></svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 92 }).toBuffer();
}

function kitOf(biz: Biz): Kit {
  const b = biz === "polar" ? DEFAULT_BRAND : HOMESTORY_BRAND;
  const style: StylePack = { ...STYLE_PACK_DEFAULTS[biz], fonts: { heading: "Oswald", body: "Inter" }, carousel: { ...STYLE_PACK_DEFAULTS[biz].carousel, caps: true } };
  return {
    business: biz, name: b.name, handle: b.handle, address: b.address, websiteUrl: b.websiteUrl, bookingUrl: b.bookingUrl, locale: "ru", palette: PALETTE[biz], colors: b.colors,
    logoAssetId: null, tone: b.tone, rules: [], forbiddenClaims: b.forbiddenClaims, about: "", typography: {}, nicheKeywords: [], trendGeo: "LV", competitors: [], ctas: b.ctas,
    hashtags: b.hashtags, shareDesign: false, defaultLanguages: b.defaultLanguages, style, styleCustomized: false, styleOwnerSections: [], aiNotes: "", carouselDesign: { mode: "unique", reroll: 0 },
  };
}
const designBrand = (k: Kit): DesignBrand => ({ business: k.business, name: k.name, palette: k.palette, style: k.style, hasLogo: false, websiteUrl: k.websiteUrl });

function designFor(biz: Biz, look: string): PostDesign {
  const kit = kitOf(biz), other = kitOf(biz === "polar" ? "homestory" : "polar");
  if ((PICKABLE_TEMPLATES as string[]).includes(look)) return { mode: "template", template: look as PostDesign & { mode: "template" } extends { template: infer T } ? T : never };
  if (look === "auto") return { mode: "unique", reroll: 0, dna: brandDna(designBrand(kit), 0, designBrand(other)) };
  if (look.startsWith("reroll-")) { const n = Number(look.slice(7)); return { mode: "unique", reroll: n, dna: brandDna(designBrand(kit), n, designBrand(other)) }; }
  if ((ARCHETYPES as readonly string[]).includes(look)) {
    const dna = withBrandType(generateDna(autoBrandOf(designBrand(kit)), { tags: packTags(kit.style), archetypes: [look as Archetype] }), kit.style);
    return { mode: "unique", reroll: 0, dna };
  }
  throw new Error(`unknown look ${look}`);
}

async function run(out: string, biz: Biz, look: string) {
  const copy = COPY[biz];
  const composition = {
    version: 1, language: biz === "polar" ? "lv" : "ru", artDirection: "sample", humanReviewRequired: true,
    slides: copy.map((c, i) => ({ number: i + 1, role: c.role, copy: { headline: c.headline, body: c.body, ...(c.kicker ? { kicker: c.kicker } : {}), ...(c.cta ? { cta: c.cta } : {}), ...(c.accent ? { accent: c.accent } : {}) }, visual: { strategy: c.photo ? "generated-context" : "typographic", prompt: "sample", ...(c.photo ? { depictsExactProduct: false } : {}) }, claimsToReview: [] })),
  } as unknown as CarouselComposition;
  const kit = kitOf(biz);
  const design = designFor(biz, look);
  const backgrounds = copy.map((c) => ({ assetId: c.photo ? "00000000-0000-0000-0000-000000000000" : null, origin: (c.photo ? "ai" : null) as "ai" | null }));
  const layers = buildLayers({ composition, kit, preset: "auto", evidence: [], backgrounds, design });
  await mkdir(out, { recursive: true });
  for (const l of layers) {
    const photo = l.backgroundAssetId ? await fakePhoto(biz, l.slide) : undefined;
    const png = await renderLayer({ ...l, backgroundAssetId: null }, { backgroundBuffer: photo });
    await writeFile(`${out}/${biz}-${look}-${l.slide}.png`, png);
    const arch = design.mode === "unique" ? design.dna.composition.archetype : design.mode;
    console.log(biz, look, arch, l.slide, JSON.stringify(l.qa ?? {}), l.note ?? "", l.overflow ? "OVERFLOW" : "");
  }
}

async function main() {
  const out = process.argv[2] ?? "/tmp/sa-dna-samples";
  const list = (process.argv[3] ?? "homestory:masthead,polar:ledger,homestory:giant-numeral,polar:auto").split(",");
  for (const item of list) { const [biz, look] = item.split(":") as [Biz, string]; await run(out, biz, look); }
}
main().catch((e) => { console.error(e); process.exit(1); });
