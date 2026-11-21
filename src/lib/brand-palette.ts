/**
 * Цвета брендов в панели (03-spec §6.1, вопрос Q1). Чистый модуль: таблица палитр, контраст, CSS-переопределение.
 *
 *   «Как сейчас» (`current`, по умолчанию): ничего не добавляется, панель выглядит как раньше.
 *   «Предложение» (`proposal`): меняются только цвета бренда (`--brand`, `--home`, `--home-soft`): HomeStory «орех» вместо зелёного.
 *   Статусы (ok / warn / bad), чернила (`--accent`), фон и текст не затрагиваются никогда.
 *
 * Правило Q1 (§6.1): тон бренда отстоит от `ok`/`warn`/`bad` больше чем на 25° по кругу цветов или его насыщенность < 25 %,
 * контраст текста бренда на белом и на его `soft` не меньше 4.5.
 */
export const PALETTE_MODES = ["current", "proposal"] as const;
export type PaletteMode = (typeof PALETTE_MODES)[number];
export const DEFAULT_PALETTE: PaletteMode = "current";

export type BrandKey = "polar" | "homestory";
export type BrandColor = { brand: string; soft: string };

export const PALETTES: Record<PaletteMode, Record<BrandKey, BrandColor>> = {
  current: { polar: { brand: "#1E6FD9", soft: "#E6F0FC" }, homestory: { brand: "#3D6B52", soft: "#E6EFE9" } },
  proposal: { polar: { brand: "#1E6FD9", soft: "#E6F0FC" }, homestory: { brand: "#6E5A4B", soft: "#F3EEE8" } },
};

/** Статусные цвета панели (§6.1): бренд от них должен отличаться. */
export const STATUS_HEX = { ok: "#2E8B6A", warn: "#B87C12", bad: "#C8473B" } as const;

export const normalizePalette = (v: unknown): PaletteMode => (v === "proposal" ? "proposal" : "current");

export function rgbOf(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`Не цвет: ${hex}`);
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
/** «30 111 217»: так цвет лежит в CSS-переменных панели (`rgb(var(--brand) / …)`). */
export const triplet = (hex: string) => rgbOf(hex).join(" ");

const lin = (c: number) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
export function luminance(hex: string): number {
  const [r, g, b] = rgbOf(hex);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}
/** Контраст WCAG: от 1 до 21. */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
}

export function hueSat(hex: string): { hue: number; sat: number } {
  const [r, g, b] = rgbOf(hex).map((c) => c / 255) as [number, number, number];
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  const l = (max + min) / 2;
  const sat = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d !== 0) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { hue: (h * 60 + 360) % 360, sat };
}
export const hueDistance = (a: number, b: number) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

export type PaletteCheck = { business: BrandKey; text: number; onSoft: number; hueFromStatus: number; sat: number; ok: boolean; problems: string[] };

/** Проверка палитры по правилу §6.1. */
export function checkPalette(mode: PaletteMode): PaletteCheck[] {
  return (Object.keys(PALETTES[mode]) as BrandKey[]).map((business) => {
    const c = PALETTES[mode][business];
    const { hue, sat } = hueSat(c.brand);
    const hueFromStatus = Math.min(...Object.values(STATUS_HEX).map((s) => hueDistance(hue, hueSat(s).hue)));
    const text = contrast(c.brand, "#FFFFFF"), onSoft = contrast(c.brand, c.soft);
    const problems: string[] = [];
    if (text < 4.5) problems.push("text");
    if (onSoft < 4.5) problems.push("onSoft");
    if (!(hueFromStatus > 25 || sat < 0.25)) problems.push("status");
    return { business, text: +text.toFixed(2), onSoft: +onSoft.toFixed(2), hueFromStatus: Math.round(hueFromStatus), sat: +sat.toFixed(2), ok: problems.length === 0, problems };
  });
}

/** Переменные, которые вправе менять палитра. Всё остальное (`--accent`, статусы, фон) — никогда. */
export const BRAND_VARS = ["--brand", "--home", "--home-soft", "--polar", "--polar-soft"] as const;

/** Значения переменных бренда по умолчанию (`:root` в `globals.css`; тест сверяет с `current`). */
export function rootVars(mode: PaletteMode): Record<string, string> {
  const p = PALETTES[mode];
  return { "--home": triplet(p.homestory.brand), "--home-soft": triplet(p.homestory.soft), "--polar": triplet(p.polar.brand), "--polar-soft": triplet(p.polar.soft) };
}

/**
 * CSS-переопределение для режима. «Как сейчас» — пустая строка: страница не меняется ни на байт.
 * «Предложение» — только отличия от текущей палитры, поэтому Polar (тот же синий) не трогается.
 */
export function paletteCss(mode: PaletteMode): string {
  if (mode === "current") return "";
  const base = PALETTES.current, next = PALETTES[mode];
  const root: string[] = [], rules: string[] = [];
  for (const b of ["polar", "homestory"] as const) {
    const key = b === "polar" ? "polar" : "home";
    if (next[b].brand !== base[b].brand) {
      root.push(`--${key}:${triplet(next[b].brand)}`);
      rules.push(`[data-palette="${mode}"] [data-biz="${b}"],[data-palette="${mode}"] .rail-${b}{--brand:${triplet(next[b].brand)}}`);
    }
    if (next[b].soft !== base[b].soft) root.push(`--${key}-soft:${triplet(next[b].soft)}`);
  }
  return [root.length ? `[data-palette="${mode}"]{${root.join(";")}}` : "", ...rules].filter(Boolean).join("\n");
}
