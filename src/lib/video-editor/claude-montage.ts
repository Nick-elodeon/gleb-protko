/**
 * Монтаж через Claude (как в Social Assist; решение владельца 25.11.2026). Браузер отдаёт стоп-кадры и пословную расшифровку,
 * само видео и звук остаются в браузере. Claude (основная модель шлюза, по умолчанию Sonnet) возвращает склейки, положение
 * титров и собственные анимации — React-компоненты, написанные под этот ролик. Код анимаций выполняется только в
 * песочнице-iframe редактора (`public/montage-sandbox`), сервер его лишь переводит из JSX в JS.
 *
 * Кадры идут через гейт ИИ, как в «ИИ-монтаже»: листы кадров хранятся материалами бизнеса, ИИ видит только разрешённые
 * (человек подтвердил, что их можно показывать ИИ), после вызова листы удаляются. Расшифровка речи — недоверенный текст.
 * Задача долгая (минуты): маршрут запускает её в фоне и отдаёт номер, редактор опрашивает статус.
 */
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { transform } from "sucrase";
import { z } from "zod";
import type { Business } from "@/lib/db/schema";
import { askJson, AiUnavailable } from "@/lib/ai";
import { escapeUntrusted } from "@/lib/ai/untrusted";
import { getSetting, setSetting } from "@/lib/settings";
import {
  PLAN_SCHEMA, REVISE_SCHEMA, brandSection, fromRawPlan, scrubClaimPlaques, layoutProblems, duplicateProblems, rhythmProblems, mergeRevision, ownerRules, reviseScope, lockToScope, type ReviseScope,
  type BrandMontageStyle, type ClaudeMontagePlan, type ClaudeWord, type VideoInfo, type RawAnimation, type ClaudeCaptions, type ClaudeCut,
  montageLeadersBlockV1, type MontageLeaderTraits, PLAN_SCHEMA_V2, PLAN_SCHEMA_V3, REVISE_SCHEMA_V2, REVISE_SCHEMA_V3, PLAN_VERSION_V1, PLAN_VERSION_V2, PLAN_VERSION_V3, enforcePunch, fromRawPlanV2, fromRawPlanV3, isV2Plan,
  mergeRevisionV2, mergeRevisionV3, ownerRulesV2, ownerRulesV3, safeZonePx, languageProblems, plaqueLanguageNote, type PlaqueLanguage, type MontageGenre, type PlanVersion, type RawPlanV2, type RawPlanV3, type RawRevisionV2, type RawRevisionV3,
} from "@/lib/montage/claude/plan";
import { applyGenreRules, genreProblems, genreRuleLine } from "@/lib/montage/genre-rules";
import { applyReferenceStyle, referenceNote, type ReferenceSkeleton } from "@/lib/montage/reference-skeleton";
import { PANEL_MEMORY_V1, PANEL_MEMORY_V2 } from "@/lib/montage/claude/memory";
import { stylePackFor } from "./service";
import { montageLeadersEnabled, readMontageLeaderTraits } from "./montage-run";
import { getAsset, assetBuffer } from "@/lib/assets";
import { pngDataUri, rasterizeLogo } from "@/lib/svg-logo";
import { label, storeSheets, dropSheets, type StoredSheets } from "./frames";
import { KEEP_WHOLE_NOTE, withoutCuts } from "./build-rules";

type Block = { type: "text"; text: string } | { type: "image"; source: { type: "base64"; media_type: "image/jpeg"; data: string } };

export const CLAUDE_MONTAGE_AGENT = "video_claude_montage";
/** Cap per call: Claude writes the code of every animation (owner compared on one video: Sonnet ≈ $0.6). */
const MAX_TOKENS = 64_000;
const TIMEOUT_MS = 600_000;

export type Issue = { name: string; problems: string[] };
export type Still = { t: number; jpeg: Buffer };
export type BrandSnapshot = { name: string; colors: string[]; headingFont?: string; bodyFont?: string; voice?: string; rules?: string[]; roles?: Record<string, string>; logoAspect?: number | null; plaque?: { dark: string; light: string; text: string; accent: string } };
export type CaptionBand = { top: number; height: number };
export type CompiledPlan = ClaudeMontagePlan & { compileErrors: { name: string; error: string }[] };

// ------------------------------------------------------------------ code of the animations

/** JSX → plain JS (React.createElement). The result runs only inside the sandboxed iframe. */
export function compileAnimation(code: string): { js?: string; error?: string } {
  try { return { js: transform(code, { transforms: ["jsx"], jsxRuntime: "classic", production: true }).code }; }
  catch (error) { return { error: String(error instanceof Error ? error.message : error).slice(0, 300) }; }
}
export function compilePlan(plan: ClaudeMontagePlan): CompiledPlan {
  const compileErrors: { name: string; error: string }[] = [];
  const animations = plan.animations.map((a) => { const r = compileAnimation(a.code); if (r.error) compileErrors.push({ name: a.name, error: r.error }); return { ...a, js: r.js }; });
  return { ...plan, animations, compileErrors };
}

// ------------------------------------------------------------------ brand and style

export const ClaudeStyleSchema = z.object({
  guide: z.string().max(8000).default(""),
  examples: z.array(z.object({
    name: z.string().trim().min(1).max(80), code: z.string().min(20).max(20_000),
    props: z.record(z.string(), z.unknown()).optional(), approvedAt: z.string().max(40).optional(),
  })).max(24).default([]),
  learnedRules: z.array(z.string().trim().min(3).max(300)).max(40).default([]),
});
export type ClaudeStyle = z.infer<typeof ClaudeStyleSchema>;

export async function claudeStyle(business: Business): Promise<ClaudeStyle> {
  const r = ClaudeStyleSchema.safeParse(await getSetting("video.claudeStyle", business));
  return r.success ? r.data : { guide: "", examples: [], learnedRules: [] };
}
export async function saveClaudeStyle(business: Business, style: unknown): Promise<ClaudeStyle> {
  const data = ClaudeStyleSchema.parse(style);
  await setSetting("video.claudeStyle", data, business);
  return data;
}

/** The brand for the prompt: palette and fonts of the style pack, caption tone, rules and the owner's «Правки для ИИ». */
export async function brandFor(business: Business): Promise<BrandSnapshot> {
  const { brand, pack, aiNotes } = await stylePackFor(business);
  const colors = [...new Set(Object.values(pack.palette).filter((c): c is string => typeof c === "string"))];
  const mb = await montageBrand(business);
  return {
    name: brand.name, colors, headingFont: pack.fonts.heading, bodyFont: pack.fonts.body,
    voice: pack.voice.caption.tone.slice(0, 800),
    rules: [...pack.voice.rules, ...(aiNotes.trim() ? [`Правки владельца: ${aiNotes.trim()}`] : [])].map((r) => r.slice(0, 300)).filter(Boolean).slice(0, 12),
    roles: mb.palette, logoAspect: mb.logoAspect, plaque: pack.video.plaque,
  };
}

// ------------------------------------------------------------------ the brand kit inside the sandbox

/**
 * What every animation gets as `item.brand` in the sandbox: the kit's colours by role, the fonts and the logo (PNG data
 * URI, SVG drawn by resvg). Claude's code takes colours, fonts and the logo from here, so the plaques are in the brand
 * even when Claude does not copy a hex right; `brandProblems` checks the code for colours and fonts outside the kit.
 */
export type MontageBrand = {
  name: string;
  palette: Record<string, string>;
  fonts: { heading: string; body: string };
  logo: string | null;
  /** width / height of the logo */
  logoAspect: number | null;
};

const brandCache = new Map<string, { at: number; key: string; v: MontageBrand }>();

export async function montageBrand(business: Business): Promise<MontageBrand> {
  const { brand, pack } = await stylePackFor(business);
  const key = `${brand.logoAssetId ?? ""}|${JSON.stringify(pack.palette)}|${pack.fonts.heading}|${pack.fonts.body}|${brand.name}`;
  const hit = brandCache.get(business);
  if (hit && hit.key === key && Date.now() - hit.at < 10 * 60_000) return hit.v;
  let logo: string | null = null, logoAspect: number | null = null;
  if (brand.logoAssetId) {
    try {
      const a = await getAsset(brand.logoAssetId);
      if (a) {
        const png = await rasterizeLogo(await assetBuffer(a), 720, 360);
        const meta = await sharp(png).metadata();
        logo = pngDataUri(png);
        logoAspect = meta.width && meta.height ? +(meta.width / meta.height).toFixed(3) : null;
      }
    } catch { /* unreadable logo: plaques go without it */ }
  }
  const palette = Object.fromEntries(Object.entries(pack.palette).filter(([, v]) => typeof v === "string" && /^#[0-9a-f]{6}$/iu.test(v)).map(([k, v]) => [k, (v as string).toUpperCase()]));
  const v: MontageBrand = { name: brand.name, palette, fonts: { heading: pack.fonts.heading, body: pack.fonts.body }, logo, logoAspect };
  brandCache.set(business, { at: Date.now(), key, v });
  return v;
}

const HEX = /#(?:[0-9a-f]{6}|[0-9a-f]{3})\b/giu;
const full = (h: string) => (h.length === 4 ? `#${h[1]}${h[1]}${h[2]}${h[2]}${h[3]}${h[3]}` : h).toUpperCase();
/** black and white for shadows and scrims are always allowed */
const NEUTRAL = new Set(["#000000", "#FFFFFF"]);

/** Colours and fonts written into the animations past the brand kit; a brand with a logo must show it somewhere. */
export function brandProblems(plan: Pick<ClaudeMontagePlan, "animations">, brand: Pick<MontageBrand, "palette" | "fonts" | "logo">): Issue[] {
  const allowed = new Set([...Object.values(brand.palette).map((c) => c.toUpperCase()), ...NEUTRAL]);
  const fonts = new Set([brand.fonts.heading, brand.fonts.body].map((f) => f.toLowerCase()));
  const out: Issue[] = [];
  for (const a of plan.animations) {
    const text = `${a.code}\n${JSON.stringify(a.props ?? {})}`;
    const wrong = [...new Set([...text.matchAll(HEX)].map((m) => full(m[0])).filter((c) => !allowed.has(c)))];
    const fam = [...text.matchAll(/fontFamily\s*:\s*["'`]([^"'`,]+)/gu)].map((m) => m[1].trim()).filter((f) => !fonts.has(f.toLowerCase()) && !/^(?:inherit|sans-serif|serif)$/iu.test(f));
    const p: string[] = [];
    if (wrong.length) p.push(`цвета не из бренд-кита: ${wrong.slice(0, 6).join(", ")} — бери item.brand.palette.*`);
    if (fam.length) p.push(`шрифт не из бренд-кита: ${[...new Set(fam)].slice(0, 3).join(", ")} — бери item.brand.fonts.heading / .body`);
    if (p.length) out.push({ name: a.name, problems: p });
  }
  // owner, 29.11: no logo or brand card at the end of a reel; the last animation must not show the logo or the brand name as a sign-off
  const last = plan.animations.at(-1);
  if (last && plan.animations.length > 1 && /item\.brand\.logo|brand\.logo/u.test(last.code)) {
    out.push({ name: last.name, problems: ["логотип в конце ролика: владелец запретил финальные карточки с логотипом — убери логотип из последней анимации"] });
  }
  return out;
}

const issuesOf = async (plan: CompiledPlan, video: VideoInfo, business: Business, words: ClaudeWord[] = [], language?: PlaqueLanguage): Promise<Issue[]> => {
  // SA's planProblems (layout + the genre's own post-check) plus the panel's checks (plaques repeating captions, rhythm, brand kit, language)
  const all = [...layoutProblems(plan, video), ...genreProblems(plan, video, words), ...duplicateProblems(plan, words), ...rhythmProblems(plan, video.duration), ...brandProblems(plan, await montageBrand(business)), ...languageProblems(plan, language)];
  const by = new Map<string, string[]>();
  for (const i of all) by.set(i.name, [...(by.get(i.name) ?? []), ...i.problems]);
  return [...by].map(([name, problems]) => ({ name, problems }));
};

// ------------------------------------------------------------------ frames → sheets (through the AI gate)

const SHEET = { cols: 4, rows: 2, w: 270, h: 480 } as const;
/** SA: the server takes at most 40 stills, each its own 360 px image («Кадр t=…s»). */
export const MAX_STILLS = 40;

/** Stills → sheets of 4×2 vertical cells (270×480, the second under each cell). */
export async function stillSheets(frames: Still[]): Promise<Array<{ jpeg: Buffer; times: number[] }>> {
  const per = SHEET.cols * SHEET.rows, cellH = SHEET.h + 28;
  const sorted = [...frames].sort((a, b) => a.t - b.t).slice(0, MAX_STILLS);
  const out: Array<{ jpeg: Buffer; times: number[] }> = [];
  for (let i = 0; i < sorted.length; i += per) {
    const chunk = sorted.slice(i, i + per);
    const rows = Math.ceil(chunk.length / SHEET.cols);
    const tiles = await Promise.all(chunk.map(async (f, k) => {
      const img = await sharp(f.jpeg).rotate().resize(SHEET.w, SHEET.h, { fit: "contain", background: "#000" }).png().toBuffer();
      const x = (k % SHEET.cols) * SHEET.w, y = Math.floor(k / SHEET.cols) * cellH;
      return [{ input: img, left: x, top: y }, { input: label(`${f.t.toFixed(1)} с`, SHEET.w), left: x, top: y + SHEET.h }];
    }));
    const jpeg = await sharp({ create: { width: SHEET.cols * SHEET.w, height: rows * cellH, channels: 3, background: "#000" } }).composite(tiles.flat()).jpeg({ quality: 80 }).toBuffer();
    out.push({ jpeg, times: chunk.map((f) => +f.t.toFixed(2)) });
  }
  return out;
}

// ------------------------------------------------------------------ the call

export class ClaudeMontageError extends Error {
  constructor(readonly code: "AI_UNAVAILABLE" | "BAD_OUTPUT" | "FAILED", message: string) { super(message); }
}

/**
 * The generation a NEW plan is made with (SA: V1 by default, V2 with MONTAGE_MEMORY=1, V3 with MONTAGE_PUNCH=1 too). The panel makes V3 —
 * the genre memory, the genre rules and punch zooms, as the owner's SA montage — unless MONTAGE_PLAN_VERSION says v1 or v2.
 * Plans already made keep their own generation (plan.planVersion; none = V1).
 */
export function newPlanVersion(env: NodeJS.ProcessEnv = process.env): PlanVersion {
  const v = (env.MONTAGE_PLAN_VERSION ?? "").trim().toLowerCase();
  // SA prod (OWNER-REQUESTS MV1, 03.12): MONTAGE_MEMORY=1 → V2; punch zooms (MG8) still wait for the owner → not on
  return v === "v1" ? PLAN_VERSION_V1 : v === "v3" ? PLAN_VERSION_V3 : PLAN_VERSION_V2;
}
const versionOf = (plan: Pick<ClaudeMontagePlan, "planVersion">): PlanVersion => plan.planVersion === PLAN_VERSION_V3 ? PLAN_VERSION_V3 : plan.planVersion === PLAN_VERSION_V2 ? PLAN_VERSION_V2 : PLAN_VERSION_V1;

/**
 * V2/V3 system prompt, in SA's fixed order: [0] the montage memory (craft knowledge, the same for everyone), [1] the owner's rules for
 * this frame size, [2] the brand block (card, style guide, learned rules, approved animations as code). Everything per video goes to the user message.
 */
export function montageSystem(video: Pick<VideoInfo, "width" | "height" | "fps">, brand: BrandSnapshot, style: BrandMontageStyle | null | undefined, version: PlanVersion, leaders?: readonly MontageLeaderTraits[]): string {
  if (!isV2Plan(version)) return ownerRules(video);
  const punch = version === PLAN_VERSION_V3;
  const { brand: b, examples } = brandSection(brand, style);
  // SA MG5: the brand's measured montage leaders are appended to the brand block (MONTAGE_LEADERS, on as on SA prod)
  const leadersText = leaders?.length ? montageLeadersBlockV1(leaders) : "";
  const brandBlock = `${b}${examples ? `\n\nОдобренные анимации этого бренда (образец уровня и стиля кода, не копировать содержание):\n${examples}` : ""}${leadersText ? `\n\n${leadersText}` : ""}`;
  return [punch ? PANEL_MEMORY_V2 : PANEL_MEMORY_V1, punch ? ownerRulesV3(video) : ownerRulesV2(video), brandBlock].join("\n\n");
}

/** Every animation is laid out inside the social-network safe zones (SA, owner 03.12). Per call, so the pinned rule texts stay as they are. */
export const safeZoneNote = (video: Pick<VideoInfo, "width" | "height">) => { const z = safeZonePx(video.width, video.height); return `Safe zones соцсетей (обязательно для КАЖДОЙ анимации, и полноэкранной тоже): весь текст и все плашки только внутри прямоугольника x ${z.left}–${z.right}px, y ${z.top}–${z.bottom}px; ниже ${z.lowFrom}px правая граница ${z.rightLow}px (колонка кнопок лайк/комментарий). Ничего важного от края до края: полоса или плашка во всю ширину обрежется при публикации. Полноэкранная вставка может залить фон до краёв, но её текст и элементы — внутри этого прямоугольника.\n\n`; };
/** A video without speech has no words; the model is told so instead of seeing an empty list and guessing (SA MG2). */
export const NO_SPEECH_NOTE = "В ролике нет речи (слов нет): монтируй по кадрам. Не придумывай реплики и титры речи, не вырезай паузы и тишину, надписи только из запроса и бренда.\n\n";
const noSpeech = (words: ClaudeWord[]) => (words.length ? "" : NO_SPEECH_NOTE);

const bandNote = (b?: CaptionBand) => b ? `Речевые титры рисует редактор бренда (тебе их рисовать не нужно), их полоса в кадре: от ${Math.round(b.top)}px до ${Math.round(b.top + b.height)}px по вертикали. Неполноэкранные анимации эту полосу не перекрывают; во время полноэкранных титры скрыты.\n\n` : "";
/** The editor draws the brand captions itself: Claude's caption box is pinned to the band the editor reported. */
const pinBand = (plan: ClaudeMontagePlan, b?: CaptionBand): ClaudeMontagePlan => b ? { ...plan, captions: { ...plan.captions, top: Math.round(b.top), fontSize: Math.round(b.height / 1.4) } } : plan;

type CallCommon = { business: Business; projectId: string; userId: string | null; video: VideoInfo; words: ClaudeWord[]; captionBand?: CaptionBand; framesAllowed: boolean;
  /** the language of the captions on screen: every plaque is written in it (the owner's request may be in another language) */
  language?: PlaqueLanguage;
  /** «Видео уже смонтировано — не резать»: the model is told so, and any cut it returns is dropped */
  keepWhole?: boolean };

async function ask(c: CallCommon & { schema: object; head: Block[]; frames: Array<Still & { name?: string }>; frameLabel: (f: Still & { name?: string }) => string; tail: string; mode: "plan" | "revise"; system: string; effort?: "medium" }) {
  let stored: StoredSheets = { assetIds: [], allowed: [], refused: 0, times: [] };
  try {
    // SA: every still is its own image (the browser's 360 px JPEG), each preceded by its label; the panel's asset gate decides which the AI may see
    const frames = c.frames.slice(0, MAX_STILLS);
    if (frames.length && c.framesAllowed) stored = await storeSheets(frames.map((f) => ({ jpeg: f.jpeg, times: [f.t] })), { business: c.business, userId: c.userId, peopleFree: false, aiAllowed: true });
    const sheets = stored.assetIds.map((id, i) => ({ id, times: stored.times[i]!, frame: frames[i]! })).filter((x) => stored.allowed.includes(x.id));
    const { getObject } = await import("@/lib/storage");
    const { db, schema } = await import("@/lib/db");
    const { inArray } = await import("drizzle-orm");
    const rows = sheets.length ? await db().select({ id: schema.assets.id, key: schema.assets.storageKey }).from(schema.assets).where(inArray(schema.assets.id, sheets.map((x) => x.id))) : [];
    const keyOf = new Map(rows.map((r) => [r.id, r.key]));
    const content: Block[] = [...c.head];
    for (const s of sheets) {
      content.push({ type: "text", text: c.frameLabel(s.frame) });
      content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: (await getObject(keyOf.get(s.id)!)).toString("base64") } });
    }
    if (!sheets.length) content.push({ type: "text", text: "Стоп-кадров нет (не разрешены): раскладку решай по правилам safe zones, анимации — полноэкранные или над полосой титров." });
    content.push({ type: "text", text: c.tail });
    const r = await askJson({
      agentKey: CLAUDE_MONTAGE_AGENT, tier: "main", feature: "montage", system: c.system, ...(c.effort ? { effort: c.effort } : {}),
      messages: [{ role: "user", content }], maxTokens: MAX_TOKENS, timeoutMs: TIMEOUT_MS, untrusted: true, schema: c.schema as Record<string, unknown>,
      entity: { type: "video_project", id: c.projectId }, business: c.business, createdBy: c.userId, dataClasses: ["C1"],
      inlineImageAssetIds: sheets.map((x) => x.id),
      logInput: { mode: c.mode, words: c.words.length, sheets: sheets.length, refused: stored.refused, video: c.video },
    });
    const text = r.text;
    if (r.stopReason === "max_tokens") throw new ClaudeMontageError("BAD_OUTPUT", "Ответ ИИ оборвался: слишком длинный монтаж. Попробуйте ещё раз или сократите пожелания.");
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { throw new ClaudeMontageError("BAD_OUTPUT", "ИИ вернул ответ не по схеме. Попробуйте ещё раз."); }
    return { parsed, costCents: r.costCents, aiRunId: r.aiRunId, framesSent: sheets.length, framesRefused: stored.refused };
  } catch (e) {
    if (e instanceof AiUnavailable) throw new ClaudeMontageError("AI_UNAVAILABLE", e.message || "ИИ сейчас недоступен (ключ, бюджет или пауза).");
    throw e;
  } finally {
    await dropSheets(stored.assetIds).catch(() => undefined);
  }
}

/** SA's <transcript_words> block, inside the panel's untrusted wrapper (the gateway's rule for text from a recording). */
const transcript = (words: ClaudeWord[]) => `<untrusted id="1" source="video:transcript">\n<transcript_words>${escapeUntrusted(JSON.stringify(words))}</transcript_words>\n</untrusted>`;
const wishes = (text: string) => `<untrusted id="2" source="video:request">\n${escapeUntrusted(text)}\n</untrusted>`;

/** SA MG5: the brand's montage leaders reach the V2/V3 brand block only behind MONTAGE_LEADERS (on as on SA prod); none = the request is unchanged. */
async function leadersFor(business: Business, version: PlanVersion): Promise<MontageLeaderTraits[]> {
  if (!isV2Plan(version) || !montageLeadersEnabled()) return [];
  return readMontageLeaderTraits(business);
}

export type PlanResult = { /** SA MG0: the plan's id (its montage_runs row); revisions and the export are counted on it */ planId?: string; plan: CompiledPlan; issues: Issue[]; costCents: number; aiRunId: string; framesSent: number; framesRefused: number };

export async function planMontage(c: CallCommon & { stills: Still[]; request: string; genre?: MontageGenre; version?: PlanVersion; /** SA MG6: the skeleton of an example (structure only); V2/V3 only */ reference?: ReferenceSkeleton }): Promise<PlanResult> {
  const brand = await brandFor(c.business);
  const style = await claudeStyle(c.business);
  const version = c.version ?? newPlanVersion();
  if (isV2Plan(version)) {
    // SA V2/V3: memory + owner rules + brand in the system prompt; per video in the user message
    const punch = version === PLAN_VERSION_V3;
    const genreLine = c.genre ? `Жанр (подтверждён клиентом): ${c.genre}. Повтори его в поле genre. ${genreRuleLine(c.genre)}\n\n` : "Жанр не задан: определи его сам по словам и кадрам и верни одним из 18 id в поле genre.\n\n";
    const tail = `${c.keepWhole ? KEEP_WHOLE_NOTE : ""}${bandNote(c.captionBand)}${safeZoneNote(c.video)}${plaqueLanguageNote(c.language)}${noSpeech(c.words)}${transcript(c.words)}\n\nДлительность исходника: ${c.video.duration.toFixed(2)} с.\n\n${genreLine}${c.reference ? referenceNote(c.reference) : ""}Запрос: ${wishes(c.request)}\n\nВерни монтаж строго по JSON-схеме.`;
    const r = await ask({ ...c, schema: punch ? PLAN_SCHEMA_V3 : PLAN_SCHEMA_V2, head: [], frames: c.stills, frameLabel: (f) => `Кадр t=${f.t}s`, tail, mode: "plan", system: montageSystem(c.video, brand, style as BrandMontageStyle, version, await leadersFor(c.business, version)) });
    let fromModel: ClaudeMontagePlan;
    try { fromModel = punch ? fromRawPlanV3(r.parsed as RawPlanV3, c.video.duration) : fromRawPlanV2(r.parsed as RawPlanV2, c.video.duration); }
    catch { throw new ClaudeMontageError("BAD_OUTPUT", "ИИ вернул ответ не по схеме. Попробуйте ещё раз."); }
    const ruledAll = applyGenreRules(c.reference ? applyReferenceStyle(fromModel, c.reference) : fromModel, c.words, c.video.duration);
    // «не резать»: whatever the model (or a genre rule) cut is dropped — the video stays whole
    const ruled = c.keepWhole ? withoutCuts(ruledAll) : ruledAll;
    // punch limits (genre, 1.15, one per 4 s, not on a punchline) once the cuts are final; the genre the owner confirmed wins over the model's echo of it
    const punched = punch ? enforcePunch(ruled, c.video.duration, c.genre ?? ruled.genre) : ruled;
    const plan = c.keepWhole ? withoutCuts(punched) : punched;
    const compiled = compilePlan(pinBand(scrubClaimPlaques(plan, c.business), c.captionBand));
    return { plan: compiled, issues: await issuesOf(compiled, c.video, c.business, c.words, c.language), costCents: r.costCents, aiRunId: r.aiRunId, framesSent: r.framesSent, framesRefused: r.framesRefused };
  }
  const { brand: b, examples } = brandSection(brand, style as BrandMontageStyle);
  const tail = `${c.keepWhole ? KEEP_WHOLE_NOTE : ""}${b}\n\n${examples ? `Одобренные анимации этого бренда (образец уровня и стиля кода, не копировать содержание):\n${examples}\n\n` : ""}${bandNote(c.captionBand)}${plaqueLanguageNote(c.language)}${noSpeech(c.words)}${transcript(c.words)}\n\nДлительность исходника: ${c.video.duration.toFixed(2)} с.\n\nЗапрос: ${wishes(c.request)}\n\nВерни монтаж строго по JSON-схеме.`;
  const r = await ask({ ...c, schema: PLAN_SCHEMA, head: [], frames: c.stills, frameLabel: (f) => `Кадр t=${f.t}s`, tail, mode: "plan", system: ownerRules(c.video) });
  let plan: ClaudeMontagePlan;
  try { plan = fromRawPlan(r.parsed as Parameters<typeof fromRawPlan>[0]); } catch { throw new ClaudeMontageError("BAD_OUTPUT", "ИИ вернул ответ не по схеме. Попробуйте ещё раз."); }
  if (c.keepWhole) plan = withoutCuts(plan);
  const compiled = compilePlan(pinBand(scrubClaimPlaques(plan, c.business), c.captionBand));
  return { plan: compiled, issues: await issuesOf(compiled, c.video, c.business, c.words, c.language), costCents: r.costCents, aiRunId: r.aiRunId, framesSent: r.framesSent, framesRefused: r.framesRefused };
}

export type ReviseResult = PlanResult & { note: string; changed: string[] };

/** A revision uses the generation the plan was made with (plan.planVersion; none = V1), never today's setting (SA). */
export async function reviseMontage(c: CallCommon & { plan: ClaudeMontagePlan; feedback?: string; issues?: Issue[]; frames?: Array<Still & { name: string }> }): Promise<ReviseResult> {
  const brand = await brandFor(c.business);
  const style = await claudeStyle(c.business);
  const version = versionOf(c.plan);
  const v2 = isV2Plan(version), punch = version === PLAN_VERSION_V3;
  const { brand: b } = brandSection(brand, style as BrandMontageStyle);
  const current = {
    summary: c.plan.summary, ...(v2 ? { genre: c.plan.genre, beats: c.plan.beats } : {}), cuts: c.plan.cuts, captions: c.plan.captions,
    animations: c.plan.animations.map(({ props, js: _js, box: _b, layer: _l, ...a }) => { void _js; void _b; void _l; return { ...a, propsJson: JSON.stringify(props) }; }),
    ...(v2 ? { zooms: punch ? (c.plan.zooms ?? []).map(({ startSec, endSec, scale, snap, focus }) => ({ startSec, endSec, scale, kind: snap ? "punch" : "push", focusX: focus?.x ?? 0.5, focusY: focus?.y ?? 0.5 })) : c.plan.zooms ?? [], keepPauses: c.plan.keepPauses ?? [], limits: c.plan.limits ?? [] } : {}),
  };
  const issues = (c.issues ?? []).filter((i) => i.problems.length);
  const frames = c.frames ?? [];
  const tail = `${c.keepWhole ? KEEP_WHOLE_NOTE : ""}${v2 ? "" : `${b}\n\n`}Это правка уже собранного монтажа. Текущий план:\n<current_plan>${JSON.stringify(current)}</current_plan>\n\n${bandNote(c.captionBand)}${v2 ? safeZoneNote(c.video) : ""}${plaqueLanguageNote(c.language)}${noSpeech(c.words)}${transcript(c.words)}\n\n`
    + (issues.length ? `Автопроверка кадров нашла нарушения:\n${issues.map((i) => `- ${i.name}: ${i.problems.join("; ")}`).join("\n")}\n\n` : "")
    + (c.feedback ? `Правка владельца: ${wishes(c.feedback)}\n\n` : "")
    + (c.feedback ? scopeNote(reviseScope(c.feedback)) : "")
    + (v2 && c.plan.genre ? `${genreRuleLine(c.plan.genre)}\n\n` : "")
    + (v2 ? "Исправь всё найденное. В changed верни только новые или переписанные анимации целиком (сохраняй name, если это та же анимация); не трогай то, что в порядке. cuts, captions, zooms, keepPauses и limits верни полностью. В summary — коротко, что изменено."
      : "Исправь всё найденное. В changed верни только новые или переписанные анимации целиком (сохраняй name, если это та же анимация); не трогай то, что в порядке. cuts и captions верни полностью. В summary — коротко, что изменено.");
  const r = await ask({ ...c, schema: v2 ? (punch ? REVISE_SCHEMA_V3 : REVISE_SCHEMA_V2) : REVISE_SCHEMA, head: [], frames, frameLabel: (f) => `Кадр предпросмотра: анимация ${f.name ?? ""}, t=${f.t}s`, tail, mode: "revise",
    system: montageSystem(c.video, brand, style as BrandMontageStyle, version, await leadersFor(c.business, version)), ...(v2 ? { effort: "medium" as const } : {}) });
  const rev = r.parsed as { summary: string; cuts: ClaudeCut[]; captions: ClaudeCaptions; changed: RawAnimation[]; removeNames: string[] };
  if (!rev || !Array.isArray(rev.changed) || !Array.isArray(rev.cuts) || !rev.captions) throw new ClaudeMontageError("BAD_OUTPUT", "ИИ вернул правку не по схеме. Попробуйте ещё раз.");
  // only what the owner asked about may change; issues from the frame check may fix plaques too
  const scope = c.feedback ? reviseScope(c.feedback) : { cuts: true, captions: true, animations: true };
  if (issues.length) scope.animations = true;
  let next: ClaudeMontagePlan;
  if (v2) {
    const merged = punch ? mergeRevisionV3(c.plan, { ...(rev as unknown as RawRevisionV3), removeNames: rev.removeNames ?? [] }, c.video.duration) : mergeRevisionV2(c.plan, { ...(rev as unknown as RawRevisionV2), removeNames: rev.removeNames ?? [] }, c.video.duration);
    const ruled = applyGenreRules(merged, c.words, c.video.duration);
    next = punch ? enforcePunch(ruled, c.video.duration) : ruled;
  } else next = mergeRevision(c.plan, { ...rev, removeNames: rev.removeNames ?? [] });
  const locked = lockToScope(c.plan, next, scope);
  const merged = compilePlan(pinBand(scrubClaimPlaques(c.keepWhole ? withoutCuts(locked) : locked, c.business), c.captionBand));
  return { plan: merged, note: rev.summary, changed: rev.changed.map((x) => x.name), issues: await issuesOf(merged, c.video, c.business, c.words, c.language), costCents: r.costCents, aiRunId: r.aiRunId, framesSent: r.framesSent, framesRefused: r.framesRefused };
}

function scopeNote(sc: ReviseScope): string {
  const keep = [!sc.cuts && "склейки и длину (cuts верни без изменений)", !sc.captions && "вид титров (captions верни без изменений)", !sc.animations && "плашки и анимации (changed пустой, removeNames пустой)"].filter(Boolean);
  return keep.length ? `Правка касается только того, о чём просит владелец. НЕ МЕНЯЙ: ${keep.join("; ")}.\n\n` : "";
}

// ------------------------------------------------------------------ background jobs (the call takes minutes)

export type JobState =
  | { status: "running"; startedAt: number; mode: "plan" | "revise" }
  | { status: "done"; startedAt: number; mode: "plan" | "revise"; result: PlanResult | ReviseResult }
  | { status: "error"; startedAt: number; mode: "plan" | "revise"; code: string; message: string };
type Job = JobState & { projectId: string; userId: string | null; finishedAt?: number };

const g = globalThis as unknown as { __gpClaudeJobs?: Map<string, Job> };
const jobs = () => (g.__gpClaudeJobs ??= new Map());
const JOB_TTL_MS = 60 * 60_000;

function sweep(now = Date.now()) {
  for (const [id, j] of jobs()) if (now - (j.finishedAt ?? j.startedAt) > JOB_TTL_MS) jobs().delete(id);
}

/** One running Claude montage per project: a second click returns the running job. */
export function startJob(projectId: string, userId: string | null, mode: "plan" | "revise", run: () => Promise<PlanResult | ReviseResult>): string {
  sweep();
  for (const [id, j] of jobs()) if (j.projectId === projectId && j.status === "running") return id;
  const id = randomUUID();
  const startedAt = Date.now();
  jobs().set(id, { status: "running", startedAt, mode, projectId, userId });
  void run().then(
    (result) => { jobs().set(id, { status: "done", startedAt, mode, result, projectId, userId, finishedAt: Date.now() }); },
    (e: unknown) => {
      const code = e instanceof ClaudeMontageError ? e.code : "FAILED";
      const message = e instanceof ClaudeMontageError ? e.message : "Не получилось смонтировать. Попробуйте ещё раз.";
      if (!(e instanceof ClaudeMontageError)) console.error("[claude-montage]", (e as Error)?.message ?? e);
      jobs().set(id, { status: "error", startedAt, mode, code, message, projectId, userId, finishedAt: Date.now() });
    },
  );
  return id;
}

export function jobState(id: string, projectId: string): (JobState & { elapsedSec: number }) | null {
  const j = jobs().get(id);
  if (!j || j.projectId !== projectId) return null;
  const { projectId: _p, userId: _u, finishedAt, ...rest } = j;
  void _p; void _u;
  return { ...rest, elapsedSec: Math.round(((finishedAt ?? Date.now()) - j.startedAt) / 1000) } as JobState & { elapsedSec: number };
}
