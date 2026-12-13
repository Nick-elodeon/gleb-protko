/**
 * «Реализовать» (owner 12.12: «под эту идею из плана я жму реализовать — выбираю видео и фотки для карусели и делаю»): what an idea of the
 * plan remembers about its realisation (`content_ideas.details.realise`) and the ONE state the plan card, the realise screen and the post
 * page read from it. Pure: no DB, no server imports (the client screen uses it too).
 */
import type { Stage } from "@/lib/video-editor/from-materials";
import { topicScore } from "@/lib/pool/topic-match";
import { pickMain } from "@/lib/video-editor/new-video";

export type RealiseFormat = "reel" | "carousel" | "post" | "story";
export const REALISE_FORMATS: readonly RealiseFormat[] = ["reel", "carousel", "post", "story"];
export type RealiseLang = "lv" | "ru" | "en";

/** Kept in the idea's details: who started what, with which post, and (Reels) the server build and its project. */
export type RealiseRecord = {
  kind: RealiseFormat; at: string; by: string; postId: string; language: RealiseLang;
  /** Reels: the montage build on the server (in-memory job of from-materials) */
  jobId?: string | null;
  /** Reels: the montage project the build made (linked to the post) */
  projectId?: string | null;
  /** the last failure, in words; cleared by the next start */
  error?: string | null;
  /** Reels: what the build said about the captions (no speech / not recognised) */
  speech?: "ok" | "no_speech" | "failed" | null;
};

export type RealiseStatus = "idle" | "working" | "ready" | "failed" | "published";
export type RealiseState = {
  status: RealiseStatus; kind: RealiseFormat | null; postId: string | null; projectId: string | null;
  /** working: the step (montage: prepare/speech/choose/render/save; carousel: brief/compose/images/checks) and its share 0..1 when known */
  stage?: string | null; progress?: number | null; note?: string | null;
  /** failed: the reason in words */
  message?: string | null;
  /** where «Открыть» leads: the montage editor of a Reels, else the post */
  openHref: string | null;
  /** seconds since the start (working) */
  elapsedSec?: number | null;
  speech?: RealiseRecord["speech"];
};

export const isRealiseFormat = (v: unknown): v is RealiseFormat => typeof v === "string" && (REALISE_FORMATS as readonly string[]).includes(v);
const isLang = (v: unknown): v is RealiseLang => v === "lv" || v === "ru" || v === "en";

/** The record from the idea's details (anything malformed = none). */
export function realiseRecordOf(details: unknown): RealiseRecord | null {
  const r = (details as { realise?: unknown } | null)?.realise;
  if (!r || typeof r !== "object") return null;
  const o = r as Record<string, unknown>;
  if (!isRealiseFormat(o.kind) || typeof o.postId !== "string" || typeof o.by !== "string") return null;
  const str = (k: string) => (typeof o[k] === "string" && o[k] ? (o[k] as string) : null);
  return {
    kind: o.kind, at: str("at") ?? new Date(0).toISOString(), by: o.by, postId: o.postId, language: isLang(o.language) ? o.language : "lv",
    jobId: str("jobId"), projectId: str("projectId"), error: str("error"),
    speech: o.speech === "ok" || o.speech === "no_speech" || o.speech === "failed" ? o.speech : null,
  };
}

/** Post states that mean «готово к работе» (the draft exists, nobody is writing it now). */
const READY_POST = new Set(["draft", "ready", "pending_approval", "approved", "scheduled", "rejected", "needs_fix", "publishing"]);

export type JobView = { status: "running"; stage: string; note?: string; progress?: number; elapsedSec: number } | { status: "done"; elapsedSec: number } | { status: "error"; message: string } | null;

/**
 * The state from its parts. `post`: the linked post (null = gone); `job`: the Reels build as the server knows it right now (null = the server
 * does not know it: finished long ago or lost in a restart); `phase`: the carousel's last step. An idea with a post but no record (made
 * before «Реализовать», by the autopilot or the studio) is «ready» by its post.
 */
export function realiseStateOf(i: {
  /** the idea: a post opened from here comes back to the plan (`?returnTo=`, owner 12.12: it said «← Календарь») */
  ideaId?: string | null;
  ideaFormat: RealiseFormat; postId: string | null; rec: RealiseRecord | null;
  post: { id: string; status: string; error?: string | null; updatedAt?: Date | string | null } | null;
  job?: JobView; phase?: string | null; now?: number;
}): RealiseState {
  const now = i.now ?? Date.now();
  const rec = i.rec;
  const kind = rec?.kind ?? (i.postId ? i.ideaFormat : null);
  const postId = i.post?.id ?? rec?.postId ?? i.postId ?? null;
  const projectId = rec?.projectId ?? null;
  const open = (pid: string | null) => (kind === "reel" && projectId ? `/content/video/${projectId}` : pid ? realisePostHref(pid, i.ideaId) : null);
  if (!rec && !i.postId) return { status: "idle", kind: null, postId: null, projectId: null, openHref: null };
  if (i.post?.status === "published") return { status: "published", kind, postId, projectId, openHref: open(postId) };
  const since = rec ? Math.max(0, Math.round((now - Date.parse(rec.at)) / 1000)) : null;
  if (rec?.kind === "reel" && !projectId) {
    if (rec.error) return { status: "failed", kind, postId, projectId, message: rec.error, openHref: null };
    const j = i.job;
    if (j?.status === "running") return { status: "working", kind, postId, projectId, stage: j.stage, note: j.note ?? null, progress: j.progress ?? null, elapsedSec: j.elapsedSec, openHref: null };
    // finished: the caller links the project and asks again; until then it is still «working» (a second at most)
    if (j?.status === "done") return { status: "working", kind, postId, projectId, stage: "save", progress: 1, elapsedSec: j.elapsedSec, openHref: null };
    if (j?.status === "error") return { status: "failed", kind, postId, projectId, message: j.message, openHref: null };
    return { status: "failed", kind, postId, projectId, message: REALISE_LOST, openHref: null };
  }
  if (!i.post) return rec?.error ? { status: "failed", kind, postId: null, projectId, message: rec.error, openHref: null } : { status: "idle", kind: null, postId: null, projectId: null, openHref: null };
  if (i.post.status === "generating") return { status: "working", kind, postId, projectId, stage: i.phase ?? "compose", elapsedSec: since, openHref: open(postId) };
  if (i.post.status === "failed") return { status: "failed", kind, postId, projectId, message: i.post.error ?? null, openHref: open(postId) };
  if (READY_POST.has(i.post.status)) return { status: "ready", kind, postId, projectId, openHref: open(postId), speech: rec?.speech ?? null };
  return { status: "ready", kind, postId, projectId, openHref: open(postId) };
}

/** A post made by «Реализовать»: its «Назад» leads to the plan (the idea open), where the person came from — never «← Календарь». */
export const realisePostHref = (postId: string, ideaId?: string | null) =>
  `/content/posts/${postId}${ideaId ? `?returnTo=${encodeURIComponent(`/content/plan?idea=${ideaId}`)}` : ""}`;

/**
 * The words of the work in progress (owner 12.12: at the server's «plaques» step, 78–99 %, the screen said «Читаю видео и беру кадры»):
 * EVERY stage of the «Новый ролик» build has its own text (the same keys as /content/video), the carousel its phases.
 */
const REEL_STAGE_KEY = {
  prepare: "montage.start.wp1.stage.prepare",
  speech: "montage.start.wp1.stage.speech",
  choose: "montage.start.wp1.stage.choose",
  render: "montage.start.wp1.stage.render",
  save: "montage.start.wp1.stage.save",
  plaques: "montage.start.wp1.stage.plaques",
} as const satisfies Record<Stage, string>;
const CAROUSEL_STAGE_KEY: Record<string, string> = {
  brief: "content.realise.phase.brief", compose: "content.realise.phase.compose", images: "content.realise.phase.images", checks: "content.realise.phase.checks", done: "content.realise.phase.checks",
};
export function realiseStageKey(st: Pick<RealiseState, "kind" | "stage">): string {
  if (st.kind === "reel") return (REEL_STAGE_KEY as Record<string, string>)[st.stage ?? ""] ?? REEL_STAGE_KEY.prepare;
  return CAROUSEL_STAGE_KEY[st.stage ?? ""] ?? CAROUSEL_STAGE_KEY.compose!;
}

/**
 * The photos preselected for a carousel / post (owner 12.12: the Reels videos came «Подобрано по идее», the carousel 0 photos). The plan's
 * own pick first (the idea's materials / its automatic pool pick, already checked); else the photos of this screen whose title, AI
 * description or tags share a subject with the idea (title, hook, the request text), best first. A photo that shares nothing is never
 * preselected; sensitive / possibly-minors photos never are. The person sees the pick and may change it.
 */
export function suggestRealisePhotos(i: {
  planPick: string[];
  photos: Array<{ assetId: string; text: string; safe: boolean }>;
  topic: string;
  max?: number;
}): string[] {
  const max = i.max ?? 6;
  const offered = new Set(i.photos.map((p) => p.assetId));
  const own = [...new Set(i.planPick.filter((id) => offered.has(id)))];
  if (own.length) return own.slice(0, Math.max(max, 10));
  return i.photos.map((p, n) => ({ id: p.assetId, safe: p.safe, fit: topicScore(i.topic, p.text), n }))
    .filter((x) => x.safe && x.fit >= 1)
    .sort((a, b) => b.fit - a.fit || a.n - b.n)
    .slice(0, max).map((x) => x.id);
}

/** A video this long or longer is never offered as b-roll in the preselection (only as the main one). */
export const BROLL_MAX_SEC = 240;
export type SuggestVideo = { id: string; durationSec: number | null; bytes: number; width?: number | null; height?: number | null; sha?: string | null; speechWords?: number };

/** The same footage: the same file hash, or the same duration (±0.5 s) and the same aspect (unknown size = no objection). */
export function sameFootage(a: SuggestVideo, b: SuggestVideo): boolean {
  if (a.sha && b.sha) return a.sha === b.sha;
  if (a.durationSec == null || b.durationSec == null || Math.abs(a.durationSec - b.durationSec) > 0.5) return false;
  if (a.width && a.height && b.width && b.height) return Math.abs(a.width / a.height - b.width / b.height) <= 0.02;
  return true;
}

/**
 * The videos preselected for a Reels (owner 12.12: IMG_2573.MP4 came as the main video AND its 51 MB compressed copy video.mp4 as b-roll):
 * never two copies of the same footage (the original = the larger file stays; same size: the first), and a 4+ minute video is never
 * b-roll (the main one — the talking / longest — may be that long). The order of the plan's pick is kept. The person may change it.
 */
export function suggestRealiseVideos(cands: readonly SuggestVideo[]): string[] {
  const kept: SuggestVideo[] = [];
  for (const c of cands) {
    const i = kept.findIndex((k) => sameFootage(k, c));
    if (i < 0) kept.push(c);
    else if (c.bytes > kept[i]!.bytes) kept[i] = c;
  }
  const main = pickMain(kept.map((v) => ({ key: v.id, kind: "material" as const, name: v.id, bytes: v.bytes, duration: v.durationSec, ...(v.speechWords ? { speechWords: v.speechWords } : {}) } as never)));
  return kept.filter((v) => v.id === main || (v.durationSec ?? 0) < BROLL_MAX_SEC).map((v) => v.id);
}

/**
 * The words of the idea's brief that are for the machine, not the person (language rules, «не выдумывай…», the old «Смысл крючка (…)»):
 * removed from a stored / restored request text. The server adds its own instructions when it sends the request (`ideaMachineLines`).
 */
export function humanRequestText(text: string): string {
  const out = text
    .split("\n")
    .filter((l) => !/^\s*(?:Язык поста|Ieraksta valoda|Post language)\s*:/iu.test(l) && !/^\s*(?:Тема и крючок выше|Tēma un ievads iepriekš|The topic and hook above)/iu.test(l))
    .map((l) => l.replace(/Смысл крючка\s*\([^)]*\)\s*:/u, "Крючок:")
      .replace(/\s*(?:Не выдумывай цены(?:, сроки)? и обещания\.|Neizdomā cenas(?:, termiņus)? un solījumus\.|Do not invent prices or promises\.)\s*$/iu, ""))
    .join("\n");
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

/** The request as the builders get it: the person's text + the machine lines, within `max` characters (the lines are never cut off). */
export function withMachineLines(human: string, machine: string, max: number): string {
  if (!machine) return human.slice(0, max);
  return `${human.slice(0, Math.max(0, max - machine.length - 1))}\n${machine}`.trim();
}

/** Said when the server lost a running build (a restart): the person starts it again, the pick is kept. */
export const REALISE_LOST = "lost";

/** May «Сделать» start (again)? Never while it runs; again only after a failure (a finished draft is opened, not made twice). */
export const mayStart = (st: Pick<RealiseState, "status">) => st.status === "idle" || st.status === "failed";

/** What each format needs from the picker: a Reels needs a video, a post / story a photo, a carousel may be typographic. */
export function pickProblem(format: RealiseFormat, picked: { photos: number; videos: number }): "need_video" | "need_photo" | null {
  if (format === "reel") return picked.videos ? null : "need_video";
  if (format === "post" || format === "story") return picked.photos ? null : "need_photo";
  return null;
}

/** sessionStorage key of the realise screen of one idea: the pick, the text and the format survive a reload / «назад». */
export const realiseDraftKey = (ideaId: string) => `gp-realise:${ideaId}`;
export type RealiseDraft = { format: RealiseFormat; request: string; language: RealiseLang; photos: string[]; videos: string[]; main: string | null; edited: boolean;
  /** Reels: the language spoken in the video («Язык видео»), apart from the captions' `language` */
  speech?: RealiseLang | null;
  /** «Язык видео» was tapped by the person (else it follows the language heard in the clips, live 13.12) */
  speechMine?: boolean;
  /** Reels (owner 13.12): the person's taps on the clips (material id → talks / only the picture) */
  roles?: Record<string, "speaking" | "broll"> };
export function readRealiseDraft(raw: string | null): RealiseDraft | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw) as Partial<RealiseDraft>;
    if (!isRealiseFormat(o.format) || typeof o.request !== "string" || !isLang(o.language)) return null;
    const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 20) : []);
    return { format: o.format, request: humanRequestText(o.request).slice(0, 4000), language: o.language, photos: ids(o.photos), videos: ids(o.videos), main: typeof o.main === "string" ? o.main : null, edited: o.edited === true, speech: isLang(o.speech) ? o.speech : null,
      ...(o.speechMine === true ? { speechMine: true } : {}),
      ...(o.roles && typeof o.roles === "object" ? { roles: Object.fromEntries(Object.entries(o.roles).filter((e): e is [string, "speaking" | "broll"] => e[1] === "speaking" || e[1] === "broll").slice(0, 20)) } : {}) };
  } catch { return null; }
}

/** «Реализовать»: the one screen of an idea (plan board, plan list, calendar, studio links); `format` preselects another format than the idea's. */
export const realiseHref = (ideaId: string, format?: RealiseFormat | null) => `/content/plan/realise/${encodeURIComponent(ideaId)}${format ? `?format=${format}` : ""}`;

/** A line of a machine brief (shot lists, timings, «Hook (0–3 s)», «Beat 1», «Kadrs…»): never shown in «Что сделать». */
const MACHINE_LINE = /(?:reel brief|^\s*hook\b|\bbeat\s*\d|shots? needed|on-screen text|\(\d+\s*[–-]\s*\d+\s*(?:s|с|sek)\)|^\s*\d+\s*с\s+—|сценарий ролика|слайды:|кадры сторис|^\s*(?:тема|tēma|topic)\s*:|черновик подписи|призыв\s*(?:\(|:))/iu;
const CYRILLIC = /[Ѐ-ӿ]/u;
const clipSentence = (s: string, max = 220) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/**
 * Round 2: «Что смонтировать / Что сделать» shows the idea in the person's words — its title and 1–3 plain sentences in the screen's
 * language — never the raw technical brief («Reel brief… Hook (0–3 s)… Beat 1…»). The brief itself stays on the server as hidden context
 * (`realiseIdea` adds it). `uiCyrillic`: the screen speaks Russian, so only Russian sentences of the idea are taken; `formatLine` is the
 * screen's own plain sentence for the format, used when the idea has nothing plain to say.
 */
export function plainIdeaRequest(i: { title: string; hook?: string | null; details?: Record<string, unknown> | null }, o: { uiCyrillic: boolean; formatLine: string }): string {
  const d = (i.details ?? {}) as { angle?: unknown; why?: unknown; audience?: unknown };
  const sameScript = (s: string) => (o.uiCyrillic ? CYRILLIC.test(s) : !CYRILLIC.test(s));
  const sentences: string[] = [];
  for (const raw of [d.angle, i.hook, d.why]) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    for (const line of raw.split(/\n+/)) {
      const l = line.replace(/\s+/g, " ").trim();
      if (!l || MACHINE_LINE.test(l) || !sameScript(l)) continue;
      for (const s of l.split(/(?<=[.!?…])\s+/u)) if (s.trim() && sentences.length < 3 && !sentences.includes(s.trim())) sentences.push(clipSentence(s.trim()));
    }
    if (sentences.length >= 2) break;
  }
  const title = i.title.replace(/\s+/g, " ").trim().replace(/[.:;,\s]+$/u, "");
  const body = sentences.length ? sentences.slice(0, 3).join(" ") : o.formatLine;
  return `${title}.\n${body}`.trim();
}
