/**
 * Owner 13.12 (7 Polar clips: a talk to camera, a dialogue in the lobby «кто мы и что придём ещё», «как ты?» on the stones — only ONE clip
 * was «Основное · речь», the rest «только картинка»): «это всё должно быть автоматизировано и само пониматься». The system listens to EVERY
 * selected clip and decides by itself:
 *   - a clip with meaningful speech (real words, not «ааа» or noise heard as a word) TALKS: the director may take spoken pieces from it,
 *     each with its own sound and captions from its own words;
 *   - a silent / noise-only clip is b-roll: only its pictures, muted under the speech;
 *   - the person may turn any clip over (говорят ↔ только картинка) with one tap; nothing else to set.
 * Pure rules here (tests); the screen's listening (`listenForScreen`) at the bottom reuses the build's engines and caches.
 */
import type { Business } from "@/lib/db/schema";
import { detectLanguage } from "./caption-text";

export type ClipRole = "speaking" | "broll";
export type HearLang = "lv" | "ru" | "en";

export const LISTEN = {
  /** shorter clips are never listened to (a flash of picture): b-roll */
  minClipSec: 1.5,
  /** sound recognised per build (clips not recognised before): beyond it a clip stays b-roll unless the person turns it over */
  maxAudioSec: 600,
  /** meaningful words a talking clip has at least … */
  minWords: 2,
  /** … covering at least this share of the clip (two words in a 60 s clip are a stray voice, not a talk) — unless it has many words */
  minCoverage: 0.03,
  manyWords: 6,
  /** clips recognised at once (whisper.cpp runs one at a time anyway; the cloud takes a few) */
  parallel: 2,
} as const;

/** Why a clip got its role (the screen and the journal say it). */
export type HearReason = "speech" | "few_words" | "noise" | "silent" | "no_audio" | "short" | "limit" | "not_heard" | "person";
export type Hearing = {
  speaking: boolean; reason: HearReason;
  /** meaningful words (fillers and noise left out) and all words */
  words: number; allWords: number;
  /** share of the clip covered by meaningful words, 0..1 */
  coverage: number;
  language: HearLang | null;
  /** the first meaningful words (the screen: «говорят: «Kā tu?…»») */
  quote: string;
};

/** Sounds, not words: hesitation, laughter, a «wow». */
const FILLER = /^(?:а+|э+|м+|о+|у+|ы+|ах+|ох+|эх+|ух+|хм+|гм+|ага|угу|ну|ой|ай|ха(?:ха)*|a+|e+|m+|o+|u+|ah+|oh+|eh+|uh+|um+|hm+|mm+|ha(?:ha)*|wow|oops|ok|okay|ee+|ā+|ē+|nu)$/u;
/** whisper's known inventions over noise / silence: a clip with only these has no speech */
const INVENTED = /субтитр|продолжение следует|редактор субтитров|thanks? (?:you )?for watching|amara\.org|dimatorzok|подписывайтесь|❤|♪/iu;

const letters = (t: string) => t.toLowerCase().replace(/[^\p{L}]/gu, "");

/** Words that carry meaning: ≥ 2 letters, not a filler. */
export function meaningfulWords<W extends { text: string }>(words: readonly W[]): W[] {
  return words.filter((w) => { const l = letters(w.text); return l.length >= 2 && !FILLER.test(l); });
}

/**
 * Does the clip talk? `words`: its recognised words (clip time); `voiced`: the sound has something voice-like (for the reason only). A talk
 * = at least `minWords` meaningful words, at least two different ones, not only whisper's inventions, covering `minCoverage` of the clip
 * (or `manyWords` words). Pure.
 */
export function judgeSpeech(i: { words: ReadonlyArray<{ text: string; start: number; end: number }>; duration: number; hasAudio?: boolean; voiced?: boolean; language?: string | null }): Hearing {
  const base = { words: 0, allWords: i.words.length, coverage: 0, language: null as HearLang | null, quote: "" };
  if (i.duration < LISTEN.minClipSec) return { ...base, speaking: false, reason: "short" };
  if (i.hasAudio === false) return { ...base, speaking: false, reason: "no_audio" };
  const all = i.words.map((w) => w.text).join(" ");
  const mean = INVENTED.test(all) && meaningfulWords(i.words.filter((w) => !INVENTED.test(w.text))).length < 4 ? [] : meaningfulWords(i.words);
  const coverage = Math.min(1, mean.reduce((n, w) => n + Math.min(1.5, Math.max(0, w.end - w.start)), 0) / Math.max(0.1, i.duration));
  const lang = i.language === "lv" || i.language === "ru" || i.language === "en" ? i.language : detectLanguage(mean.map((w) => w.text));
  const quoteWords = mean.slice(0, 5).map((w) => w.text.trim()).join(" ");
  const quote = quoteWords.length > 32 ? `${quoteWords.slice(0, 31).trimEnd()}…` : mean.length > 5 ? `${quoteWords}…` : quoteWords;
  const h = { ...base, words: mean.length, coverage: +coverage.toFixed(3), language: mean.length ? lang : null, quote };
  if (!mean.length) return { ...h, speaking: false, reason: i.words.length || i.voiced ? "noise" : "silent" };
  const distinct = new Set(mean.map((w) => letters(w.text))).size;
  const talks = mean.length >= LISTEN.minWords && distinct >= 2 && (coverage >= LISTEN.minCoverage || mean.length >= LISTEN.manyWords);
  return { ...h, speaking: talks, reason: talks ? "speech" : "few_words" };
}

/** A clip that was not listened to: too short, over the build's sound limit, or its sound could not be read. */
export const unheard = (reason: "short" | "limit" | "not_heard" | "no_audio" | "person"): Hearing => ({ speaking: false, reason, words: 0, allWords: 0, coverage: 0, language: null, quote: "" });

/**
 * Which clips are recognised in this build (`maxAudioSec` of sound not recognised before; the main clip first, then in the list order):
 * `known` clips (stored / cached words, device words) cost nothing; a clip under `minClipSec` is never listened to. Pure.
 */
export function listenPlan(clips: ReadonlyArray<{ duration: number; known: boolean;
  /** the person's tap: «говорят» → always listened (its words are the captions); «только картинка» → never (nothing to spend) */
  force?: ClipRole }>, cap: number = LISTEN.maxAudioSec): { listen: boolean[]; skipped: Array<{ clip: number; why: "short" | "limit" | "person" }>; seconds: number } {
  const listen: boolean[] = [];
  const skipped: Array<{ clip: number; why: "short" | "limit" | "person" }> = [];
  let used = 0;
  clips.forEach((c, k) => {
    if (k > 0 && c.force === "broll") { listen.push(false); skipped.push({ clip: k, why: "person" }); return; }
    if (c.duration < LISTEN.minClipSec && c.force !== "speaking") { listen.push(false); skipped.push({ clip: k, why: "short" }); return; }
    if (c.known || c.force === "speaking") { listen.push(true); if (!c.known) used += c.duration; return; }
    // the main clip (0) is always recognised, as before
    if (k > 0 && used + c.duration > cap) { listen.push(false); skipped.push({ clip: k, why: "limit" }); return; }
    used += c.duration;
    listen.push(true);
  });
  return { listen, skipped, seconds: +used.toFixed(1) };
}

/**
 * The roles: the person's tap wins, else what was heard. Nobody talks at all → the main clip (0) gives the pieces as before (the director
 * picks by frames). Pure.
 */
export function resolveRoles(hearings: ReadonlyArray<Hearing | null>, overrides: ReadonlyArray<ClipRole | undefined>, main = 0): { roles: ClipRole[]; speakers: number[]; fallback: boolean } {
  // the main clip whose recognition failed (a time limit, an engine error) keeps talking: a failure is not «no speech»
  const roles = hearings.map((h, k): ClipRole => overrides[k] ?? (h?.speaking || (k === main && h?.reason === "not_heard") ? "speaking" : "broll"));
  let fallback = false;
  if (!roles.includes("speaking") && roles.length) { roles[Math.min(main, roles.length - 1)] = "speaking"; fallback = true; }
  return { roles, speakers: roles.flatMap((r, k) => (r === "speaking" ? [k] : [])), fallback };
}

/** The journal line of one clip (owner: «clip 3: speech lv 12 words "kā tu…" → speaking»). */
export function hearingLine(k: number, h: Hearing, role: ClipRole, how: string, overridden: boolean): string {
  const what = h.reason === "speech" || h.reason === "few_words" ? `speech ${h.language ?? "?"} ${h.words} word(s)${h.allWords > h.words ? ` (+${h.allWords - h.words} filler/noise)` : ""} "${h.quote.slice(0, 40)}", ${Math.round(h.coverage * 100)} % of the clip`
    : h.reason === "noise" ? `no meaningful words (${h.allWords} heard: noise / fillers)` : h.reason === "silent" ? "no speech" : h.reason === "no_audio" ? "no sound track"
    : h.reason === "short" ? `shorter than ${LISTEN.minClipSec} s — not listened` : h.reason === "limit" ? `not listened: over ${LISTEN.maxAudioSec / 60} min of sound in this build`
    : h.reason === "person" ? "not listened (the person said: only the picture)" : "recognition failed";
  return `clip ${k + 1}: ${what}${how ? ` [${how}]` : ""} → ${role === "speaking" ? "speaking" : "b-roll"}${overridden ? " (the person's choice)" : ""}`;
}

/** The director's line about who talks (one talking clip: the old main-clip rule; several: pieces from any of them, one story). Pure. */
export function speakersRule(roles: readonly ClipRole[]): string {
  const sp = roles.flatMap((r, k) => (r === "speaking" ? [k] : []));
  const br = roles.flatMap((r, k) => (r === "broll" ? [k] : []));
  const names = (xs: number[]) => xs.map((k) => `${k + 1} (clip=${k})`).join(", ");
  const brollLine = br.length ? ` Клипы ${names(br)} — подсъёмы без речи: только картинка в broll поверх речи (их звук не используется), в segments их не ставь. Подсъёмы обязательны: ≈ один на 4 с после хука, из разных клипов, поверх середины речи (лицо открыто на хуке, на призыве и в интервью).` : "";
  if (sp.length <= 1) return `Клип ${(sp[0] ?? 0) + 1} (clip=${sp[0] ?? 0}) — ОСНОВНОЕ видео (с речью): ВСЕ segments только из него, в его порядке смысла.${brollLine}`;
  return `Говорят (речь расшифрована) клипы ${names(sp)}. Куски segments бери из ЛЮБОГО из них и складывай ОДНУ историю по задаче владельца: хук может быть из одного клипа, диалог — из другого, живой момент (вопрос «как ты?» и ответ) — из третьего; порядок — по смыслу, не по номерам клипов. Каждый кусок звучит своим звуком, титры — из его слов. Диалог (вопрос → ответ) бери целиком, из одного клипа.${brollLine}`;
}

/** The segments of the cut that may come from talking clips only (b-roll clips give only layers). Pure. */
export function speakingSegments<S extends { clip: number }>(segments: readonly S[], speakers: ReadonlySet<number>): S[] {
  return segments.filter((s) => speakers.has(s.clip));
}

// ------------------------------------------------------------------ the screen's listening (server)

/** What the screen shows for one picked video. */
export type ScreenHearing = { state: "speaking" | "broll" | "listening" | "later"; reason: HearReason | "pending"; quote: string; words: number; language: HearLang | null };
type Rec = { at: number; hearing?: Hearing; running?: boolean; failed?: boolean };
const g = globalThis as unknown as { __gpListen?: Map<string, Rec>; __gpListenQueue?: Array<() => Promise<void>>; __gpListenBusy?: number };
const recs = () => (g.__gpListen ??= new Map());
const keyOf = (assetId: string, lang: string | null | undefined) => `${assetId}|${lang ?? "auto"}`;

/** What the build learnt about a clip is what the screen shows next time (and the other way round). */
export function rememberHearing(assetId: string, lang: string | null | undefined, h: Hearing): void {
  const m = recs();
  m.set(keyOf(assetId, lang), { at: Date.now(), hearing: h });
  while (m.size > 400) m.delete(m.keys().next().value as string);
}
export function knownHearing(assetId: string, lang: string | null | undefined): Hearing | null {
  return recs().get(keyOf(assetId, lang))?.hearing ?? null;
}

export function screenOf(h: Hearing | null | undefined, pending: boolean): ScreenHearing {
  if (!h) return { state: pending ? "listening" : "later", reason: "pending", quote: "", words: 0, language: null };
  if (h.reason === "limit" || h.reason === "not_heard" || h.reason === "person") return { state: "later", reason: h.reason, quote: "", words: 0, language: null };
  return { state: h.speaking ? "speaking" : "broll", reason: h.reason, quote: h.quote, words: h.words, language: h.language };
}

function runQueued(job: () => Promise<void>): void {
  const q = (g.__gpListenQueue ??= []);
  q.push(job);
  const pump = () => {
    while ((g.__gpListenBusy ?? 0) < LISTEN.parallel && q.length) {
      const next = q.shift()!;
      g.__gpListenBusy = (g.__gpListenBusy ?? 0) + 1;
      void next().catch(() => undefined).finally(() => { g.__gpListenBusy = (g.__gpListenBusy ?? 1) - 1; pump(); });
    }
  };
  pump();
}

/**
 * The «Новый ролик» / «Реализовать» lists: what each picked pool video is (talks / b-roll) — from what is known at once (stored words of the
 * background recognition, an earlier listening or build); the rest are listened to by whisper.cpp on our server in the background (never
 * a cloud call before «Сделать»: the captions engine runs in the build) (the screen asks again:
 * «Слушаю видео 3/7…»). Only `listenAudioSec` of new sound per call; the rest is listened to by the build. Nothing of the words leaves the
 * server but the short quote. Read rules of the pool apply (the caller checks the business).
 */
export async function listenForScreen(o: { business: Business; userId: string | null; language: HearLang | null;
  videos: ReadonlyArray<{ materialId: string; assetId: string; storageKey: string; bytes: number | null; durationSec: number | null }> }): Promise<{ clips: Record<string, ScreenHearing>; done: number; total: number }> {
  const { storedSpeech } = await import("./speech-store");
  const { cachedSpeech } = await import("./speech-cache");
  const { storedCloudSpeech } = await import("./speech-store");
  const stored = await storedSpeech(o.videos.map((v) => v.assetId), o.language).catch(() => new Map<string, { words: Array<{ text: string; start: number; end: number }>; language: string }>());
  const cloud = await storedCloudSpeech(o.videos.map((v) => v.assetId), o.language).catch(() => new Map<string, { words: Array<{ text: string; start: number; end: number }>; language: string }>());
  const clips: Record<string, ScreenHearing> = {};
  let newSec = 0, done = 0;
  for (const v of o.videos) {
    const dur = v.durationSec ?? 0;
    const k = keyOf(v.assetId, o.language);
    const rec = recs().get(k);
    let h: Hearing | null = rec?.hearing ?? null;
    if (!h && v.durationSec !== null && dur < LISTEN.minClipSec) h = unheard("short");
    if (!h) {
      const known = cloud.get(v.assetId) ?? cachedSpeech(v.assetId, o.language) ?? stored.get(v.assetId);
      if (known) { h = judgeSpeech({ words: known.words, duration: dur || Math.max(0, ...known.words.map((w) => w.end)), language: known.language }); rememberHearing(v.assetId, o.language, h); }
    }
    if (h) { clips[v.materialId] = screenOf(h, false); done++; continue; }
    // a listening already running (or failed: the build listens again) — never started twice
    if (rec?.running) { newSec += dur; clips[v.materialId] = screenOf(null, true); continue; }
    if (rec?.failed || newSec + dur > LISTEN.maxAudioSec) { clips[v.materialId] = screenOf(null, false); done++; continue; }
    newSec += dur;
    recs().set(k, { at: Date.now(), running: true });
    clips[v.materialId] = screenOf(null, true);
    runQueued(async () => {
      try { rememberHearing(v.assetId, o.language, await hearPoolVideo(v, o)); }
      catch (e) { console.error("[listen]", (e as Error)?.message ?? e); recs().set(k, { at: Date.now(), failed: true }); }
    });
  }
  return { clips, done, total: o.videos.length };
}

/** One pool video heard on the server: its sound (from the ready proxy when there is one), the same engines as the build. */
async function hearPoolVideo(v: { materialId: string; assetId: string; storageKey: string; bytes: number | null; durationSec: number | null }, o: { business: Business; userId: string | null; language: HearLang | null }): Promise<Hearing> {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const path = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { cachedProxy } = await import("./proxy");
  const { objectToFile } = await import("@/lib/storage");
  const { probe } = await import("@/lib/video");
  const { speechPcm } = await import("./listen-audio");
  const dir = await mkdtemp(path.join(tmpdir(), "listen-"));
  try {
    const file = (await cachedProxy(v.assetId, v.bytes))?.file ?? (await objectToFile(v.storageKey, dir));
    const p = await probe(file);
    if (!p.hasAudio) return judgeSpeech({ words: [], duration: p.duration, hasAudio: false });
    const s = await speechPcm(file);
    if (!s) return unheard("not_heard");
    if (!s.audible) return judgeSpeech({ words: [], duration: p.duration, voiced: false });
    const { recogniseMainOnServer } = await import("./main-speech");
    const r = await recogniseMainOnServer({ pcm: s.pcm, assetId: v.assetId, materialId: v.materialId }, { business: o.business, language: o.language ?? undefined, userId: o.userId, mode: "decide", log: (l) => console.error(`[listen] ${v.materialId}: ${l}`) });
    if (r.failed) return unheard("not_heard");
    return judgeSpeech({ words: r.words, duration: p.duration, voiced: s.voiced, language: o.language });
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}

/** The screen's listening of pool videos the person may read (this business or «Общее»), in the order given. */
export async function listenMaterials(s: import("@/lib/auth").Session, business: Business, materialIds: readonly string[], language: HearLang | null) {
  if (!materialIds.length) return { clips: {}, done: 0, total: 0 };
  const { and, inArray, isNull, eq } = await import("drizzle-orm");
  const { db, schema } = await import("@/lib/db");
  const { can } = await import("@/lib/auth/can");
  const rows = await db().select({ id: schema.materialItems.id, kind: schema.materialItems.kind, business: schema.materialItems.business, assetId: schema.assets.id, storageKey: schema.assets.storageKey, bytes: schema.assets.bytes, durationSec: schema.assets.durationSec, dataClass: schema.assets.dataClass })
    .from(schema.materialItems).innerJoin(schema.assets, eq(schema.assets.id, schema.materialItems.assetId))
    .where(and(inArray(schema.materialItems.id, [...materialIds]), isNull(schema.materialItems.deletedAt), isNull(schema.assets.deletedAt)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const videos = materialIds.map((id) => byId.get(id)).filter((r): r is NonNullable<typeof r> => !!r && r.kind === "video" && (!r.business || r.business === business)
    && can(s, "pool.read", { type: "material", business: r.business, dataClass: r.dataClass } as never));
  return listenForScreen({ business, userId: s.userId, language, videos: videos.map((v) => ({ materialId: v.id, assetId: v.assetId, storageKey: v.storageKey, bytes: v.bytes, durationSec: v.durationSec })) });
}

/**
 * Owner 13.12: «за основу возьми IMG_2454, выбери интересные моменты из 2450» must be executed — the director gets the person's file names
 * next to its clip numbers and the binding roles (the person's toggles / the brief), with what was heard. Names and quotes are the person's
 * data: the caller puts this inside an untrusted block. Pure.
 */
export function clipTable(rows: ReadonlyArray<{ name: string; role: ClipRole; quote?: string | null }>): string {
  return rows.map((r, k) => `${r.name.replace(/\s+/gu, " ").slice(0, 80)} | clip=${k} (клип ${k + 1}) | ${r.role === "speaking" ? "ОСНОВА: речь" : "ПОДСЪЁМ: только картинка"}${r.quote ? ` | слышно: «${r.quote.slice(0, 60)}»` : ""}`).join("\n");
}
export const CLIP_TABLE_RULE = "Файлы владельца (имя файла | клип | роль | что слышно). Роли обязательны: речь и segments только из клипов «ОСНОВА», клипы «ПОДСЪЁМ» — только картинка в broll. Когда задача называет файл («за основу IMG_2454», «моменты из 2450»), это клип из этой таблицы.";
