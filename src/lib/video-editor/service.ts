/**
 * Server side of the video editor (package V). The footage never gets here: only the montage document (versions),
 * the exported MP4 (an asset) and the link to a Reels post. Every function takes the session and checks `can()` itself:
 * business scope (`session.businesses`), `content.write` for changes. Feature flag `content.video` is checked by pages and routes.
 */
import { and, desc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { HttpError, type Session } from "@/lib/auth";
import { assertCan, can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { SYSTEM, mutate, userActor } from "@/lib/mutate";
import type { Business } from "@/lib/db/schema";
import type { VideoProject, VideoVersion, VideoVersionSource } from "@/lib/db/schema";
import { getAsset, storeSystemAsset } from "@/lib/assets";
import { Q, enqueue } from "@/lib/queue";
import { createPost, isLocked, getBrand, logEvent } from "@/lib/posts";
import { cancelQueued, cancelPublishJobs } from "@/lib/content/publish/deliveries";
import { VIDEO_LIMITS } from "./limits";
import { t } from "@/i18n";
import { docSummary, parseDoc, type MontageDoc } from "./doc";
import { buildManualPack, type ManualPack } from "./manual-pack";
import { brandMontageStyle, frameFromPack } from "./brand-style";
import { stylePackOf, aiNotesOf } from "@/lib/content/carousel/brand";
import { VIDEO_VERSION_SOURCES } from "@/lib/db/schema/video";
import { defaultTrackOf, trackBelongs } from "./music-library";

/** Key-order-independent JSON (jsonb does not keep the key order). */
function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v);
}

const NOT_FOUND = () => new HttpError(404, "Проект не найден");

/** A music reference (`music.trackId`) must point to a live track of THIS business; anything else is dropped (the name stays as a hint). */
async function withCheckedMusic(doc: MontageDoc, business: Business): Promise<MontageDoc> {
  const id = doc.music?.trackId;
  if (!id || (await trackBelongs(id, business))) return doc;
  const { trackId: _drop, ...music } = doc.music!;
  void _drop;
  return { ...doc, music };
}

/**
 * Brands never mix: an insert (own material over the montage) and the stored source must be materials of this business (or common);
 * a reference to anything else is dropped before the version is stored.
 */
async function withCheckedMaterials(doc: MontageDoc, business: Business): Promise<MontageDoc> {
  const ids = [...new Set([...(doc.inserts ?? []).map((x) => x.assetId), ...(doc.sourceAssetId ? [doc.sourceAssetId] : [])])];
  if (!ids.length) return doc;
  const rows = await db().select({ assetId: schema.materialItems.assetId, business: schema.materialItems.business, kind: schema.materialItems.kind })
    .from(schema.materialItems).where(and(inArray(schema.materialItems.assetId, ids), isNull(schema.materialItems.deletedAt)));
  const ok = new Set(rows.filter((r) => (!r.business || r.business === business) && (r.kind === "photo" || r.kind === "video")).map((r) => r.assetId));
  const inserts = doc.inserts?.filter((x) => ok.has(x.assetId));
  const next = { ...doc, ...(doc.inserts ? { inserts } : {}) };
  if (doc.sourceAssetId && !ok.has(doc.sourceAssetId)) delete next.sourceAssetId;
  return next;
}

/** 404 while the flag `content.video` is off (the demo has it on). */
export async function assertVideoEnabled(): Promise<void> {
  if ((await loadFeatureFlags())["content.video"] !== true) throw new HttpError(404, "Раздел «Монтаж» пока выключен.");
}

const sees = (s: Session, business: Business) => s.businesses.includes(business) && can(s, "nav.marketing");

/** Project the person may see (business scope); 404 for everything else, so the id does not leak. */
export async function getProject(s: Session, id: string): Promise<VideoProject> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw NOT_FOUND();
  const [p] = await db().select().from(schema.videoProjects).where(eq(schema.videoProjects.id, id));
  if (!p || p.deletedAt || !sees(s, p.business)) throw NOT_FOUND();
  return (await dropDeadPostLinks([p]))[0]!;
}

/**
 * Redesign 13.12 (dead ends): a project whose post was deleted kept the post's id, so «К посту» and «Reels-пост» led to a 404.
 * The link is dropped where it is read (the post is gone for good): the editor then offers «Создать пост Reels» and the list shows no chip.
 */
export async function dropDeadPostLinks<T extends { id: string; postId: string | null }>(rows: T[]): Promise<T[]> {
  const ids = [...new Set(rows.map((r) => r.postId).filter((x): x is string => !!x))];
  if (!ids.length) return rows;
  const alive = new Set((await db().select({ id: schema.posts.id }).from(schema.posts).where(inArray(schema.posts.id, ids))).map((r) => r.id));
  const dead = rows.filter((r) => r.postId && !alive.has(r.postId));
  if (!dead.length) return rows;
  await db().update(schema.videoProjects).set({ postId: null }).where(and(inArray(schema.videoProjects.id, dead.map((r) => r.id)), inArray(schema.videoProjects.postId, dead.map((r) => r.postId!))));
  return rows.map((r) => (r.postId && !alive.has(r.postId) ? { ...r, postId: null } : r));
}
const writable = async (s: Session, id: string) => {
  const p = await getProject(s, id);
  assertCan(s, "content.write", { business: p.business }, "Недостаточно прав для монтажа видео.");
  if (p.status === "archived") throw new HttpError(409, "Проект в архиве: верните его из архива, чтобы править.");
  return p;
};

export async function listProjects(s: Session, opts: { business?: Business | null; includeArchived?: boolean } = {}) {
  const biz = s.businesses.filter((b) => !opts.business || b === opts.business);
  if (!biz.length || !can(s, "nav.marketing")) return [];
  const rows = await db().select().from(schema.videoProjects)
    .where(and(sql`${schema.videoProjects.business} in ${biz}`, isNull(schema.videoProjects.deletedAt), opts.includeArchived ? undefined : sql`${schema.videoProjects.status} <> 'archived'`))
    .orderBy(desc(schema.videoProjects.updatedAt)).limit(100);
  return dropDeadPostLinks(rows);
}

export type CreateInput = { business: Business; title: string; source?: { name: string; bytes: number; durationSec: number }; language?: "lv" | "ru" | "en"; doc: unknown;
  /** the first version's note (the server build writes what it made: pieces, b-roll, words) */
  note?: string };

export async function createProject(s: Session, input: CreateInput): Promise<VideoProject> {
  assertCan(s, "content.write", { business: input.business }, "Недостаточно прав для монтажа видео.");
  const parsed = parseDoc(input.doc);
  if (!parsed.ok) throw new HttpError(400, parsed.error);
  parsed.doc = await withCheckedMaterials(await withCheckedMusic(parsed.doc, input.business), input.business);
  if (input.source) {
    // the editor opens the file in the browser whole: a bigger one is shrunk on the server by «Смонтировать» + «не резать» (kept whole)
    if (input.source.bytes > VIDEO_LIMITS.maxBytes) throw new HttpError(413, t("montage.whole.fileTooBig", { name: input.source.name, mb: Math.round(VIDEO_LIMITS.maxBytes / 1024 ** 2) }));
    if (input.source.durationSec > VIDEO_LIMITS.maxWholeSeconds + 0.05) throw new HttpError(413, t("montage.whole.editorTooLong", { min: VIDEO_LIMITS.maxWholeSeconds / 60 }));
  }
  if (parsed.doc.duration > VIDEO_LIMITS.maxWholeSeconds + 0.05) throw new HttpError(413, t("montage.whole.editorTooLong", { min: VIDEO_LIMITS.maxWholeSeconds / 60 }));
  return db().transaction(async (tx) => {
    const [p] = await tx.insert(schema.videoProjects).values({
      business: input.business, title: input.title.trim().slice(0, 120) || input.source?.name.replace(/\.[^.]+$/, "").slice(0, 120) || "Новый ролик",
      sourceName: input.source?.name.slice(0, 200) ?? null, sourceBytes: input.source?.bytes ?? null, durationSec: parsed.doc.duration,
      speechLanguage: input.language ?? parsed.doc.speechLanguage ?? null, currentVersion: 1, createdBy: s.userId,
    }).returning();
    await tx.insert(schema.videoVersions).values({ projectId: p.id, version: 1, doc: parsed.doc as Record<string, unknown>, source: "import", note: input.note?.slice(0, 200) || "Начало проекта", createdBy: s.userId });
    await mutate(tx, { entityType: "video_project", entityId: p.id, action: "create", actor: userActor(s.userId), changes: { title: [null, p.title], business: [null, p.business] } });
    return p;
  });
}

/**
 * «Только титры» for one pool video (08.12): a project from that video as is — no AI, no cut, no autoMontage; the editor opens it with
 * `?captions=1`, gets the words (stored server words first) and builds the brand captions. The video must fit the editor's limits
 * (it is opened in the browser); a longer one goes through «Собрать черновик». A video material of this business (or «Общее») only.
 */
export async function createCaptionsProjectFromAsset(s: Session, input: { business: Business; assetId: string; language?: "lv" | "ru" | "en" }): Promise<{ id: string; url: string }> {
  const { materialOfAsset } = await import("@/lib/pool/gate");
  const m = await materialOfAsset(input.assetId);
  if (!m || m.kind !== "video" || !can(s, "pool.read", { type: "material", business: m.business })) throw new HttpError(404, "Видео не найдено в материалах.");
  // lead 09.12: the project takes the business of its video, never the screen's / header's default; «Общее» takes the one asked for
  input = { ...input, business: m.business ?? input.business };
  assertCan(s, "content.write", { business: input.business }, "Недостаточно прав для монтажа видео.");
  const a = await getAsset(input.assetId);
  if (!a || a.kind !== "video" || a.deletedAt) throw new HttpError(404, "Видео не найдено в материалах.");
  // the editor downloads this very file: a lost one is fetched again from Telegram, else a human 410 before a project is made (owner 12.12)
  const { checkOriginals } = await import("@/lib/pool/originals");
  if ((await checkOriginals([a])).get(a.id) === "lost") throw new HttpError(410, t("montage.lost.file", { name: a.originalName ?? "video" }));
  const duration = +(a.durationSec ?? 0).toFixed(3);
  if (duration <= 0) throw new HttpError(400, "Не удалось узнать длину видео.");
  const defaults = await projectDefaults(input.business);
  // «Титры» on a pool video card: no language picked — the brand's first language (HomeStory LV), as on the start screen
  const language = input.language ?? await brandSpeechLanguage(input.business);
  // a language picked by the person (the «Новый ролик» pair) is confirmed; the brand default (pool card «Титры») is not
  const doc = { speechLanguage: language, speechLanguageConfirmed: input.language !== undefined, duration, cuts: [], words: [], cards: [], overlays: [], zooms: [], captionOff: [], style: defaults.style, frame: defaults.frame, ...startMusic(defaults), sourceAssetId: a.id };
  const name = (a.originalName ?? "video.mp4").slice(0, 200);
  const p = await createProject(s, { business: input.business, title: name.replace(/\.[^.]+$/, ""), source: { name, bytes: a.bytes, durationSec: duration }, language, doc });
  return { id: p.id, url: `/content/video/${p.id}?source=${a.id}` };
}

/** The speech language a new project of this business starts with: the brand's first language (as the start screen preselects). */
async function brandSpeechLanguage(business: Business): Promise<"lv" | "ru" | "en"> {
  const { getBrand } = await import("@/lib/posts");
  const l = (await getBrand(business)).defaultLanguages[0];
  return l === "lv" || l === "en" ? l : "ru";
}

export type SaveInput = { doc: unknown; baseVersion: number; source?: VideoVersionSource; note?: string | null; aiRunId?: string | null };

/**
 * Saves the document as the next version. `baseVersion` must be the version the editor started from: a second window
 * that saved in between gets 409 instead of silently overwriting. An unchanged document does not create a version.
 */
export async function saveVersion(s: Session, projectId: string, input: SaveInput): Promise<{ version: number; changed: boolean }> {
  const project = await writable(s, projectId);
  const parsed = parseDoc(input.doc);
  if (!parsed.ok) throw new HttpError(400, parsed.error);
  parsed.doc = await withCheckedMaterials(await withCheckedMusic(parsed.doc, project.business), project.business);
  if (parsed.doc.duration > VIDEO_LIMITS.maxWholeSeconds + 0.05) throw new HttpError(413, t("montage.whole.editorTooLong", { min: VIDEO_LIMITS.maxWholeSeconds / 60 }));
  const source = VIDEO_VERSION_SOURCES.includes(input.source as never) ? (input.source as VideoVersionSource) : "edit";
  return db().transaction(async (tx) => {
    const [p] = await tx.select().from(schema.videoProjects).where(eq(schema.videoProjects.id, projectId)).for("update");
    if (!p) throw NOT_FOUND();
    if (p.currentVersion !== input.baseVersion) throw new HttpError(409, `Проект уже изменён в другом окне (версия ${p.currentVersion}). Откройте его заново.`);
    const [cur] = await tx.select().from(schema.videoVersions).where(and(eq(schema.videoVersions.projectId, projectId), eq(schema.videoVersions.version, p.currentVersion)));
    if (cur && canon(cur.doc) === canon(parsed.doc)) return { version: p.currentVersion, changed: false };
    const version = p.currentVersion + 1;
    await tx.insert(schema.videoVersions).values({ projectId, version, doc: parsed.doc as Record<string, unknown>, source, note: input.note?.slice(0, 200) ?? null, aiRunId: input.aiRunId ?? null, createdBy: s.userId });
    await tx.update(schema.videoProjects).set({ currentVersion: version, durationSec: parsed.doc.duration, speechLanguage: parsed.doc.speechLanguage ?? p.speechLanguage, updatedAt: new Date() }).where(eq(schema.videoProjects.id, projectId));
    // keep the newest `maxVersions`; the version an export was made from is kept too
    await tx.execute(sql`delete from video_versions where project_id = ${projectId}
      and version <= ${version - VIDEO_LIMITS.maxVersions} and version is distinct from ${p.exportedVersion}`);
    await mutate(tx, { entityType: "video_project", entityId: projectId, actor: userActor(s.userId), changes: { version: [p.currentVersion, version] } });
    return { version, changed: true };
  });
}

export async function listVersions(s: Session, projectId: string) {
  await getProject(s, projectId);
  const rows = await db().select().from(schema.videoVersions).where(eq(schema.videoVersions.projectId, projectId)).orderBy(desc(schema.videoVersions.version)).limit(VIDEO_LIMITS.maxVersions);
  return rows.map((v) => {
    const p = parseDoc(v.doc);
    return { version: v.version, source: v.source, note: v.note, createdAt: v.createdAt, createdBy: v.createdBy, summary: p.ok ? docSummary(p.doc) : null };
  });
}

export async function getVersion(s: Session, projectId: string, version: number): Promise<{ project: VideoProject; version: VideoVersion; doc: MontageDoc }> {
  const project = await getProject(s, projectId);
  const [v] = await db().select().from(schema.videoVersions).where(and(eq(schema.videoVersions.projectId, projectId), eq(schema.videoVersions.version, version)));
  if (!v) throw new HttpError(404, "Такой версии нет.");
  const parsed = parseDoc(v.doc);
  if (!parsed.ok) throw new HttpError(422, parsed.error);
  return { project, version: v, doc: parsed.doc };
}

/** Back to an old version = a NEW version with the old content (history is never rewritten). */
export async function revertToVersion(s: Session, projectId: string, version: number, baseVersion: number): Promise<{ version: number }> {
  const { doc } = await getVersion(s, projectId, version);
  const r = await saveVersion(s, projectId, { doc, baseVersion, source: "revert", note: `Возврат к версии ${version}` });
  return { version: r.version };
}

export async function renameProject(s: Session, id: string, title: string): Promise<void> {
  const p = await writable(s, id);
  const name = title.trim().slice(0, 120);
  if (!name) throw new HttpError(400, "Название не может быть пустым.");
  await db().transaction(async (tx) => {
    await tx.update(schema.videoProjects).set({ title: name, updatedAt: new Date() }).where(eq(schema.videoProjects.id, id));
    await mutate(tx, { entityType: "video_project", entityId: id, actor: userActor(s.userId), changes: { title: [p.title, name] } });
  });
}

export async function archiveProject(s: Session, id: string, archived: boolean): Promise<void> {
  const p = await getProject(s, id);
  assertCan(s, "content.write", { business: p.business });
  await db().transaction(async (tx) => {
    await tx.update(schema.videoProjects).set({ status: archived ? "archived" : "draft", updatedAt: new Date() }).where(eq(schema.videoProjects.id, id));
    await mutate(tx, { entityType: "video_project", entityId: id, actor: userActor(s.userId), changes: { status: [p.status, archived ? "archived" : "draft"] } });
  });
}

/**
 * Library «Удалить» (owner 13.12): soft delete — the project leaves every list and the editor, «Отменить» brings it back.
 * The footage (pool materials, the exported MP4 asset) is never touched. A project of a published / scheduled post is not deleted.
 */
export async function deleteProject(s: Session, id: string, deleted: boolean): Promise<void> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw NOT_FOUND();
  const [p] = await db().select().from(schema.videoProjects).where(eq(schema.videoProjects.id, id));
  if (!p || !sees(s, p.business) || (!deleted && !p.deletedAt) || (deleted && p.deletedAt)) throw NOT_FOUND();
  assertCan(s, "content.write", { business: p.business }, "Недостаточно прав для монтажа видео.");
  if (deleted && p.postId) {
    const [post] = await db().select({ status: schema.posts.status }).from(schema.posts).where(eq(schema.posts.id, p.postId));
    if (post && isLocked(post.status)) throw new HttpError(409, t("content.libMenu.videoLocked"));
  }
  const at = deleted ? new Date() : null;
  await db().transaction(async (tx) => {
    await tx.update(schema.videoProjects).set({ deletedAt: at }).where(eq(schema.videoProjects.id, id));
    await mutate(tx, { entityType: "video_project", entityId: id, action: deleted ? "delete" : "update", actor: userActor(s.userId), changes: { deletedAt: [deleted ? null : "set", at ? at.toISOString() : null] } });
  });
}

/** Library «Дублировать»: a new project of the same business from the current version of this one (no post link, no export). */
export async function duplicateProject(s: Session, id: string): Promise<{ id: string }> {
  const p = await getProject(s, id);
  const [v] = await db().select().from(schema.videoVersions).where(and(eq(schema.videoVersions.projectId, id), eq(schema.videoVersions.version, p.currentVersion)));
  if (!v) throw new HttpError(409, t("content.libMenu.noVersion"));
  const copy = await createProject(s, { business: p.business, title: t("content.libMenu.copyTitle", { title: p.title }).slice(0, 120), language: (p.speechLanguage as "lv" | "ru" | "en" | null) ?? undefined, doc: v.doc,
    note: t("content.libMenu.copyNote") });
  if (p.sourceName) await db().update(schema.videoProjects).set({ sourceName: p.sourceName, sourceBytes: p.sourceBytes }).where(eq(schema.videoProjects.id, copy.id));
  return { id: copy.id };
}

// ------------------------------------------------------------------ link to a Reels post

/** Attach to an existing Reels draft of the same business, or create an empty Reels draft (manual mode, no AI job). */
export async function linkToPost(s: Session, projectId: string, input: { postId?: string | null; create?: boolean }): Promise<{ postId: string }> {
  const p = await writable(s, projectId);
  let postId = input.postId ?? null;
  if (postId) {
    const [post] = await db().select().from(schema.posts).where(eq(schema.posts.id, postId));
    if (!post || post.business !== p.business) throw new HttpError(404, "Пост не найден в этом бизнесе.");
    if (post.format !== "reel") throw new HttpError(400, "К видео можно привязать только пост формата Reels.");
    if (isLocked(post.status)) throw new HttpError(409, "Пост уже запланирован или опубликован: привязать к нему новое видео нельзя.");
  } else if (input.create) {
    const brief = `Видео «${p.title}» (монтаж в панели).`;
    const post = await createPost({ format: "reel", business: p.business, brief, autoGenerate: false, userId: s.userId, language: (p.speechLanguage as "lv" | "ru" | "en" | null) ?? undefined });
    postId = post.id;
    await captionFromTranscript(post.id, p.id, p.currentVersion);
  } else throw new HttpError(400, "Укажите пост или создайте новый.");
  await db().transaction(async (tx) => {
    await tx.update(schema.videoProjects).set({ postId, updatedAt: new Date() }).where(eq(schema.videoProjects.id, projectId));
    await mutate(tx, { entityType: "video_project", entityId: projectId, actor: userActor(s.userId), changes: { postId: [p.postId, postId] } });
  });
  await logEvent(postId!, "video_linked", `Видео «${p.title}» (проект монтажа)`, s.userId);
  // the export made before the link goes to the post as well
  if (p.exportAssetId) await pushExportToPost(postId!, p.exportAssetId, s.userId);
  return { postId: postId! };
}

/** What the person says in the video (the words of the montage), for the caption of a new Reels post. */
async function transcriptOf(projectId: string, version: number): Promise<string> {
  const [v] = await db().select().from(schema.videoVersions).where(and(eq(schema.videoVersions.projectId, projectId), eq(schema.videoVersions.version, version)));
  const d = v ? parseDoc(v.doc) : null;
  return d?.ok ? d.doc.words.map((w) => w.text).join(" ").replace(/\s+/g, " ").trim().slice(0, 4000) : "";
}

/** What is said in the project's current version (for the caption of «Выложить» on the video screen); the person must see the project. */
export async function projectTranscript(s: Session, projectId: string): Promise<string> {
  const p = await getProject(s, projectId);
  return transcriptOf(p.id, p.currentVersion);
}

/**
 * A new Reels post made from the editor gets its caption and hashtags from the speech of the video when the AI is connected;
 * otherwise (or on any failure) the draft stays empty for the person to fill. Never throws: the link must not depend on the AI.
 */
export async function captionFromTranscript(postId: string, projectId: string, version: number): Promise<void> {
  try {
    const { aiReady, generatePost } = await import("@/lib/ai");
    const transcript = await transcriptOf(projectId, version);
    if (!transcript || !(await aiReady())) return;
    const post = await db().select().from(schema.posts).where(eq(schema.posts.id, postId)).then((r) => r[0]);
    if (!post) return;
    const brand = await getBrand(post.business);
    const g = await generatePost({ format: "reel", language: post.language, brief: post.brief, assets: [{ index: 0, kind: "video", description: null, transcript }], brand, previous: null, images: [] });
    await db().update(schema.posts).set({ caption: g.caption, hashtags: g.hashtags, pillar: g.pillar, updatedAt: new Date() }).where(and(eq(schema.posts.id, postId), eq(schema.posts.caption, "")));
    await logEvent(postId, "generated", "Подпись составлена по речи в видео");
  } catch (e) {
    console.error("[video] caption from transcript", e instanceof Error ? e.message : "failed");
  }
}

/** Reels posts of this business that can take the video (not scheduled/published). */
export async function linkablePosts(s: Session, business: Business) {
  if (!sees(s, business)) return [];
  const rows = await db().select({ id: schema.posts.id, brief: schema.posts.brief, status: schema.posts.status, caption: schema.posts.caption, createdAt: schema.posts.createdAt })
    .from(schema.posts).where(and(eq(schema.posts.business, business), eq(schema.posts.format, "reel"), sql`${schema.posts.status} in ('draft','ready','failed','rejected')`))
    .orderBy(desc(schema.posts.createdAt)).limit(30);
  return rows;
}

/**
 * The montage is already cut and captioned in the browser: the post gets it as its only source and the existing render
 * (`video.ts`: 1080×1920, 30 fps, loudness, faststart, cover, approval «post.publish») normalises it. No silence removal,
 * no second end card unless the person turns it on in the post.
 */
async function pushExportToPost(postId: string, assetId: string, userId: string) {
  const [post] = await db().select().from(schema.posts).where(eq(schema.posts.id, postId));
  if (!post) return;
  // Never skip silently: the screen says «отправлено», the post would keep the old video.
  if (isLocked(post.status)) throw new HttpError(409, "Пост уже в расписании — сначала снимите его с расписания");
  const { cut: _autoCut, ...rest } = (post.videoOptions ?? {}) as Partial<NonNullable<typeof post.videoOptions>>;
  void _autoCut; // the cut of the AI montage is in SOURCE time: the finished export from the editor is already cut
  // the montage is finished in the editor: no silence cut, no burned captions, no end card on top of it (old post settings included)
  const vo = { maxDurationSec: 90, ...rest, removeSilence: false, captions: false, endCard: false };
  // An approved post changes its content: the queued publication is cancelled and the render ends with «Готов» + a new approval.
  const wasApproved = post.status === "approved";
  // 09.12 (WP-2 M1): atomic — only from the status read above; a post approved/scheduled meanwhile is never overwritten (409, nothing changed)
  const [moved] = await db().update(schema.posts).set({ sourceAssetIds: [assetId], videoOptions: { ...vo, removeSilence: false, captions: false }, status: wasApproved ? "generating" : "draft", error: null, updatedAt: new Date() })
    .where(and(eq(schema.posts.id, postId), eq(schema.posts.status, post.status))).returning({ id: schema.posts.id });
  if (!moved) throw new HttpError(409, "Пост изменился, пока сохранялось видео: откройте пост и повторите.");
  if (wasApproved) { await cancelQueued(postId, "Видео заменено после одобрения"); await cancelPublishJobs(postId); }
  await logEvent(postId, "video_attached", wasApproved ? "Видео заменено: публикацию нужно согласовать заново" : "Смонтированное видео прикреплено к посту", userId);
  await appendMusicCredit(postId).catch((e: Error) => console.warn("[video] music credit", e.message.slice(0, 160)));
  await enqueue(Q.renderPost, { postId });
}

/** A catalogue track under CC BY needs its author: the line goes to the end of the caption once (owner, 06.12). */
async function appendMusicCredit(postId: string): Promise<void> {
  const [proj] = await db().select().from(schema.videoProjects).where(eq(schema.videoProjects.postId, postId)).orderBy(desc(schema.videoProjects.updatedAt)).limit(1);
  if (!proj) return;
  const [v] = await db().select().from(schema.videoVersions).where(and(eq(schema.videoVersions.projectId, proj.id), eq(schema.videoVersions.version, proj.exportedVersion ?? proj.currentVersion)));
  const d = v ? parseDoc(v.doc) : null;
  const trackId = d?.ok ? d.doc.music?.trackId : null;
  if (!trackId) return;
  const credits = await (await import("./openverse")).creditsOf([trackId]);
  if (!credits.length) return;
  const [post] = await db().select({ caption: schema.posts.caption }).from(schema.posts).where(eq(schema.posts.id, postId));
  if (!post || credits.every((c) => post.caption.includes(c))) return;
  const caption = `${post.caption.trimEnd()}\n\n${credits.join("\n")}`.trim().slice(0, 2200);
  await db().update(schema.posts).set({ caption, updatedAt: new Date() }).where(eq(schema.posts.id, postId));
}

export type ExportInput = { buf: Buffer; mime: string; name: string; version: number };

/** Stores the MP4 that the browser rendered. `version` = the document version it was made from. */
/** Post statuses where a new export replaces the post's video only on an explicit «Заменить в посте» (`toPost: true`). */
const ASK_BEFORE_REPLACE = new Set(["ready", "pending_approval", "approved"]);
/**
 * 09.12 (WP-2 P1-5/H2/M1): the export is ALWAYS kept in the project. It goes into the linked post when the post is still in work, or when
 * the person said «Заменить в посте» (`toPost: true`) for a ready/approved one; a scheduled/publishing/published post is never touched,
 * and nothing that fails on the post side after the file is stored turns the save into an error — the answer says `postUpdated: false`.
 */
export async function attachExport(s: Session, projectId: string, input: ExportInput & { toPost?: boolean }): Promise<{ assetId: string; stale: boolean; superseded?: boolean; postId: string | null; postUpdated: boolean; postSkipped?: "locked" | "asked" | "declined" | "changed"; postError?: string }> {
  const p = await writable(s, projectId);
  if (input.buf.length > VIDEO_LIMITS.maxExportBytes) throw new HttpError(413, "Видео больше 200 МБ.");
  if (!input.buf.length) throw new HttpError(400, "Файл пустой.");
  if (!Number.isInteger(input.version) || input.version < 1 || input.version > p.currentVersion) throw new HttpError(400, "Неверная версия проекта.");
  // the editor renders every saved version by itself (owner 12.12): an older render that finishes after a newer one never replaces it
  if (p.exportAssetId && p.exportedVersion !== null && input.version < p.exportedVersion) return { assetId: p.exportAssetId, stale: true, superseded: true, postId: p.postId, postUpdated: false };
  // the export is the panel's result, not footage: a hidden working file (owner 08.12), shown in the video list and on the post, never in «Материалы»
  const asset = await storeSystemAsset({ buf: input.buf, mime: input.mime || "video/mp4", name: input.name || "montage.mp4", source: "web", userId: s.userId, business: p.business });
  await db().transaction(async (tx) => {
    await tx.update(schema.videoProjects).set({ exportAssetId: asset.id, exportedVersion: input.version, exportedAt: new Date(), status: "ready", updatedAt: new Date() })
      .where(and(eq(schema.videoProjects.id, projectId), or(isNull(schema.videoProjects.exportedVersion), lte(schema.videoProjects.exportedVersion, input.version))));
    // the export's marks row is named as such (hidden from «Материалы»; the plan never takes it as footage: published-import.ts)
    await tx.update(schema.materialItems).set({ title: `Монтаж: ${p.title}`.slice(0, 120), updatedAt: new Date() }).where(and(eq(schema.materialItems.assetId, asset.id), isNull(schema.materialItems.title)));
    await mutate(tx, { entityType: "video_project", entityId: projectId, action: "export", actor: userActor(s.userId), changes: { exportedVersion: [p.exportedVersion, input.version], exportAssetId: [p.exportAssetId, asset.id] } });
  });
  const base = { assetId: asset.id, stale: input.version !== p.currentVersion, postId: p.postId };
  if (!p.postId) return { ...base, postUpdated: false };
  const [post] = await db().select({ status: schema.posts.status }).from(schema.posts).where(eq(schema.posts.id, p.postId));
  if (!post) return { ...base, postUpdated: false };
  if (isLocked(post.status)) return { ...base, postUpdated: false, postSkipped: "locked" };
  if (input.toPost === false) return { ...base, postUpdated: false, postSkipped: "declined" };
  if (input.toPost !== true && ASK_BEFORE_REPLACE.has(post.status)) return { ...base, postUpdated: false, postSkipped: "asked" };
  try { await pushExportToPost(p.postId, asset.id, s.userId); return { ...base, postUpdated: true }; }
  catch (e) { return { ...base, postUpdated: false, postSkipped: "changed", postError: e instanceof Error ? e.message : String(e) }; }
}

export async function manualPack(s: Session, projectId: string): Promise<ManualPack> {
  const p = await getProject(s, projectId);
  const asset = p.exportAssetId ? await getAsset(p.exportAssetId) : null;
  const [post] = p.postId ? await db().select().from(schema.posts).where(eq(schema.posts.id, p.postId)) : [];
  let frame: "reel" | "square" | "portrait" | "source" | null = null, seconds: number | null = null, keepWhole = false;
  const [v] = await db().select().from(schema.videoVersions).where(and(eq(schema.videoVersions.projectId, projectId), eq(schema.videoVersions.version, p.exportedVersion ?? p.currentVersion)));
  const d = v ? parseDoc(v.doc) : null;
  if (d?.ok) { frame = d.doc.frame?.format ?? "source"; seconds = docSummary(d.doc).seconds; keepWhole = d.doc.keepWhole === true; }
  return buildManualPack({ keepWhole,
    project: { id: p.id, title: p.title, currentVersion: p.currentVersion, exportedVersion: p.exportedVersion, durationSec: p.durationSec, exportedAt: p.exportedAt },
    frameFormat: frame, outputSeconds: seconds,
    asset: asset ? { id: asset.id, storageKey: asset.storageKey, bytes: asset.bytes, width: asset.width, height: asset.height, durationSec: asset.durationSec } : null,
    post: post ? { id: post.id, format: post.format, status: post.status, caption: post.caption, hashtags: post.hashtags, language: post.language } : null,
  });
}

/** The brand style pack in force for a business (code default + the owner's overrides). */
export async function stylePackFor(business: Business) {
  const b = await getBrand(business);
  const pack = stylePackOf(business, b);
  // owner, 29.11: no automatic closing card / address caption at the end of a montage, for any brand (an explicit template field still can)
  return { brand: b, pack: { ...pack, video: { ...pack.video, outro: { ...pack.video.outro, endcard: false } } }, aiNotes: aiNotesOf(b) };
}

/** Brand style for the editor: subtitles, plaques and grouping from the brand style pack. */
export async function styleForProject(business: Business) {
  const { brand: b, pack } = await stylePackFor(business);
  return brandMontageStyle({ name: b.name, colors: b.colors, typography: b.typography }, business, pack);
}

/** Defaults of a new project of this business: montage style, output frame (Reels 9:16) and music settings of the pack. */
export async function projectDefaults(business: Business) {
  const { brand: b, pack } = await stylePackFor(business);
  const track = await defaultTrackOf(business);
  return {
    style: brandMontageStyle({ name: b.name, colors: b.colors, typography: b.typography }, business, pack),
    frame: frameFromPack(pack),
    music: { volume: pack.video.music.volume, fadeIn: 1, fadeOut: 1.5, duck: pack.video.music.duck, duckLevel: pack.video.music.duckLevel },
    /** The business's default track: a new project starts with it (`startMusic`); null = the music block stays empty. */
    defaultTrack: track,
  };
}

/** The `music` part of a NEW project's document: the default track of the business with the pack's settings, or nothing. */
export function startMusic(d: Awaited<ReturnType<typeof projectDefaults>>): { music: MontageDoc["music"] } | Record<string, never> {
  return d.defaultTrack ? { music: { name: d.defaultTrack.name.slice(0, 200), trackId: d.defaultTrack.id, ...d.music } } : {};
}

// ------------------------------------------------------------------ every Reels has its montage project

/** A request about the video itself (captions, cuts, length, music, language of the titles): goes to the montage, never to a text redo. */
export const VIDEO_CHANGE_RE = /титр|субтитр|caption|subtit|монтаж|обреж|обрез|вырез|сократ|длин|ролик короче|короче ролик|видео короче|музык|звук|склейк|кадр|наезд|плашк|перевед|на латыш|на русск|на англ|латышск|tekst.*video|subtitr/iu;

/**
 * The montage project of a Reels post: the linked one, or a new one from the post's video (version 1 = the video as is, with
 * its speech words when the source material has a transcript). So the versions of the montage are always in «Видео».
 */
export async function ensureProjectForPost(postId: string, userId: string | null): Promise<{ projectId: string; url: string; created: boolean }> {
  const [linked] = await db().select().from(schema.videoProjects).where(eq(schema.videoProjects.postId, postId)).orderBy(desc(schema.videoProjects.updatedAt)).limit(1);
  const [post] = await db().select().from(schema.posts).where(eq(schema.posts.id, postId));
  if (!post || post.format !== "reel") throw new HttpError(404, "Пост Reels не найден.");
  const srcId = post.sourceAssetIds[0] ?? null;
  if (linked) return { projectId: linked.id, url: `/content/video/${linked.id}${srcId ? `?source=${srcId}` : ""}`, created: false };
  const [asset] = srcId ? await db().select().from(schema.assets).where(eq(schema.assets.id, srcId)) : [];
  if (!asset || asset.kind !== "video") throw new HttpError(400, "У поста нет видео для монтажа.");
  const duration = +Math.min(asset.durationSec ?? 0, VIDEO_LIMITS.maxWholeSeconds).toFixed(3);
  if (duration <= 0) throw new HttpError(400, "Не удалось узнать длину видео.");
  const defaults = await projectDefaults(post.business);
  // the post's language is the CAPTIONS language, never the speech (WP-3 review F3: Russian HomeStory speech recognised as Latvian);
  // the speech starts as the brand's default and is marked unconfirmed — the editor asks before any recognition
  const lang = await brandSpeechLanguage(post.business);
  const capLang = (["lv", "ru", "en"] as const).find((l) => l === post.language);
  const doc = { speechLanguage: lang, speechLanguageConfirmed: false, ...(capLang && capLang !== lang ? { captionLanguage: capLang } : {}), duration, cuts: [], words: [], cards: [], overlays: [], zooms: [], captionOff: [], style: defaults.style, frame: defaults.frame, ...startMusic(defaults), sourceAssetId: asset.id };
  const parsed = parseDoc(doc);
  if (!parsed.ok) throw new HttpError(400, parsed.error);
  const title = (post.brief.split("\n")[0] ?? "").replace(/^Тема:\s*/u, "").slice(0, 120) || asset.originalName?.replace(/\.[^.]+$/, "") || "Ролик";
  const p = await db().transaction(async (tx) => {
    const [p] = await tx.insert(schema.videoProjects).values({
      business: post.business, title, postId, sourceName: (asset.originalName ?? "video.mp4").slice(0, 200), sourceBytes: asset.bytes, durationSec: duration,
      speechLanguage: lang, currentVersion: 1, createdBy: userId,
    }).returning();
    await tx.insert(schema.videoVersions).values({ projectId: p.id, version: 1, doc: parsed.doc as Record<string, unknown>, source: "import", note: "Видео поста как есть", createdBy: userId });
    await mutate(tx, { entityType: "video_project", entityId: p.id, action: "create", actor: userId ? userActor(userId) : SYSTEM, changes: { postId: [null, postId] } });
    return p;
  });
  await logEvent(postId, "video_linked", `Проект монтажа «${title}»: версии во вкладке «Монтаж»`, userId ?? undefined);
  return { projectId: p.id, url: `/content/video/${p.id}?source=${srcId}`, created: true };
}
