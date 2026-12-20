/**
 * Brand kit and knowledge of a business (package B, SOCIAL-ASSIST-PORT F17, rows 55–59).
 * Source of truth stays in `brand` (tone, forbidden claims, CTAs, hashtags, slots — wave 2) plus the wave 5 columns;
 * the 1–8 colour palette lives in `brand.kit_assets.palette`, the pre-made tone lines in the presets below.
 * Reads the two rows `brand.id = 1 (polar) / 2 (homestory)`; nothing here sends data to a model except `kitForPrompt`
 * (C0/C1: names, colours, tone, rules, the owner's own description).
 */
import { and, count, eq, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/lib/db";
import type { Brand, Business } from "@/lib/db/schema";
import { DEFAULT_BRAND, HOMESTORY_BRAND } from "@/lib/brand-defaults";
import { withTx, mutate, diff, type Actor } from "@/lib/mutate";
import { UserError } from "@/lib/crm/errors";
import { textHasSpecialCategory } from "@/lib/ai/classes";
import { resolveStylePack, packPaletteList, stylePackOverrides, deepMerge, StylePackSchema, STYLE_PACK_VERSION, type StylePack } from "@/lib/content/style-pack";
import { learnStateOf, appliedLearned } from "@/lib/content/style-learn";
import { brandDesignOf, savedStylesOf, styleTextOf, type BrandDesign, type SavedStyle } from "./design";

export const brandRowId = (b: Business) => (b === "homestory" ? 2 : 1);
export const BUSINESSES: Business[] = ["polar", "homestory"];

export async function loadBrand(business: Business): Promise<Brand> {
  const id = brandRowId(business);
  const [row] = await db().select().from(schema.brand).where(eq(schema.brand.id, id));
  if (row) return row;
  const [created] = await db().insert(schema.brand).values(business === "homestory" ? HOMESTORY_BRAND : DEFAULT_BRAND).onConflictDoNothing().returning();
  return created ?? (await db().select().from(schema.brand).where(eq(schema.brand.id, id)))[0];
}

type Text3 = { ru: string; lv: string; en: string };
/** One-click tone starting points («Тон не тот?», row 43). The text is written into the field and stays editable. */
export const TONE_PRESETS: Array<{ id: string; label: Text3; text: Text3 }> = [
  { id: "friendly", label: { ru: "Дружелюбно", lv: "Draudzīgi", en: "Friendly" },
    text: { ru: "Тёплый и понятный тон. Объясняем простыми словами, без жаргона и восклицательных знаков. Не обещаем того, чего нет в запросе.", lv: "Silts un saprotams tonis. Skaidrojam vienkārši, bez žargona un izsaukuma zīmēm. Nesolām to, kā nav pieprasījumā.", en: "A warm, clear tone. We explain in simple words, without jargon or exclamation marks. We promise nothing that is not in the request." } },
  { id: "expert", label: { ru: "Экспертно", lv: "Eksperta tonis", en: "Expert" },
    text: { ru: "Спокойный экспертный тон: коротко и по делу, конкретика вместо эпитетов. Без давления и громких обещаний.", lv: "Mierīgs ekspertu tonis: īsi un pa lietu, konkrēti fakti bez epitetiem. Bez spiediena un skaļiem solījumiem.", en: "A calm, expert tone: short and to the point, specifics instead of adjectives. No pressure, no big promises." } },
  { id: "lively", label: { ru: "Живо", lv: "Dzīvīgi", en: "Lively" },
    text: { ru: "Живой тон с лёгким юмором. Короткие фразы, без сарказма и давления. Факты и цены только из запроса.", lv: "Dzīvīgs tonis ar vieglu humoru. Īsi teikumi, bez sarkasma un spiediena. Fakti un cenas tikai no pieprasījuma.", en: "A lively tone with light humour. Short sentences, no sarcasm or pressure. Facts and prices only from the request." } },
  { id: "premium", label: { ru: "Премиально", lv: "Premium", en: "Premium" },
    text: { ru: "Сдержанный премиальный тон: минимум слов, спокойная уверенность, без восклицаний и скидочной лексики.", lv: "Atturīgs premium tonis: maz vārdu, mierīga pārliecība, bez izsaukumiem un atlaižu leksikas.", en: "A restrained premium tone: few words, calm confidence, no exclamations and no discount language." } },
];

const HEX = /^#[\da-f]{6}$/iu;
export const isHex = (v: unknown): v is string => typeof v === "string" && HEX.test(v);

/**
 * The 1–8 brand colours in surface-first order for `resolveSlideTheme`: the owner's kit palette, else the brand style pack's
 * colours (when a pack is given), else bg, accent, ice, muted, ink.
 */
export function kitPalette(b: Pick<Brand, "colors" | "kitAssets">, pack?: StylePack): string[] {
  const own = (b.kitAssets as { palette?: unknown }).palette;
  if (Array.isArray(own)) { const ok = own.filter(isHex).slice(0, 8).map((c) => c.toUpperCase()); if (ok.length) return ok; }
  if (pack) return packPaletteList(pack);
  const c = b.colors;
  return [c.bg, c.accent, c.ice, c.muted, c.ink].filter(isHex).map((x) => x.toUpperCase());
}

export const kitRulesOf = (b: Pick<Brand, "kitRules">) => b.kitRules.split(/\r?\n/u).map((l) => l.trim()).filter(Boolean);
export const forbiddenOf = (b: Pick<Brand, "forbiddenClaims">) => b.forbiddenClaims.split(/[\n;]+/u).map((l) => l.trim()).filter(Boolean);

export type Kit = {
  business: Business; name: string; handle: string; address: string; websiteUrl: string | null; bookingUrl: string; locale: "lv" | "ru" | "en";
  palette: string[]; colors: Brand["colors"]; logoAssetId: string | null; tone: string; rules: string[]; forbiddenClaims: string; about: string;
  typography: Record<string, unknown>; nicheKeywords: string[]; trendGeo: string; competitors: string[]; ctas: Brand["ctas"]; hashtags: string[]; shareDesign: boolean;
  defaultLanguages: Brand["defaultLanguages"];
  /** Brand style pack in force (code default + the owner's overrides in `kit_assets.stylePack`). */
  style: StylePack;
  /** True when the owner changed the pack (overrides are stored). */
  styleCustomized: boolean;
  /** Top-level sections of the pack the owner edited (learning never overwrites them). */
  styleOwnerSections: string[];
  /** «Правки для ИИ» (owner's free text). */
  aiNotes: string;
  /** Default carousel look of the brand (`kit_assets.carouselDesign`; «Авто» and new carousels). */
  carouselDesign: BrandDesign;
  /** «Мои стили» (`kit_assets.carouselStyles`) and the style description (`kit_assets.carouselStyleText`) of the «Дизайн» gallery. */
  carouselStyles?: SavedStyle[];
  carouselStyleText?: string;
};

/** The learned pack in force (base of the style pack), if any. */
export const learnedBaseOf = (b: Pick<Brand, "kitAssets">) => appliedLearned(learnStateOf(b.kitAssets))?.pack ?? null;
/** Style pack in force: code default ← learned from Instagram (applied version) ← the owner's own edits. */
export const stylePackOf = (business: Business, b: Pick<Brand, "kitAssets">) => resolveStylePack(business, (b.kitAssets as { stylePack?: unknown }).stylePack, learnedBaseOf(b));
/** «Правки для ИИ»: the owner's standing corrections, in every generation prompt and in the style learning. */
export const aiNotesOf = (b: Pick<Brand, "kitAssets">) => { const v = (b.kitAssets as { aiNotes?: unknown }).aiNotes; return typeof v === "string" ? v : ""; };

export async function getKit(business: Business): Promise<Kit> {
  const b = await loadBrand(business);
  const locale = b.locale === "ru" || b.locale === "en" || b.locale === "lv" ? b.locale : (b.defaultLanguages[0] ?? "lv");
  const style = stylePackOf(business, b);
  const stored = (b.kitAssets as { stylePack?: unknown }).stylePack;
  return {
    style, styleCustomized: Boolean(stored && typeof stored === "object" && Object.keys(stylePackOverrides(business, style, learnedBaseOf(b))).length),
    styleOwnerSections: Object.keys(stylePackOverrides(business, style, learnedBaseOf(b))), aiNotes: aiNotesOf(b), carouselDesign: brandDesignOf(b.kitAssets), carouselStyles: savedStylesOf(b.kitAssets), carouselStyleText: styleTextOf(b.kitAssets),
    business, name: b.name, handle: b.handle, address: b.address, websiteUrl: b.websiteUrl, bookingUrl: b.bookingUrl, locale, palette: kitPalette(b, style), colors: b.colors,
    logoAssetId: b.logoAssetId, tone: b.tone, rules: kitRulesOf(b), forbiddenClaims: b.forbiddenClaims, about: b.about, typography: b.typography,
    nicheKeywords: b.nicheKeywords, trendGeo: b.trendGeo, competitors: b.competitors, ctas: b.ctas, hashtags: b.hashtags, shareDesign: b.shareDesign, defaultLanguages: b.defaultLanguages,
  };
}

export const KitPatch = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  handle: z.string().trim().max(60).optional(),
  address: z.string().trim().max(200).optional(),
  websiteUrl: z.string().trim().max(300).nullable().optional(),
  locale: z.enum(["lv", "ru", "en"]).optional(),
  palette: z.array(z.string()).min(1, "Нужен хотя бы один цвет бренда.").max(8, "Не больше 8 цветов.").optional(),
  tone: z.string().trim().min(10, "Опишите тон хотя бы в одном предложении.").max(1500).optional(),
  rules: z.array(z.string().trim().min(1).max(300)).max(40).optional(),
  forbiddenClaims: z.string().trim().max(2000).optional(),
  about: z.string().trim().max(3000).optional(),
  typography: z.record(z.string(), z.unknown()).optional(),
  nicheKeywords: z.array(z.string().trim().min(2).max(60)).max(30).optional(),
  trendGeo: z.string().trim().regex(/^[A-Z]{2}$/u, "Страна — две латинские заглавные буквы, например LV.").optional(),
  competitors: z.array(z.string().trim().min(2).max(120)).max(20).optional(),
  ctas: z.object({ lv: z.string().trim().max(60), ru: z.string().trim().max(60), en: z.string().trim().max(60) }).optional(),
  hashtags: z.array(z.string().trim().max(60)).max(30).optional(),
  logoAssetId: z.string().uuid().nullable().optional(),
  shareDesign: z.boolean().optional(),
  /** Partial override of the brand style pack (merged over the code default; invalid sections are ignored on read). */
  stylePack: z.record(z.string(), z.unknown()).optional(),
  /** «Правки для ИИ». */
  aiNotes: z.string().trim().max(2000).optional(),
}).strict();
export type KitPatchInput = z.infer<typeof KitPatch>;

/** Save a part of the kit. Colours are normalised, the logo must be an image asset, the site must be https. */
export async function saveKit(business: Business, input: unknown, actor: Actor): Promise<Kit> {
  const patch = KitPatch.parse(input);
  const before = await loadBrand(business);
  const set: Partial<Brand> = {};
  if (patch.name !== undefined) set.name = patch.name;
  if (patch.handle !== undefined) set.handle = patch.handle;
  if (patch.address !== undefined) set.address = patch.address;
  if (patch.locale !== undefined) set.locale = patch.locale;
  if (patch.tone !== undefined) set.tone = patch.tone;
  if (patch.forbiddenClaims !== undefined) set.forbiddenClaims = patch.forbiddenClaims;
  if (patch.about !== undefined) set.about = patch.about;
  if (patch.rules !== undefined) set.kitRules = patch.rules.join("\n");
  if (patch.typography !== undefined) set.typography = patch.typography;
  if (patch.nicheKeywords !== undefined) set.nicheKeywords = [...new Set(patch.nicheKeywords)];
  if (patch.trendGeo !== undefined) set.trendGeo = patch.trendGeo;
  if (patch.competitors !== undefined) set.competitors = patch.competitors;
  if (patch.ctas !== undefined) set.ctas = patch.ctas;
  if (patch.hashtags !== undefined) set.hashtags = patch.hashtags.map((h) => (h.startsWith("#") ? h : `#${h}`));
  if (patch.shareDesign !== undefined) set.shareDesign = patch.shareDesign;
  if (patch.websiteUrl !== undefined) {
    if (patch.websiteUrl === null || patch.websiteUrl === "") set.websiteUrl = null;
    else {
      let u: URL;
      try { u = new URL(/^https?:\/\//iu.test(patch.websiteUrl) ? patch.websiteUrl : `https://${patch.websiteUrl}`); } catch { throw new UserError("Адрес сайта не похож на ссылку.", 422); }
      if (u.protocol !== "https:") throw new UserError("Сайт должен открываться по https.", 422);
      set.websiteUrl = u.toString();
    }
  }
  if (patch.stylePack !== undefined) {
    const learned = learnedBaseOf(before);
    // a section that is not valid is refused with its reason (it used to be dropped silently, and the owner's earlier edit of it with it)
    const current = stylePackOf(business, before);
    for (const [k, v] of Object.entries(patch.stylePack)) {
      if (k === "version" || k === "label" || k === "provisional") continue;
      const ok = StylePackSchema.safeParse(deepMerge(current, { [k]: v }));
      if (!ok.success) { const i = ok.error.issues[0]; throw new UserError(`Стиль не сохранён: «${i?.path.join(".") ?? k}» — ${i?.message ?? "недопустимое значение"}.`, 422); }
    }
    const merged = resolveStylePack(business, { ...((before.kitAssets as { stylePack?: Record<string, unknown> }).stylePack ?? {}), ...patch.stylePack }, learned);
    set.kitAssets = { ...before.kitAssets, ...(set.kitAssets ?? {}), stylePack: { ...stylePackOverrides(business, merged, learned), version: STYLE_PACK_VERSION } };
  }
  if (patch.aiNotes !== undefined) set.kitAssets = { ...before.kitAssets, ...(set.kitAssets ?? {}), aiNotes: patch.aiNotes };
  if (patch.palette !== undefined) {
    const colors = patch.palette.map((c) => c.trim());
    const bad = colors.find((c) => !isHex(c));
    if (bad) throw new UserError(`Цвет «${bad}» — не HEX вида #1A2B3C.`, 422);
    const next = [...new Set(colors.map((c) => c.toUpperCase()))];
    // Re-saving the colours shown (the style pack's) is not an owner edit: the palette stays owned by the style pack.
    const shown = kitPalette(before, stylePackOf(business, before));
    if (next.join() !== shown.join()) set.kitAssets = { ...before.kitAssets, ...(set.kitAssets ?? {}), palette: next };
  }
  if (patch.logoAssetId !== undefined) {
    if (patch.logoAssetId) {
      const [a] = await db().select({ kind: schema.assets.kind, mime: schema.assets.mime }).from(schema.assets).where(eq(schema.assets.id, patch.logoAssetId));
      if (!a || a.kind !== "image") throw new UserError("Логотип должен быть картинкой, загруженной в библиотеку.", 422);
    }
    set.logoAssetId = patch.logoAssetId;
  }
  if (!Object.keys(set).length) return getKit(business);
  await withTx(async (tx) => {
    await tx.update(schema.brand).set({ ...set, updatedAt: new Date() }).where(eq(schema.brand.id, brandRowId(business)));
    await mutate(tx, {
      entityType: "brand", entityId: String(brandRowId(business)), actor,
      changes: diff(before as unknown as Record<string, unknown>, { ...before, ...set } as unknown as Record<string, unknown>, Object.keys(set)),
    });
  });
  return getKit(business);
}

/**
 * «Применить стиль бренда»: the brand returns to its style pack — the owner's pack edits and own palette are cleared, so the
 * learned pack (or, without one, the code default) is in force. `learned`: a learned version to put in force, or `null` for the
 * code default; absent keeps the current choice. Tone, rules, «Правки для ИИ», texts and the logo are not touched.
 */
export async function applyBrandStyle(business: Business, actor: Actor, o: { learned?: number | null } = {}): Promise<Kit> {
  const before = await loadBrand(business);
  const state = learnStateOf(before.kitAssets);
  if (typeof o.learned === "number" && !state.versions.some((v) => v.v === o.learned)) throw new UserError("Такой версии изученного стиля нет.", 409);
  const { palette: _p, ...rest } = before.kitAssets as Record<string, unknown>;
  void _p;
  const set: Partial<Brand> = {
    kitAssets: { ...rest, stylePack: { version: STYLE_PACK_VERSION, appliedAt: new Date().toISOString() }, ...(o.learned !== undefined ? { styleLearned: { ...state, applied: o.learned } } : {}) },
  };
  const label = o.learned === null ? "стиль по умолчанию" : `изученный стиль v${o.learned ?? appliedLearned(state)?.v ?? "—"}`;
  await withTx(async (tx) => {
    await tx.update(schema.brand).set({ ...set, updatedAt: new Date() }).where(eq(schema.brand.id, brandRowId(business)));
    await mutate(tx, { entityType: "brand", entityId: String(brandRowId(business)), actor, changes: { стиль: [null, label] } });
  });
  return getKit(business);
}

// ------------------------------------------------------------------ readiness (row 57)

export const READINESS_THRESHOLDS = { colors: 2, rules: 3, aboutChars: 200, catalogItems: 5, catalogPriced: 3, catalogItemsNoSite: 3 } as const;
export type ReadinessKey = "style" | "voice" | "context" | "catalog" | "contacts" | "publishing";
export type ReadinessItem = { key: ReadinessKey; done: boolean; required: boolean; label: string; hint: string };
export type BrandReadiness = { ready: boolean; done: number; required: number; items: ReadinessItem[] };
export type ReadinessInput = { kit: Pick<Kit, "palette" | "logoAssetId" | "tone" | "rules" | "forbiddenClaims" | "about" | "address" | "handle" | "bookingUrl" | "websiteUrl">; catalog: { usable: number; withPrice: number }; publishingConnected: boolean };

const R_TEXT: Record<ReadinessKey, [string, string]> = {
  style: ["Стиль бренда", "Нужны логотип и хотя бы 2 цвета бренда."],
  voice: ["Тон и правила", "Опишите тон и добавьте минимум 3 правила или запрета, например чего никогда не писать."],
  context: ["Что продаём и продвигаем", "Опишите бизнес в 2–3 предложениях (от 200 знаков): что продаёте, что продвигать сейчас, чего избегать."],
  catalog: ["Подтверждённые товары и услуги", "Подтвердите минимум 5 позиций (3, если сайта нет), у 3 из них должна быть цена."],
  contacts: ["Адрес и контакты", "Укажите адрес и контакт (аккаунт или ссылку записи): они идут на последний слайд."],
  publishing: ["Подключённая соцсеть", "Подключите Instagram, чтобы публиковать. Без этого будут только черновики и выгрузка."],
};

/** Pure check «can an AI batch be made for this brand» (no model call). The single studio carousel is never blocked by it. */
export function brandReadiness(input: ReadinessInput): BrandReadiness {
  const { kit, catalog } = input, th = READINESS_THRESHOLDS;
  const hasSite = Boolean(kit.websiteUrl);
  const needItems = hasSite ? th.catalogItems : th.catalogItemsNoSite;
  const checks: Array<[ReadinessKey, boolean, boolean]> = [
    ["style", Boolean(kit.logoAssetId) && kit.palette.length >= th.colors, true],
    ["voice", kit.tone.trim().length >= 40 && kit.rules.length + kit.forbiddenClaims.split(/[\n;.]+/u).filter((s) => s.trim().length > 6).length >= th.rules, true],
    ["context", kit.about.trim().length >= th.aboutChars, true],
    ["catalog", catalog.usable >= needItems && catalog.withPrice >= Math.min(th.catalogPriced, needItems), true],
    ["contacts", Boolean(kit.address.trim()) && Boolean(kit.handle.trim() || kit.bookingUrl.trim()), true],
    ["publishing", input.publishingConnected, false],
  ];
  const items = checks.map(([key, done, required]) => ({ key, done, required, label: R_TEXT[key][0], hint: R_TEXT[key][1] }));
  const req = items.filter((i) => i.required);
  return { ready: req.every((i) => i.done), done: req.filter((i) => i.done).length, required: req.length, items };
}

export async function brandReadinessOf(business: Business): Promise<BrandReadiness> {
  const kit = await getKit(business);
  const [usable] = await db().select({ n: count() }).from(schema.catalogItems).where(and(eq(schema.catalogItems.business, business), eq(schema.catalogItems.status, "active")));
  const [priced] = await db().select({ n: count() }).from(schema.catalogItems).where(and(eq(schema.catalogItems.business, business), eq(schema.catalogItems.status, "active"), isNotNull(schema.catalogItems.priceCents)));
  const [ig] = await db().select({ n: count() }).from(schema.igAccount);
  // The current connections live in social_connections (the legacy ig_account is only the first-wave login).
  const S = schema.socialConnections;
  const [sc] = await db().select({ n: count() }).from(S).where(and(eq(S.business, business), eq(S.channel, "instagram"), eq(S.status, "active")));
  return brandReadiness({ kit, catalog: { usable: usable?.n ?? 0, withPrice: priced?.n ?? 0 }, publishingConnected: (ig?.n ?? 0) + (sc?.n ?? 0) > 0 });
}

/**
 * The gateway sends a run to a person when any text of the context holds health words (privacy R4). A brand's own rules
 * («не давать медицинских советов, для противопоказаний — к врачу») would stop every run, so sentences with such words
 * stay out of the prompt; the GP checks (`gpContentIssues`) still enforce the full rule locally.
 */
export function safeSentences(text: string): string {
  return text.split(/(?<=[.!?;\n])\s+/u).filter((s) => !textHasSpecialCategory(s)).join(" ").trim();
}

/** Every string of a style brief through `safeSentences` (health words stay out of the prompt; the local checks keep the rule). */
export function safeDeep<T>(v: T): T {
  if (typeof v === "string") return safeSentences(v) as T;
  if (Array.isArray(v)) return v.map(safeDeep).filter((x) => x !== "") as T;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, safeDeep(x)])) as T;
  return v;
}

/** What the model may know about the brand: public facts only (C0/C1). */
export function kitForPrompt(k: Kit) {
  return {
    name: k.name, handle: k.handle, website: k.websiteUrl, address: k.address, language: k.locale, colors: k.palette,
    tone: safeSentences(k.tone), rules: k.rules.map(safeSentences).filter(Boolean), forbiddenClaims: safeSentences(k.forbiddenClaims), context: safeSentences(k.about),
    ctas: k.ctas, hashtags: k.hashtags.slice(0, 8),
    ...(k.aiNotes?.trim() ? { ownerCorrections: safeSentences(k.aiNotes) } : {}),
  };
}
