/**
 * Adapters of the three networks behind one interface (`PublishAdapter`). Real ones talk to Meta Graph; tests replace any of
 * them with a fixture through `setAdapterOverride`. Facebook and Threads were never run against live Meta (no app yet): the
 * request shapes follow the 2026 docs and are covered by fake-fetch tests; the first live check is a deferred item.
 */
import * as ig from "@/lib/instagram";
import { metaCall, graphBase, waitFor } from "./meta-http";
import { captionFor, CHECKERS } from "./limits";
import { audioRefusedText, buildAudioConfiguration, isAudioContainerError } from "./meta-audio";
import type { Auth, DeliveryFormat, HealthResult, MediaItem, Network, PublishAdapter, PublishHooks, PublishResult, PublishSpec, RecentItem } from "./types";
import { MetaApiError, PublishFailure } from "./types";

const overrides = new Map<Network, PublishAdapter>();
/** Tests: replace an adapter (null = back to the real one). */
export function setAdapterOverride(n: Network, a: PublishAdapter | null) { if (a) overrides.set(n, a); else overrides.delete(n); }

let preflightOn: boolean | null = null;
/** Tests: force the media preflight on/off (null = default: on, except under NODE_ENV=test). */
export function setMediaPreflight(on: boolean | null) { preflightOn = on; }
export const MEDIA_UNREACHABLE = "Instagram не сможет скачать файл: адрес недоступен";
/**
 * Instagram downloads the file itself from our public URL. If that URL does not answer from outside (localhost, http behind a
 * proxy, a closed bucket), the container fails minutes later with a cryptic code: check it first (Range 0-0, 5 s).
 * Throws a `fatal` failure BEFORE any container exists, so nothing is retried and nothing is half-created.
 */
export async function preflightMedia(url: string): Promise<void> {
  if (!(preflightOn ?? process.env.NODE_ENV !== "test")) return;
  try {
    const res = await fetch(url, { method: "GET", headers: { Range: "bytes=0-0" }, signal: AbortSignal.timeout(5_000), redirect: "follow" });
    await res.body?.cancel().catch(() => undefined);
    if (res.status === 200 || res.status === 206) return;
  } catch { /* unreachable: same outcome */ }
  throw new PublishFailure(MEDIA_UNREACHABLE, "fatal", "media_unreachable");
}

/**
 * SA postWithAlt: a media object with its alt text; nothing is public at this step, so when Meta refuses the accessibility field
 * the object is created again without it instead of failing the publication.
 */
async function withAlt<T>(alt: string | undefined, create: (alt: string | undefined) => Promise<T>): Promise<T> {
  const text = alt?.replace(/\s+/gu, " ").trim();
  if (!text) return create(undefined);
  try { return await create(text); } catch (e) {
    const refused = (e instanceof ig.IgError || e instanceof MetaApiError) && !e.transient;
    if (!refused) throw e;
    return create(undefined);
  }
}

const kindOf = (m: MediaItem) => (m.kind === "video" ? "video" : "image") as "video" | "image";
const igConn = (a: Auth): ig.IgConn => ({ igUserId: a.externalId, token: a.token, mode: a.mode === "instagram" ? "instagram" : "facebook" });

// ------------------------------------------------------------------ Instagram

const instagram: PublishAdapter = {
  network: "instagram",
  supports: () => true,
  check: (s) => CHECKERS.instagram(s),
  async publish(auth, spec, hooks): Promise<PublishResult> {
    const conn = igConn(auth);
    const caption = captionFor("instagram", spec.caption, spec.hashtags, spec.format);
    const remote = [...hooks.done];
    const next = spec.format === "story" ? spec.media[remote.length] : remote.length === 0 ? spec.media[0] : undefined;
    if (next) await preflightMedia(next.url);
    const unit = async (create: () => Promise<string>, timeoutMs?: number) => {
      const c = await create();
      await ig.waitForContainer(conn, c, timeoutMs ? { timeoutMs } : {});
      await hooks.beforeSubmit();
      const id = await ig.publishContainer(conn, c);
      await hooks.onPublished(id);
      remote.push(id);
    };
    if (spec.format === "story") {
      for (let i = remote.length; i < spec.media.length; i++) {
        await unit(() => ig.createContainer(conn, { kind: kindOf(spec.media[i]), url: spec.media[i].url, story: true }));
      }
    } else if (remote.length === 0) {
      // a carousel of ONE slide (a single «Пост» built in the carousel editor) goes out as one photo: Instagram needs 2+ items for a carousel
      if (spec.postFormat === "carousel" && spec.media.length > 1) {
        const children: string[] = [];
        for (const [i, m] of spec.media.slice(0, 10).entries()) {
          children.push(m.kind === "video"
            ? await ig.createContainer(conn, { kind: "video", url: m.url, carouselItem: true })
            : await withAlt(spec.altTexts?.[i], (altText) => ig.createContainer(conn, { kind: "image", url: m.url, carouselItem: true, ...(altText ? { altText } : {}) })));
        }
        await Promise.all(children.map((ch) => ig.waitForContainer(conn, ch)));
        await unit(() => ig.createCarousel(conn, children, caption));
      } else if (spec.postFormat === "reel") {
        await unit(() => createReelContainer(conn, auth, spec, caption), 15 * 60_000);
      } else {
        const m0 = spec.media[0];
        await unit(() => (m0.kind === "video" ? ig.createContainer(conn, { kind: "video", url: m0.url }, caption)
          : withAlt(spec.altTexts?.[0], (altText) => ig.createContainer(conn, { kind: "image", url: m0.url, ...(altText ? { altText } : {}) }, caption))));
      }
    }
    const permalink = spec.format === "story" || !remote.length ? null : await ig.getPermalink(conn, remote[remote.length - 1]).catch(() => null);
    return { remoteIds: remote, permalink };
  },
  async health(auth): Promise<HealthResult> {
    try {
      const r = await ig.graph<{ id?: string; username?: string }>(igConn(auth), "GET", auth.externalId, { fields: "id,username" });
      return { ok: Boolean(r.id), username: r.username ?? null };
    } catch (e) {
      return failedHealth(e);
    }
  },
  async refresh(auth) {
    if (auth.mode !== "instagram") return null;
    return ig.refreshLongLivedToken(igConn(auth));
  },
  async revoke() { /* Instagram has no revoke call: the person removes the app in Meta settings */ },
  async recent(auth, limit = 10): Promise<RecentItem[]> {
    const r = await ig.graph<{ data?: { id: string; permalink?: string; timestamp?: string; caption?: string }[] }>(igConn(auth), "GET", `${auth.externalId}/media`, { fields: "id,permalink,timestamp,caption", limit });
    return (r.data ?? []).map((m) => ({ id: m.id, permalink: m.permalink ?? null, createdAt: m.timestamp ?? null, text: (m.caption ?? "").slice(0, 200) }));
  },
  async quota(auth) {
    const q = await ig.publishingQuota(igConn(auth));
    return { used: q.used, total: q.total };
  },
};

/**
 * The Reels container, with the chosen Meta sound (`audio_configuration`) when the post has one. If Meta refuses the sound the
 * delivery fails with a clear text (nothing is created, nothing is dropped silently); only when the person agreed
 * (`fallbackWithoutAudio`) the Reel is created again without the sound.
 */
export async function createReelContainer(conn: ig.IgConn, auth: Pick<Auth, "mode">, spec: PublishSpec, caption: string): Promise<string> {
  const base = { kind: "video" as const, url: spec.media[0].url, reel: true, shareToFeed: true, coverUrl: spec.cover?.url };
  const audio = spec.metaAudio;
  if (!audio) return ig.createContainer(conn, base, caption);
  if (auth.mode === "instagram") {
    if (audio.fallbackWithoutAudio) return ig.createContainer(conn, base, caption);
    throw new PublishFailure("Музыка Instagram доступна только при подключении через Facebook. Уберите музыку или переподключите аккаунт; публикация без музыки — только с вашего разрешения.", "fatal", "audio_login_mode");
  }
  try {
    return await ig.createContainer(conn, { ...base, audioConfiguration: buildAudioConfiguration(audio) }, caption);
  } catch (e) {
    if (!isAudioContainerError(e)) throw e;
    if (audio.fallbackWithoutAudio) return ig.createContainer(conn, base, caption);
    throw new PublishFailure(audioRefusedText(e), "fatal", "audio_refused");
  }
}

function failedHealth(e: unknown): HealthResult {
  const code = e instanceof MetaApiError ? e.code : e instanceof ig.IgError ? e.code : undefined;
  if (code === 190 || code === 102 || code === 463 || code === 467) return { ok: false, code: "token_invalid", message: "Токен недействителен или истёк: подключите аккаунт заново." };
  return { ok: false, code: "check_failed", message: "Не удалось проверить подключение (сеть ответила ошибкой)." };
}

// ------------------------------------------------------------------ Facebook Page

const FB = () => graphBase("facebook");
const facebook: PublishAdapter = {
  network: "facebook",
  supports: (format, _pf, media) => !(format === "story" && media.some((m) => m.kind === "video")),
  check: (s) => CHECKERS.facebook(s),
  async publish(auth, spec, hooks): Promise<PublishResult> {
    const base = FB();
    const page = auth.externalId;
    const message = captionFor("facebook", spec.caption, spec.hashtags, spec.format);
    if (hooks.done.length) return { remoteIds: hooks.done, permalink: await fbPermalink(auth, hooks.done[hooks.done.length - 1]) };
    const images = spec.media.filter((m) => m.kind === "image");
    const video = spec.media.find((m) => m.kind === "video");
    let remoteId: string;
    if (spec.format === "story") {
      const ids: string[] = [];
      for (const m of images) {
        const up = await metaCall<{ id: string }>(base, "POST", `${page}/photos`, { url: m.url, published: false }, auth.token);
        await hooks.beforeSubmit();
        const st = await metaCall<{ post_id?: string; id?: string }>(base, "POST", `${page}/photo_stories`, { photo_id: up.id }, auth.token);
        const id = st.post_id ?? st.id ?? up.id;
        await hooks.onPublished(id);
        ids.push(id);
      }
      return { remoteIds: ids, permalink: null };
    }
    if (video && spec.media.length === 1) {
      await hooks.beforeSubmit();
      const r = await metaCall<{ id: string }>(base, "POST", `${page}/videos`, { file_url: video.url, description: message }, auth.token);
      remoteId = r.id;
    } else if (images.length <= 1) {
      await hooks.beforeSubmit();
      const r = await withAlt(spec.altTexts?.[spec.media.indexOf(images[0])], (alt) => metaCall<{ id: string; post_id?: string }>(base, "POST", `${page}/photos`, { url: images[0].url, message, published: true, ...(alt ? { alt_text_custom: alt } : {}) }, auth.token));
      remoteId = r.post_id ?? r.id;
    } else {
      const ids: string[] = [];
      for (const m of images.slice(0, 10)) {
        ids.push((await withAlt(spec.altTexts?.[spec.media.indexOf(m)], (alt) => metaCall<{ id: string }>(base, "POST", `${page}/photos`, { url: m.url, published: false, ...(alt ? { alt_text_custom: alt } : {}) }, auth.token))).id);
      }
      await hooks.beforeSubmit();
      const r = await metaCall<{ id: string }>(base, "POST", `${page}/feed`, { message, attached_media: JSON.stringify(ids.map((id) => ({ media_fbid: id }))) }, auth.token);
      remoteId = r.id;
    }
    await hooks.onPublished(remoteId);
    return { remoteIds: [remoteId], permalink: await fbPermalink(auth, remoteId) };
  },
  async health(auth) {
    try {
      const r = await metaCall<{ id?: string; name?: string }>(FB(), "GET", auth.externalId, { fields: "id,name" }, auth.token);
      return { ok: Boolean(r.id), username: r.name ?? null };
    } catch (e) { return failedHealth(e); }
  },
  async refresh() { return null; }, // a Page token taken from a long-lived user token does not expire
  async revoke(auth) { await metaCall(FB(), "DELETE", `${auth.externalId}/permissions`, {}, auth.token); },
  async recent(auth, limit = 10) {
    const r = await metaCall<{ data?: { id: string; permalink_url?: string; created_time?: string; message?: string }[] }>(FB(), "GET", `${auth.externalId}/published_posts`, { fields: "id,permalink_url,created_time,message", limit }, auth.token);
    return (r.data ?? []).map((m) => ({ id: m.id, permalink: m.permalink_url ?? null, createdAt: m.created_time ?? null, text: (m.message ?? "").slice(0, 200) }));
  },
};
async function fbPermalink(auth: Auth, id: string): Promise<string | null> {
  try { return (await metaCall<{ permalink_url?: string }>(FB(), "GET", id, { fields: "permalink_url" }, auth.token)).permalink_url ?? null; } catch { return null; }
}

// ------------------------------------------------------------------ Threads

const TH = () => graphBase("threads");
const threads: PublishAdapter = {
  network: "threads",
  supports: (format) => format === "feed",
  check: (s) => CHECKERS.threads(s),
  async publish(auth, spec, hooks): Promise<PublishResult> {
    const base = TH();
    const me = auth.externalId;
    const text = captionFor("threads", spec.caption, spec.hashtags);
    if (hooks.done.length) return { remoteIds: hooks.done, permalink: await thPermalink(auth, hooks.done[hooks.done.length - 1]) };
    const status = (id: string) => async () => {
      const r = await metaCall<{ status?: string; error_message?: string }>(base, "GET", id, { fields: "status,error_message" }, auth.token);
      return { status: r.status ?? "FINISHED", detail: r.error_message };
    };
    const item = (m: MediaItem, extra: Record<string, string | boolean> = {}) =>
      metaCall<{ id: string }>(base, "POST", `${me}/threads`, { media_type: m.kind === "video" ? "VIDEO" : "IMAGE", [m.kind === "video" ? "video_url" : "image_url"]: m.url, ...extra }, auth.token);
    let container: string;
    if (spec.media.length <= 1) {
      container = spec.media[0] ? (await item(spec.media[0], { text })).id : (await metaCall<{ id: string }>(base, "POST", `${me}/threads`, { media_type: "TEXT", text }, auth.token)).id;
    } else {
      const kids: string[] = [];
      for (const m of spec.media.slice(0, 20)) kids.push((await item(m, { is_carousel_item: true })).id);
      for (const k of kids) await waitFor(status(k));
      container = (await metaCall<{ id: string }>(base, "POST", `${me}/threads`, { media_type: "CAROUSEL", children: kids.join(","), text }, auth.token)).id;
    }
    await waitFor(status(container));
    await hooks.beforeSubmit();
    const r = await metaCall<{ id: string }>(base, "POST", `${me}/threads_publish`, { creation_id: container }, auth.token);
    await hooks.onPublished(r.id);
    return { remoteIds: [r.id], permalink: await thPermalink(auth, r.id) };
  },
  async health(auth) {
    try {
      const r = await metaCall<{ id?: string; username?: string }>(TH(), "GET", "me", { fields: "id,username" }, auth.token);
      return { ok: Boolean(r.id), username: r.username ?? null };
    } catch (e) { return failedHealth(e); }
  },
  async refresh(auth) {
    const r = await metaCall<{ access_token?: string; expires_in?: number }>(TH(), "GET", "refresh_access_token", { grant_type: "th_refresh_token" }, auth.token);
    if (!r.access_token) throw new PublishFailure("Threads не вернул новый токен", "fatal", "refresh_failed");
    return { token: r.access_token, expiresAt: new Date(Date.now() + (r.expires_in ?? 5_184_000) * 1000) };
  },
  async revoke() { /* the person removes the app in Threads settings */ },
  async recent(auth, limit = 10) {
    const r = await metaCall<{ data?: { id: string; permalink?: string; timestamp?: string; text?: string }[] }>(TH(), "GET", `${auth.externalId}/threads`, { fields: "id,permalink,timestamp,text", limit }, auth.token);
    return (r.data ?? []).map((m) => ({ id: m.id, permalink: m.permalink ?? null, createdAt: m.timestamp ?? null, text: (m.text ?? "").slice(0, 200) }));
  },
};
async function thPermalink(auth: Auth, id: string): Promise<string | null> {
  try { return (await metaCall<{ permalink?: string }>(TH(), "GET", id, { fields: "permalink" }, auth.token)).permalink ?? null; } catch { return null; }
}

const REAL: Record<Network, PublishAdapter> = { instagram, facebook, threads };
export function adapterFor(n: Network): PublishAdapter { return overrides.get(n) ?? REAL[n]; }
export type { DeliveryFormat, PublishHooks, PublishSpec };
