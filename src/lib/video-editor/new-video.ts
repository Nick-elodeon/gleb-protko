/**
 * «Новый ролик» — one start screen for every new video (owner 09.12: «если захотел — смонтировал, захотел только протитровать — только
 * протитровал»). Files from this device and videos from «Материалы» are ONE list. Owner 13.12: every clip is listened to — the ones that
 * talk give spoken pieces and captions, the silent ones are b-roll («подсъём»: only the picture); one tap turns a clip over. The MAIN video
 * (derived: the one that talks most) is the one «Только титры» captions; «не резать» keeps EVERY talking clip whole (owner 13.12).
 * Pure: the screen (start.tsx) and the tests use it; storage is injected.
 */
import { VIDEO_LIMITS } from "./limits";
import type { IntentOverrides } from "./intent";
import type { ClipRole, ScreenHearing } from "./listen";

/** Stored taps → only the known parts with the right types. */
function overridesOf(raw: unknown): IntentOverrides {
  const r = raw as Record<string, unknown>;
  const out: IntentOverrides = {};
  for (const k of ["whole", "plaques", "captions", "broll"] as const) if (typeof r[k] === "boolean") out[k] = r[k] as boolean;
  if (typeof r.wholeAt === "number" && Number.isInteger(r.wholeAt) && r.wholeAt >= 0 && r.wholeAt <= 50) out.wholeAt = r.wholeAt;
  if (r.captionLang === "lv" || r.captionLang === "ru" || r.captionLang === "en") out.captionLang = r.captionLang;
  return out;
}

/** Server montage limits («Смонтировать» with b-roll or a video from Материалы): a main video + up to 9 b-roll; b-roll may be long — only pieces are used. */
export const NEW_VIDEO_LIMITS = {
  maxItems: 10,
  /** one clip (the server downloads and reads it) */
  maxClipSec: 600,
  /** all clips together */
  maxTotalSec: 1800,
  /** upload from this device into «Материалы» (the pool takes up to 2 GB per video) */
  maxUploadBytes: 2 * 1024 ** 3,
} as const;

export type ItemBase = {
  key: string; name: string; bytes: number; duration: number | null;
  /** words the server already recognised in this video (asset_speech, any language); absent = not known (a device file) */
  speechWords?: number;
};
/** a file picked on this device (not uploaded yet) */
export type FileItem = ItemBase & { kind: "file" };
/** a video in «Материалы» (from the bot, or a device file already uploaded) */
export type MaterialItem = ItemBase & { kind: "material"; materialId: string; assetId: string; business: string | null };
export type NewItem = FileItem | MaterialItem;

/** Fewer recognised words than this = no real speech (a «wow», noise heard as a word). */
export const SPEECH_MIN_WORDS = 5;

/**
 * Owner 13.12: every clip is listened to — what the list shows for one: the person's tap («говорят» / «только картинка») wins, else what the
 * server heard (`ScreenHearing` of listen.ts); `role` null = not heard yet. Pure.
 */
export type ItemRole = { role: ClipRole | null; words: number; mine: boolean };
export function itemRole(heard: Pick<ScreenHearing, "state" | "words"> | null | undefined, mine?: ClipRole | null): ItemRole {
  if (mine) return { role: mine, words: heard?.words ?? 0, mine: true };
  const role = heard?.state === "speaking" ? "speaking" : heard?.state === "broll" ? "broll" : null;
  return { role, words: heard?.words ?? 0, mine: false };
}
/** One tap on a clip's label: talks ↔ only the picture (a clip not heard yet becomes «говорят»). Pure. */
export const flipRole = (r: ItemRole): ClipRole => (r.role === "speaking" ? "broll" : "speaking");

/**
 * The main video by default (lead 09.12: a main is ALWAYS preselected): the clip with the most stored speech (asset_speech words) when
 * any clip is known to talk, else the longest one (talking pieces are longer than b-roll); the first one on a tie or without lengths.
 * With the heard roles (owner 13.12, `roleOf`): a clip the person said talks first, then one heard talking (most words), then one not heard
 * yet; a b-roll clip only when nothing else is left.
 */
export function pickMain(items: readonly NewItem[], roleOf?: (i: NewItem) => ItemRole | null): string | null {
  let best: NewItem | null = null;
  const rank = (i: NewItem) => { const r = roleOf?.(i); if (!r) return 1; return r.role === "speaking" ? (r.mine ? 3 : 2) : r.role === null ? 1 : 0; };
  const talk = (i: NewItem) => { const w = Math.max(i.speechWords ?? 0, roleOf?.(i)?.words ?? 0); return w >= SPEECH_MIN_WORDS || roleOf?.(i)?.role === "speaking" ? w : 0; };
  for (const it of items) {
    if (!best) { best = it; continue; }
    const ra = rank(it), rb = rank(best);
    if (ra !== rb) { if (ra > rb) best = it; continue; }
    const a = talk(it), b = talk(best);
    if (a > b || (a === b && (it.duration ?? 0) > (best.duration ?? 0))) best = it;
  }
  return best?.key ?? null;
}

/** The person's taps → what the build gets (material id → role); device files get their material id after the upload. Pure. */
export function rolesForBuild(items: readonly NewItem[], mine: Readonly<Record<string, ClipRole>>): Record<string, ClipRole> {
  const out: Record<string, ClipRole> = {};
  for (const it of items) if (it.kind === "material" && mine[it.key]) out[it.materialId] = mine[it.key];
  return out;
}

/**
 * Owner 13.12: «вот это основное видео (речь), остальное — картинка» — ONE plain mark per clip, decided without waiting for listening.
 * `taps`: the person's toggles (a full snapshot once anything was touched; the brief's mapping is written there «as if tapped»). Until a
 * touch: the clips the text names (`named`), else the preselected main (`preferMain`) / the first clip = «Основное», the others «Подсъём»;
 * listening may only flip these defaults (a clip heard talking becomes «Основное»), never after a touch. At least one clip is «Основное».
 * Returns key → role for every key. Pure.
 */
export function clipRoles(keys: readonly string[], o: { taps?: Readonly<Record<string, ClipRole>> | null; named?: { main: readonly string[]; broll: readonly string[] } | null; heard?: ((key: string) => ClipRole | null) | null; preferMain?: string | null } = {}): Record<string, ClipRole> {
  const out: Record<string, ClipRole> = {};
  const taps = o.taps ?? {};
  const touched = keys.some((k) => taps[k]);
  const namedMain = (o.named?.main ?? []).filter((k) => keys.includes(k));
  const namedBroll = (o.named?.broll ?? []).filter((k) => keys.includes(k));
  if (touched) for (const k of keys) out[k] = taps[k] ?? "broll";
  else if (namedMain.length || namedBroll.length) {
    // owner 13.12 (live Polar brief): a clip the text does not name follows listening — heard talking = «Основное» (the spoken moments
    // asked for may be there), heard with no real speech = «Подсъём»; not heard yet = «Подсъём» for now, flipped once it is heard
    // (never frozen as the picture). Only the picture named → the rest talk.
    for (const k of keys) {
      const h = o.heard?.(k) ?? null;
      out[k] = namedMain.includes(k) ? "speaking" : namedBroll.includes(k) ? "broll" : !namedMain.length ? "speaking" : h ?? "broll";
    }
  }
  else {
    const dm = o.preferMain && keys.includes(o.preferMain) ? o.preferMain : keys[0];
    for (const k of keys) out[k] = k === dm ? "speaking" : "broll";
    const talking = keys.filter((k) => o.heard?.(k) === "speaking");
    if (talking.length) for (const k of keys) out[k] = talking.includes(k) || (k === dm && o.heard?.(k) == null) ? "speaking" : "broll";
  }
  if (keys.length && !keys.some((k) => out[k] === "speaking")) out[keys.includes(o.preferMain ?? "") ? o.preferMain! : keys[0]] = "speaking";
  return out;
}

/** One tap on a clip's toggle: the whole current picture becomes the person's (later listening changes nothing); the last «Основное» stays. Pure. */
export function tapClip(current: Readonly<Record<string, ClipRole>>, key: string): Record<string, ClipRole> {
  const next: Record<string, ClipRole> = { ...current, [key]: current[key] === "speaking" ? "broll" : "speaking" };
  return Object.values(next).includes("speaking") ? next : { ...current };
}

/** The main video (first in the build): the preselected one when it is «Основное», else the first «Основное» in screen order. Pure. */
export const mainOfRoles = (keys: readonly string[], roles: Readonly<Record<string, ClipRole>>, preferMain?: string | null): string | null =>
  (preferMain && roles[preferMain] === "speaking" ? preferMain : keys.find((k) => roles[k] === "speaking") ?? keys[0] ?? null);

/** Every clip's role for the build (material id → role), exactly as on the screen; device files get their material id after the upload. Pure. */
export function allRolesForBuild(items: readonly NewItem[], roles: Readonly<Record<string, ClipRole>>): Record<string, ClipRole> {
  const out: Record<string, ClipRole> = {};
  for (const it of items) if (it.kind === "material" && roles[it.key]) out[it.materialId] = roles[it.key];
  return out;
}

/** Which button is the primary (dark) one: the link's mode wins; without it b-roll → «Смонтировать», a single video → «Только титры». */
export const primaryAction = (mode: "montage" | "captions" | undefined, brollCount: number): "montage" | "captions" =>
  mode ?? (brollCount > 0 ? "montage" : "captions");

/** The main key stays when it is still in the list, else the default. */
export const keepMain = (items: readonly NewItem[], main: string | null, roleOf?: (i: NewItem) => ItemRole | null) => (main && items.some((i) => i.key === main) ? main : pickMain(items, roleOf));

/** Main first, then the b-roll in the order they were added. */
export function montageOrder(items: readonly NewItem[], main: string | null): NewItem[] {
  const m = items.find((i) => i.key === main);
  return m ? [m, ...items.filter((i) => i !== m)] : [...items];
}

/** Opens in the browser editor as is (the «Только титры» source and a single-file montage): within the editor's limits (an edited reel up to 10 min). */
export const fitsEditor = (it: Pick<NewItem, "bytes" | "duration">) => it.bytes <= VIDEO_LIMITS.maxBytes && (it.duration ?? Infinity) <= VIDEO_LIMITS.maxWholeSeconds + 0.05;

/**
 * Where «Только титры» runs (owner 12.12: «захотел только протитровать — только протитровал»; a 4:19 4K reel of 1.1 GB had the button off and
 * was sent to «Смонтировать» + «не резать»). ONE button for any video up to 10 min, whatever its size:
 *  - `browser`: it fits the editor — the project opens at once on the file itself (no upload, no render: the fastest way);
 *  - `server`: too big for the browser — the server makes the 1080×1920 draft from its proxy and the captions (no AI director, no b-roll,
 *    no cuts) with the montage's progress, then the editor opens on «Титры» with the words;
 *  - `too_long`: over 10 min — said in words (never «cut it»).
 * Pure.
 */
export type CaptionsRoute = "browser" | "server" | "too_long";
export function captionsRoute(it: Pick<NewItem, "bytes" | "duration">): CaptionsRoute {
  if ((it.duration ?? 0) > VIDEO_LIMITS.maxWholeSeconds + 0.05) return "too_long";
  return fitsEditor(it) ? "browser" : "server";
}

/**
 * «Смонтировать» always runs on the server (lead 09.12, P0: nothing of the build may depend on an open, awake tab): device files go to
 * «Материалы» first, then ONE server job — the main video's speech on the server, the pieces chosen, b-roll laid over it, captions in
 * «Язык титров», music and the brand's plaques (owner 12.12: made on the server too) — the draft is a complete project in Library «Видео» even
 * if the tab is closed; the editor only shows it.
 */
export const MONTAGE_RUNS_ON = "server" as const;

export type NewVideoProblem = { code: "too_many" | "too_big" | "too_long" | "total_long" | "not_video" | "empty"; name?: string };
/** What stops «Смонтировать» on the server path (checked before anything is uploaded). */
export function montageProblems(items: readonly NewItem[], l = NEW_VIDEO_LIMITS): NewVideoProblem[] {
  const out: NewVideoProblem[] = [];
  if (items.length > l.maxItems) out.push({ code: "too_many" });
  for (const it of items) {
    if (it.kind === "file" && it.bytes > l.maxUploadBytes) out.push({ code: "too_big", name: it.name });
    if ((it.duration ?? 0) > l.maxClipSec + 0.05) out.push({ code: "too_long", name: it.name });
  }
  const total = items.reduce((n, i) => n + (i.duration ?? 0), 0);
  if (total > l.maxTotalSec + 0.05) out.push({ code: "total_long" });
  return out;
}

/** A file this screen takes at all (type and size), before its length is read. */
export function fileProblem(f: { name: string; type?: string; size: number }): NewVideoProblem | null {
  if (!(f.type ?? "").startsWith("video/") && !/\.(mp4|mov|m4v|webm)$/iu.test(f.name)) return { code: "not_video", name: f.name };
  if (f.size <= 0) return { code: "empty", name: f.name };
  if (f.size > NEW_VIDEO_LIMITS.maxUploadBytes) return { code: "too_big", name: f.name };
  return null;
}

/**
 * The server's steps → one percent for the whole build (the server gives its step and sometimes «n/m» inside it). Ranges follow the
 * measured share of time: reading the files and frames, the speech of the main video, the AI choosing, cutting, saving.
 */
// the server plaques (owner 12.12) are the last step: the montage call takes minutes, so it has a quarter of the bar
const STAGE_RANGE: Record<string, [number, number]> = { prepare: [0, 15], speech: [15, 35], choose: [35, 55], render: [55, 72], save: [72, 78], plaques: [78, 99] };
/** «Только титры» on the server: no AI choosing — the speech is most of the wait, then the whole video (copied or re-encoded) */
const CAPTIONS_RANGE: Record<string, [number, number]> = { prepare: [0, 10], speech: [10, 70], render: [70, 94], save: [94, 99] };
export function serverPercent(stage: string, note?: string | null, elapsedInStageSec = 0, progress?: number | null, captionsOnly = false): number {
  const [a, b] = (captionsOnly ? CAPTIONS_RANGE : STAGE_RANGE)[stage] ?? [0, 99];
  const m = /(\d+)\s*\/\s*(\d+)/u.exec(note ?? "");
  // the step's own progress (the main speech: whisper.cpp's percent, 12.12 — the bar sat at 25 % for 12 min) wins; «n/m» = the n-th of m
  // is running now: (n-1)/m done; without either the time in the step slowly fills half of its range
  const share = typeof progress === "number" && Number.isFinite(progress) ? Math.min(1, Math.max(0, progress))
    : m && +m[2] > 0 ? Math.min(1, Math.max(0, (+m[1] - 1) / +m[2])) : Math.min(0.5, elapsedInStageSec / 120);
  return Math.round(a + (b - a) * share);
}

/**
 * Lead 09.12: the start screen opened the editor while the project held a version without the words, and the editor then recognised the
 * draft in the browser. The editor opens only for a FINISHED build: the job is done, it names the last version it saved (words /
 * translated captions in it), and the project on the server already has that version as its current one. Else null (keep waiting).
 */
export function openWhenFinished(st: { status: string; result?: { url?: string; version?: number } }, currentVersion: number | null | undefined): string | null {
  if (st.status !== "done" || !st.result?.url) return null;
  const v = st.result.version;
  if (typeof v !== "number" || v < 1 || typeof currentVersion !== "number") return null;
  return currentVersion >= v ? st.result.url : null;
}

/** Uploading several files: the bytes already sent of all of them. */
export function uploadPercent(sizes: readonly number[], doneIndex: number, currentPct: number): number {
  const total = sizes.reduce((n, s) => n + s, 0);
  if (!total) return 100;
  const sent = sizes.slice(0, doneIndex).reduce((n, s) => n + s, 0) + (sizes[doneIndex] ?? 0) * Math.min(1, Math.max(0, currentPct / 100));
  return Math.round((100 * sent) / total);
}

// ------------------------------------------------------------------ what survives a reload («назад», another tab)

export const NEW_VIDEO_KEY = "gp-video-new:v1";
/** IndexedDB key of a picked device file (the file itself survives a reload there; sessionStorage keeps only its description). */
export const newFileKey = (key: string) => `new:${key}`;
export type SavedNewVideo = {
  business?: string; items: NewItem[]; main: string | null; brief: string;
  /** absent = the default style; null = the person took the style off */
  styleId?: string | null; script?: string;
  /** a running server build: the screen keeps showing it after a reload */
  jobId?: string | null; savedPick?: string | null;
  /** an older screen's «не резать» tick (read once into `intent.whole`) */
  keepWhole?: boolean | null;
  /** the person's taps on the line «что будет сделано» (absent parts = what the text and the files say) */
  intent?: IntentOverrides;
  /** the person's taps on the clips (item key → «говорят» / «только картинка»); the rest are decided by listening */
  roles?: Record<string, ClipRole>;
};

export type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const isItem = (x: unknown): x is NewItem => {
  const i = x as NewItem;
  return !!i && typeof i.key === "string" && typeof i.name === "string" && typeof i.bytes === "number" && (i.kind === "file" || (i.kind === "material" && typeof i.materialId === "string" && typeof i.assetId === "string"));
};

/** One slot per business (a reload / «назад» keeps each business's picked videos, role taps and text) + a pointer to the last one used. */
export const newVideoKey = (business?: string | null) => (business ? `${NEW_VIDEO_KEY}:${business}` : NEW_VIDEO_KEY);
export const NEW_VIDEO_LAST_KEY = "gp-video-new:last";

export function readNewVideo(store: Store | null | undefined, business?: string | null): SavedNewVideo | null {
  try {
    const raw = store?.getItem(newVideoKey(business)) ?? (business ? null : store?.getItem(NEW_VIDEO_KEY));
    if (!raw) return null;
    const j = JSON.parse(raw) as Partial<SavedNewVideo>;
    const items = Array.isArray(j.items) ? j.items.filter(isItem).slice(0, NEW_VIDEO_LIMITS.maxItems + 5) : [];
    return {
      business: typeof j.business === "string" ? j.business : undefined, items, main: typeof j.main === "string" ? j.main : null,
      brief: typeof j.brief === "string" ? j.brief.slice(0, 2000) : "", ...(typeof j.styleId === "string" || j.styleId === null ? { styleId: j.styleId } : {}),
      script: typeof j.script === "string" ? j.script.slice(0, 20_000) : "", jobId: typeof j.jobId === "string" ? j.jobId : null,
      savedPick: typeof j.savedPick === "string" ? j.savedPick : null,
      keepWhole: typeof j.keepWhole === "boolean" ? j.keepWhole : null,
      ...(j.intent && typeof j.intent === "object" ? { intent: overridesOf(j.intent) } : {}),
      ...(j.roles && typeof j.roles === "object" ? { roles: Object.fromEntries(Object.entries(j.roles).filter((e): e is [string, ClipRole] => e[1] === "speaking" || e[1] === "broll")) } : {}),
    };
  } catch { return null; }
}

export function saveNewVideo(store: Store | null | undefined, v: SavedNewVideo): void {
  try { store?.setItem(newVideoKey(v.business), JSON.stringify(v)); if (v.business) store?.setItem(NEW_VIDEO_LAST_KEY, v.business); } catch { /* private mode / full: the screen still works, only a reload forgets */ }
}

export function clearNewVideo(store: Store | null | undefined, business?: string | null): void {
  try { store?.removeItem(newVideoKey(business)); } catch { /* nothing to clear */ }
}

/**
 * Links from Студия / Материалы (`?asset=a,b&biz=…&lang=…&capLang=…&brief=…`): `lang` is the language of the POST (= the captions),
 * never the language spoken in the video (P1-2: Russian HomeStory speech was recognised as Latvian because the post was Latvian).
 */
export function captionLangFromLink(q: { lang?: string | null; capLang?: string | null }): "lv" | "ru" | "en" | undefined {
  const v = q.capLang || q.lang;
  return v === "lv" || v === "ru" || v === "en" ? v : undefined;
}

/** `speechLang=` on a link: the language SPOKEN in the video, only when the link says it explicitly (never from `lang`). */
export function speechLangFromLink(q: { speechLang?: string | null }): "lv" | "ru" | "en" | undefined {
  const v = q.speechLang;
  return v === "lv" || v === "ru" || v === "en" ? v : undefined;
}
