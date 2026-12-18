/**
 * Context words of the calculation formulas («Правила расчёта», owner 16.12): besides the sizes of a row (высота, ширина, сборка…,
 * formula.ts REF_WORDS) a formula of the registry reads what the code knows about the item — the roll width, the drops, the seams,
 * the kind of fabric, the supplier's numbers. Canonical word = RU with «_» (a space works too: «ширина рулона»), LV word, other
 * spellings. Pure: browser and server. Booleans are 1 / 0 («если(бархат; …; …)»).
 */
export const CTX_WORDS = {
  rw: { ru: "ширина_рулона", lv: "ruļļa_platums", alias: ["ширина_ткани", "auduma_platums"] },
  a: { ru: "припуск", lv: "piešuve", alias: [] },
  d: { ru: "припуск_полотна", lv: "garuma_piešuve", alias: [] },
  top: { ru: "запас_сверху", lv: "augšas_rezerve", alias: [] },
  hem: { ru: "подгиб", lv: "apmale", alias: ["двойной_подгиб"] },
  drops: { ru: "отрезы", lv: "griezumi", alias: ["отрезов", "полотнища", "drops"] },
  tol: { ru: "допуск", lv: "pielaide", alias: [] },
  e: { ru: "запас_ленты", lv: "lentes_rezerve", alias: [] },
  edges: { ru: "швы", lv: "šuves", alias: ["швов", "боковые_швы"] },
  p: { ru: "проходы", lv: "gājieni", alias: ["проходов", "горизонтальные_швы"] },
  tp: { ru: "проходы_ленты", lv: "lentes_gājieni", alias: [] },
  hp: { ru: "проходы_подгиба", lv: "apmales_gājieni", alias: [] },
  p0: { ru: "проходы_обычно", lv: "gājieni_parasti", alias: [] },
  lined: { ru: "подкладка", lv: "odere", alias: ["с_подкладкой"] },
  byA: { ru: "по_ткани", lv: "pēc_auduma", alias: [] },
  hcut: { ru: "крой_по_высоте", lv: "griezums_garumā", alias: [] },
  tulle: { ru: "тюль", lv: "tills", alias: [] },
  velvet: { ru: "бархат", lv: "samts", alias: [] },
  blackout: { ru: "блэкаут", lv: "blekauts", alias: ["блекаут"] },
  ceilA: { ru: "округлять_ткань", lv: "noapaļot_audumu", alias: [] },
  hpm: { ru: "крючков_на_метр", lv: "āķi_uz_metru", alias: [] },
  step: { ru: "шаг", lv: "solis", alias: [] },
  pieces: { ru: "куски", lv: "gabali", alias: ["кусков"] },
  blinds: { ru: "изделия", lv: "izstrādājumi", alias: ["изделий"] },
  s3: { ru: "три_стороны", lv: "trīs_malas", alias: [] },
  per: { ru: "периметр", lv: "perimetrs", alias: [] },
  vert: { ru: "по_бокам", lv: "sānos", alias: [] },
  bottom: { ru: "низ", lv: "apakša", alias: [] },
  sm: { ru: "швы_ленты", lv: "lentes_šuves", alias: [] },
  cell: { ru: "ячейка", lv: "šūna", alias: [] },
  mk: { ru: "наценка", lv: "uzcenojums", alias: [] },
  area: { ru: "площадь", lv: "laukums", alias: [] },
  pm2: { ru: "цена_м2", lv: "cena_m2", alias: [] },
  minp: { ru: "минимум", lv: "minimums", alias: [] },
  rows: { ru: "ряды", lv: "rindas", alias: ["рядов"] },
  bpm: { ru: "кронштейнов_на_метр", lv: "kronšteini_uz_metru", alias: [] },
  curtains: { ru: "шторы", lv: "aizkari", alias: ["штор"] },
  rail: { ru: "рельс", lv: "sliede", alias: ["метры_рельса"] },
  prm: { ru: "цена_метра", lv: "metra_cena", alias: [] },
  cw: { ru: "ширина_штор", lv: "aizkaru_platums", alias: [] },
  ex: { ru: "существующий_карниз", lv: "esošā_karnīze", alias: [] },
  pex: { ru: "цена_существующий", lv: "esošās_cena", alias: [] },
  pb: { ru: "цена_изделия", lv: "izstrādājuma_cena", alias: [] },
  add: { ru: "добавка", lv: "piemaksa", alias: [] },
  zone: { ru: "цена_зоны", lv: "zonas_cena", alias: [] },
  base: { ru: "база", lv: "bāze", alias: [] },
  kh: { ru: "коэф_высоты", lv: "augstuma_koef", alias: [] },
  km: { ru: "коэф_ткани", lv: "auduma_koef", alias: [] },
  hasTape: { ru: "с_лентой", lv: "ar_lenti", alias: [] },
  hasHooks: { ru: "с_крючками", lv: "ar_āķiem", alias: [] },
  radd: { ru: "добавка_римской", lv: "romiešu_piemaksa", alias: [] },
  pmb: { ru: "монтаж_основа", lv: "montāžas_bāze", alias: [] },
  pur: { ru: "закупка", lv: "iepirkums", alias: [] },
  // the price list of a supplier (0063): a roll / a cut in the supplier's price list, and the supplier's coefficient
  roll: { ru: "цена_рулона", lv: "ruļļa_cena", alias: ["рулон"] },
  cut: { ru: "цена_среза", lv: "griezuma_cena", alias: ["срез"] },
  coef: { ru: "коэффициент", lv: "koeficients", alias: ["коэф"] },
  vat: { ru: "ндс", lv: "pvn", alias: [] },
  disc: { ru: "скидка", lv: "atlaide", alias: [] },
  list: { ru: "прайс", lv: "cenrādis", alias: [] },
  // combined curtain (owner 16.12, №439): main fabric down to the join, the bottom band of another fabric
  join: { ru: "стык", lv: "salaidums", alias: ["высота_стыка", "salaiduma_augstums"] },
  flat: { ru: "плоская_ширина", lv: "plakanais_platums", alias: ["ширина_полотна"] },
  deco: { ru: "с_декором", lv: "ar_dekoru", alias: ["с_бахромой"] },
  // a patterned fabric has a repeat (owner 16.12): +0.50 once to that fabric's metres
  pat: { ru: "с_рисунком", lv: "ar_rakstu", alias: ["с_раппортом"] },
} as const satisfies Record<string, { ru: string; lv: string; alias: readonly string[] }>;
export type CtxKey = keyof typeof CTX_WORDS;
export const CTX_KEYS = Object.keys(CTX_WORDS) as CtxKey[];

const fold = (w: string) => w.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/ё/g, "е").replace(/\s+/g, "_");
const INDEX = new Map<string, CtxKey>();
for (const k of CTX_KEYS) for (const w of [CTX_WORDS[k].ru, CTX_WORDS[k].lv, ...CTX_WORDS[k].alias]) INDEX.set(fold(w), k);

/** The context key a word names («ширина_рулона», «ruļļa_platums», «ширина рулона» after phraseWords), or null. */
export function ctxOf(word: string): CtxKey | null {
  return INDEX.get(fold(word)) ?? null;
}

/** Multi-word names typed with spaces («ширина рулона») → their «_» form, so the tokenizer reads one word. */
const PHRASES = [...new Set(CTX_KEYS.flatMap((k) => [CTX_WORDS[k].ru, CTX_WORDS[k].lv, ...CTX_WORDS[k].alias]).filter((w) => w.includes("_")))]
  .sort((a, b) => b.length - a.length)
  .map((w) => ({ re: new RegExp(`(?<![\\p{L}_])${w.split("_").map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+")}(?![\\p{L}_])`, "giu"), to: w }));
export function phraseWords(src: string): string {
  let s = src;
  for (const p of PHRASES) if (/\s/.test(s)) s = s.replace(p.re, p.to);
  return s;
}

/** Every context word (RU and LV), for the «closest word» hint of a typo. */
export const CTX_ALL_WORDS: { word: string; key: CtxKey; lv: boolean }[] = CTX_KEYS.flatMap((k) => [{ word: CTX_WORDS[k].ru, key: k, lv: false }, { word: CTX_WORDS[k].lv, key: k, lv: true }]);
