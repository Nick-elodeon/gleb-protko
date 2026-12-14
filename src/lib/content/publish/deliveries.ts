/**
 * Deliveries (`publication_deliveries`): one row = one post version → one account (or one manual package) → feed or story.
 *
 * The rules that make publishing safe (SOCIAL-ASSIST-PORT §4.4, F25):
 *  - IDEMPOTENCY: `request_key` is unique and derived from post, target and content hash; one live row per target, created under
 *    a lock on the post row. A second approval, a retried job or a duplicate sweep never makes a second post.
 *  - ATOMIC CLAIM: queued → preparing is one UPDATE; only the winner talks to the network.
 *  - FIXED VERSION: `request_hash` is the fingerprint of the approved content; if the post changed since, nothing is published
 *    (`content_changed`) and the post goes back to approval («Устарел»).
 *  - RIGHTS: the person who approved must still be allowed to approve at the moment of publishing.
 *  - UNKNOWN: an error after the irreversible request started (timeout, 5xx, unreadable answer) is `unknown`: NO automatic
 *    retry, ever. A person reconciles it (found it → published; not there → retry). Only errors that certainly mean «not
 *    published» (rate limit, an error before the final request) are retried.
 *  - Tokens are decrypted for one call, never stored in a delivery, an event or a message (everything goes through `redact`).
 */
import { MetaAudioSchema } from "./meta-audio";
import { carouselAltTexts } from "@/lib/content-core/carousel-alt-text";
import { createHash, randomUUID } from "node:crypto";
import { and, asc, desc, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business, Post } from "@/lib/db/schema";
import type { DeliveryStatus } from "@/lib/db/schema/content-foundation";
import { sessionFromUser } from "@/lib/auth";
import { canDecide, getApprovalPolicy } from "@/lib/approvals/policy";
import { postFingerprint } from "@/lib/approvals/registry";
import * as ig from "@/lib/instagram";
import { publicUrl } from "@/lib/storage";
import { mutate, withTx, emit, SYSTEM, userActor, type Actor, type Tx } from "@/lib/mutate";
import { adapterFor } from "./adapters";
import { authOf, activeConnectionFor, connectionState, getConnection, instagramPath, TokenUnreadable, usable, type ConnectionState } from "./connections";
import { PER_DAY, scheduleProblem, windowState, DAY_MS } from "./limits";
import { redact, safeMessage } from "./redact";
import {
  channelNetwork, FINAL, IN_FLIGHT, isManualChannel, isNetwork, manualChannel, MetaApiError, MetaNetworkError, PublishFailure,
  type Auth, type DeliveryFormat, type LimitIssue, type MediaItem, type Network, type PublishHooks, type PublishSpec,
} from "./types";
import { isDeletedPost } from "@/lib/content/live-posts";

const D = schema.publicationDeliveries;
export type Delivery = typeof D.$inferSelect;
export const MAX_ATTEMPTS = 5;
/** A delivery may start this long before its time (the job fires a little early). */
const EARLY_MS = 90_000;
/** `submitting` longer than this means the worker died in the middle of the irreversible step → `unknown`. */
export const SUBMIT_STALE_MS = 15 * 60_000;
/** preparing / media_ready longer than this: nothing was published, back to the queue. */
export const PREPARE_STALE_MS = 30 * 60_000;

const sha = (v: string) => createHash("sha256").update(v).digest("hex");
export const targetKey = (channel: string, connectionId: string | null, format: string) => `${channel}|${connectionId ?? "-"}|${format}`;
const keyFor = (postId: string, target: string, hash: string, salt = "0") => sha(`${postId}|${target}|${hash}|${salt}`).slice(0, 40);

// ------------------------------------------------------------------ journal and transitions

async function journal(tx: Tx | null, postId: string, type: string, message: string, actor = "system") {
  const row = { postId, type, message: redact(message).slice(0, 2000), actor };
  await (tx ?? db()).insert(schema.postEvents).values(row);
}

/**
 * Move a delivery to a new status if it is in one of `from` (atomic), write the journal row and the domain event in the same
 * transaction. Returns the new row or null when somebody else moved it first.
 */
export async function transition(id: string, from: readonly DeliveryStatus[], to: DeliveryStatus, patch: Partial<typeof D.$inferInsert> = {}, note?: { type: string; message: string; actor?: string }): Promise<Delivery | null> {
  return withTx(async (tx) => {
    const [before] = await tx.select({ status: D.status }).from(D).where(eq(D.id, id)).for("update");
    if (!before || !from.includes(before.status)) return null;
    const [row] = await tx.update(D).set({ ...patch, status: to }).where(eq(D.id, id)).returning();
    if (before.status !== to) {
      await emit(tx, "delivery.status_changed", {
        data: { deliveryId: id, postId: row.postId, from: before.status, to }, entity: { type: "publication_delivery", id }, business: row.business,
        actor: SYSTEM, dedupeKey: `delivery:${id}:${before.status}>${to}:${row.attempts}:${row.remoteIds.length}`,
      });
    }
    if (note) await journal(tx, row.postId, note.type, note.message, note.actor);
    return row;
  });
}

// ------------------------------------------------------------------ media and spec

type PostRow = Post;
/** Files of a post for a format. A story of a non-story post (a carousel) uses the 9:16 frames of package B when they match the slides. */
export const mediaIdsFor = (post: Pick<PostRow, "outputAssetIds" | "storyAssetIds" | "format">, format: DeliveryFormat): string[] =>
  format === "story" && post.format !== "story" && post.storyAssetIds?.length === post.outputAssetIds.length ? post.storyAssetIds : post.outputAssetIds;

export async function loadMedia(post: Pick<PostRow, "outputAssetIds" | "storyAssetIds" | "format" | "coverAssetId">, format: DeliveryFormat = defaultFormat(post)): Promise<{ media: MediaItem[]; cover: MediaItem | null }> {
  const mediaIds = mediaIdsFor(post, format);
  const ids = [...mediaIds, ...(post.coverAssetId ? [post.coverAssetId] : [])];
  if (!ids.length) return { media: [], cover: null };
  const rows = await db().select().from(schema.assets).where(inArray(schema.assets.id, ids));
  const byId = new Map(rows.map((a) => [a.id, a]));
  const item = async (id: string): Promise<MediaItem | null> => {
    const a = byId.get(id);
    if (!a || a.deletedAt || (a.kind !== "image" && a.kind !== "video")) return null;
    return { assetId: a.id, kind: a.kind, url: await publicUrl(a.storageKey), mime: a.mime, bytes: a.bytes, width: a.width, height: a.height, durationSec: a.durationSec };
  };
  const media = (await Promise.all(mediaIds.map(item))).filter((m): m is MediaItem => !!m);
  const cover = post.coverAssetId ? await item(post.coverAssetId) : null;
  return { media, cover };
}

export function specFor(post: Pick<PostRow, "format" | "caption" | "hashtags"> & { videoOptions?: PostRow["videoOptions"]; composition?: PostRow["composition"] }, network: Network, format: DeliveryFormat, m: { media: MediaItem[]; cover: MediaItem | null }): PublishSpec {
  // The Meta sound goes only into an Instagram feed Reel (the Audio API cannot add music to photos, carousels or stories).
  const audio = network === "instagram" && format === "feed" && post.format === "reel" ? MetaAudioSchema.safeParse(post.videoOptions?.metaAudio) : null;
  // SA publication-execution: the slides' alt texts go with the feed images of Instagram and Facebook (stories and Threads have none)
  const alts = (network === "instagram" || network === "facebook") && format === "feed" && post.composition ? altTextsOf(post.composition) : [];
  return { network, format, postFormat: post.format, caption: post.caption, hashtags: post.hashtags, media: m.media, cover: m.cover, ...(audio?.success ? { metaAudio: audio.data } : {}), ...(alts.length ? { altTexts: alts } : {}) };
}

function altTextsOf(composition: unknown): string[] {
  // only the slides' copy is needed (the stored composition was validated when its version was built)
  const slides = (composition as { slides?: unknown } | null)?.slides;
  if (!Array.isArray(slides) || !slides.every((x) => x && typeof (x as { copy?: { headline?: unknown } }).copy?.headline === "string")) return [];
  return carouselAltTexts({ slides } as never);
}

/** Problems of this post for this network and format before anybody decides (the approval card shows them). */
export async function checkPost(post: PostRow, network: Network, format: DeliveryFormat): Promise<LimitIssue[]> {
  const m = await loadMedia(post, format);
  const spec = specFor(post, network, format, m);
  return adapterFor(network).check(spec);
}

// ------------------------------------------------------------------ targets

/** `handle` — имя аккаунта подключения («@name») или null, если оно неизвестно: карточка пишет, куда именно уйдёт пост. */
export type PlannedTarget = { channel: string; network: Network; connectionId: string | null; format: DeliveryFormat; manual: boolean; note: string | null; handle?: string | null };

/**
 * How a post is delivered by default: a story post as a story; a carousel made in the Stories 9:16 format only as stories
 * (SA: «Stories 9:16 публикуются только как сториз»); everything else to the feed.
 */
export const defaultFormat = (post: Pick<PostRow, "format"> & { carouselOptions?: PostRow["carouselOptions"] }): DeliveryFormat =>
  post.format === "story" || (post.format === "carousel" && post.carouselOptions?.format === "9:16") ? "story" : "feed";

/** Explains and resolves the wanted channels: account connected → automatic; Instagram old token → legacy; otherwise a manual package. */
export async function resolveTargets(post: PostRow, channels: readonly string[], format: DeliveryFormat = defaultFormat(post)): Promise<PlannedTarget[]> {
  const out = new Map<string, PlannedTarget>();
  const media = await loadMedia(post, format);
  for (const raw of channels) {
    const manualWanted = raw.startsWith("manual:");
    const net = channelNetwork(raw);
    if (!net) continue;
    let t: PlannedTarget;
    if (manualWanted) {
      t = { channel: manualChannel(net), network: net, connectionId: null, format, manual: true, note: "вручную по вашему выбору" };
    } else if (!adapterFor(net).supports(format, post.format, media.media)) {
      t = { channel: manualChannel(net), network: net, connectionId: null, format, manual: true, note: "сеть не принимает этот формат автоматически" };
    } else {
      const conn = await activeConnectionFor(post.business, net);
      // the old single token belongs to ONE business: for the other one the post goes as a package (same rule as the card label)
      const old = !conn && net === "instagram" ? await instagramPath(post.business) : null;
      if (conn) t = { channel: net, network: net, connectionId: conn.id, format, manual: false, note: null, handle: handleOf(conn.username) };
      else if (old?.kind === "legacy") t = { channel: net, network: net, connectionId: null, format, manual: false, note: "по старому токену Instagram", handle: handleOf(old.username) };
      else t = { channel: manualChannel(net), network: net, connectionId: null, format, manual: true, note: "аккаунт не подключён" };
    }
    out.set(targetKey(t.channel, t.connectionId, t.format), t);
  }
  return [...out.values()];
}

/**
 * Where a post goes when nobody picked channels: every network of this business with an active, usable connection
 * (Instagram + Facebook when both are connected), otherwise Instagram (old key or a package). A network that cannot take this
 * format through the API (a video story on Facebook) is left out instead of turning into a manual package nobody asked for.
 */
export async function defaultChannels(post: PostRow, format: DeliveryFormat = defaultFormat(post)): Promise<string[]> {
  const out: string[] = [];
  const media = await loadMedia(post, format);
  for (const net of ["instagram", "facebook"] as const) {
    const conn = await activeConnectionFor(post.business, net).catch(() => null);
    if (!conn) continue;
    if (net !== "instagram" && !adapterFor(net).supports(format, post.format, media.media)) continue;
    out.push(net);
  }
  return out.length ? out : ["instagram"];
}

/** A published post closes its content idea (`content_ideas.post_id` or `posts.idea_id`). Never throws into the caller. */
export async function markIdeaDone(postId: string): Promise<void> {
  try {
    await db().update(schema.contentIdeas).set({ status: "done", used: true, postId, updatedAt: new Date() })
      .where(and(sql`${schema.contentIdeas.status} <> 'done'`, or(eq(schema.contentIdeas.postId, postId), sql`${schema.contentIdeas.id} = (select idea_id from posts where id = ${postId})`)));
  } catch (e) { console.error("[publish] markIdeaDone", e instanceof Error ? e.message : "failed"); }
}

/** Best effort: cancel a delayed `publish-post` job that has not started (the worker also refuses a post that is not approved). */
export async function cancelPublishJobs(postId: string): Promise<void> {
  try {
    const { Q } = await import("@/lib/queue");
    await db().execute(sql`update pgboss.job set state = 'cancelled', completed_on = now() where name = ${Q.publishPost} and data->>'postId' = ${postId} and state in ('created', 'retry')`);
  } catch { /* no pg-boss tables here (tests) or the job is gone: the status check of publishPost is the safety net */ }
}

// ------------------------------------------------------------------ plan (idempotent)

export type EnsureResult = { created: Delivery[]; updated: Delivery[]; blocked: { target: PlannedTarget; reason: string }[] };

/**
 * Create the deliveries of an approved post (one live row per target). Safe to call again: it only moves the time of queued
 * ones. A target that already published, is in flight or ended `unknown` is NOT created again (reason returned).
 */
export async function ensureDeliveries(postId: string, opts: { channels: readonly string[]; format?: DeliveryFormat; at: Date; approvalId?: string | null }): Promise<EnsureResult> {
  const [probe] = await db().select().from(schema.posts).where(eq(schema.posts.id, postId));
  if (!probe || isDeletedPost(probe)) throw new Error("Пост не найден.");
  const targets = await resolveTargets(probe, opts.channels, opts.format ?? defaultFormat(probe));
  const result: EnsureResult = { created: [], updated: [], blocked: [] };
  await withTx(async (tx) => {
    const [post] = await tx.select().from(schema.posts).where(eq(schema.posts.id, postId)).for("update");
    const hash = postFingerprint(post);
    for (const t of targets) {
      const existing = (await tx.select().from(D).where(and(eq(D.postId, postId), eq(D.channel, t.channel), eq(D.format, t.format), t.connectionId ? eq(D.connectionId, t.connectionId) : isNull(D.connectionId), sql`${D.status} <> 'cancelled'`))
        .orderBy(desc(D.createdAt)))[0];
      const base = { version: post.currentVersion, requestHash: hash, scheduledAt: opts.at, approvalId: opts.approvalId ?? null };
      if (!existing) {
        const prior = await tx.select({ n: sql<number>`count(*)::int` }).from(D).where(and(eq(D.postId, postId), eq(D.channel, t.channel), eq(D.format, t.format), t.connectionId ? eq(D.connectionId, t.connectionId) : isNull(D.connectionId)));
        const salt = (prior[0]?.n ?? 0) === 0 ? "0" : randomUUID();
        // a resumed FEED publication of an old Instagram post; a story never inherits the ids of the feed post
        const seed = t.network === "instagram" && !t.manual && t.format === "feed" && post.igMediaIds.length ? post.igMediaIds : [];
        const [row] = await tx.insert(D).values({
          postId, business: post.business, connectionId: t.connectionId, channel: t.channel, format: t.format, ...base,
          requestKey: keyFor(postId, targetKey(t.channel, t.connectionId, t.format), hash, salt), status: "queued", remoteIds: seed,
        }).onConflictDoNothing().returning();
        if (row) {
          result.created.push(row);
          await journal(tx, postId, "delivery_queued", `${targetLabel(t)}: ${t.manual ? "ждёт ручной публикации" : "в очереди"}${t.note ? ` (${t.note})` : ""}`);
        } else result.blocked.push({ target: t, reason: "Такая публикация уже есть." });
        continue;
      }
      if (existing.status === "queued") {
        const [row] = await tx.update(D).set(base).where(and(eq(D.id, existing.id), eq(D.status, "queued"))).returning();
        if (row) result.updated.push(row);
        continue;
      }
      if (existing.status === "failed") {
        // An explicit new approval of a failed target starts it again with the new content (nothing was published).
        const [row] = await tx.update(D).set({ ...base, status: "queued", attempts: 0, error: null, errorCode: null, finishedAt: null, startedAt: null, requestKey: keyFor(postId, targetKey(t.channel, t.connectionId, t.format), hash, randomUUID()) })
          .where(and(eq(D.id, existing.id), eq(D.status, "failed"))).returning();
        if (row) { result.updated.push(row); await journal(tx, postId, "delivery_retry", `${targetLabel(t)}: снова в очереди после нового одобрения`); }
        continue;
      }
      const reason = existing.status === "published" ? "Уже опубликовано." : existing.status === "unknown" ? "Итог прошлой публикации неизвестен: сначала сверьте её вручную." : "Публикация уже идёт.";
      result.blocked.push({ target: t, reason });
    }
  });
  return result;
}

export const handleOf = (username: string | null | undefined): string | null => {
  const u = (username ?? "").trim().replace(/^@+/u, "");
  return u ? `@${u}` : null;
};
export const targetLabel = (t: { network: Network; manual: boolean; format: DeliveryFormat; handle?: string | null }) =>
  `${({ instagram: "Instagram", facebook: "Facebook", threads: "Threads" })[t.network]}${t.handle && !t.manual ? ` ${t.handle}` : ""} · ${t.format === "story" ? "сторис" : "лента"}${t.manual ? " · вручную" : ""}`;
export const deliveryLabel = (d: Pick<Delivery, "channel" | "format">) => {
  const n = channelNetwork(d.channel);
  return n ? targetLabel({ network: n, manual: isManualChannel(d.channel), format: d.format as DeliveryFormat }) : d.channel;
};

/** Cancel everything that has not started (post rejected, edited after approval, account revoked). */
export async function cancelQueued(postId: string, reason: string): Promise<number> {
  const rows = await db().update(D).set({ status: "cancelled", error: reason, errorCode: "cancelled", finishedAt: new Date() })
    .where(and(eq(D.postId, postId), eq(D.status, "queued"))).returning({ id: D.id });
  if (rows.length) await journal(null, postId, "delivery_cancelled", `${reason} (отменено публикаций: ${rows.length})`);
  return rows.length;
}

// ------------------------------------------------------------------ classification

export type Classified = { kind: "retry_safe" | "fatal" | "unknown"; code: string; message: string; tokenInvalid?: boolean };
const RATE = new Set([4, 17, 32, 613, 80001, 80002, 80003, 80006]);
const TOKEN = new Set([190, 102, 463, 467, 459, 460, 458]);
const PERMISSION = new Set([10, 200, 299, 3]);

/**
 * What a failed network call means. `inSubmit` = the irreversible request had started. At that point only an explicit
 * rejection from Meta (an error body with a code, not transient) or a rate-limit answer is «certainly not published»;
 * everything else (timeout, reset, 5xx, unreadable answer, no code) is `unknown`.
 */
export function classify(err: unknown, inSubmit: boolean, known: readonly (string | null | undefined)[] = []): Classified {
  const message = safeMessage(err, known);
  if (err instanceof PublishFailure) return { kind: err.kind, code: err.code, message };
  let code: number | undefined, transient = false, status = 0, explicit = false;
  if (err instanceof MetaApiError) { code = err.code; transient = err.transient; status = err.status; explicit = true; }
  else if (err instanceof ig.IgError) { code = err.code; transient = err.transient; status = err.status; explicit = code !== undefined; }
  else if (err instanceof MetaNetworkError) return inSubmit ? { kind: "unknown", code: "no_answer", message: `Сеть не ответила в момент публикации: ${message}` } : { kind: "retry_safe", code: "network", message };
  else return inSubmit ? { kind: "unknown", code: "unexpected", message } : (isNetworkLike(err) ? { kind: "retry_safe", code: "network", message } : { kind: "fatal", code: "internal", message });
  if (code !== undefined && TOKEN.has(code)) return { kind: "fatal", code: "token_invalid", message: "Токен недействителен или истёк: подключите аккаунт заново.", tokenInvalid: true };
  if (code !== undefined && RATE.has(code)) return { kind: "retry_safe", code: "rate_limited", message };
  // 14.12: Meta answered HTTP 429 «Too Many Requests» with no error body — the request was refused, so nothing was published:
  // wait and retry (rate-limit delay), never fail the story of 08:00 for good
  if (status === 429) return { kind: "retry_safe", code: "rate_limited", message };
  if (code !== undefined && PERMISSION.has(code)) return { kind: "fatal", code: "permission", message: `Нет прав у приложения: ${message}` };
  if (!inSubmit) {
    if (transient || status >= 500) return { kind: "retry_safe", code: "transient", message };
    return { kind: "fatal", code: code !== undefined ? `meta_${code}` : "meta_error", message };
  }
  if (explicit && code !== undefined && !transient && status < 500) return { kind: "fatal", code: `meta_${code}`, message };
  return { kind: "unknown", code: transient ? "transient_at_submit" : "ambiguous", message: `Неясный ответ сети в момент публикации: ${message}` };
}
function isNetworkLike(e: unknown): boolean {
  const m = e instanceof Error ? `${e.name} ${e.message}` : String(e);
  return /abort|timeout|timed out|ECONN|ENOTFOUND|EAI_AGAIN|fetch failed|socket|network/i.test(m);
}

// ------------------------------------------------------------------ run one delivery

export type RunOutcome = { status: "published" | "failed" | "unknown" | "retry" | "deferred" | "skipped" | "manual"; message?: string; error?: Error };

async function rightsProblem(d: Delivery, post: PostRow): Promise<string | null> {
  let userId: string | null = post.approvedBy ?? null;
  let approval: typeof schema.approvals.$inferSelect | null = null;
  if (d.approvalId) {
    const [a] = await db().select().from(schema.approvals).where(eq(schema.approvals.id, d.approvalId));
    approval = a ?? null;
    if (a?.decidedBy) userId = a.decidedBy;
  }
  if (!userId) return null; // Telegram button / system path: no person to re-check
  const [u] = await db().select().from(schema.users).where(eq(schema.users.id, userId));
  if (!u || !u.active) return "Человек, который одобрил публикацию, больше не работает в панели.";
  const s = await sessionFromUser(u);
  const subject0 = approval ?? { kind: "post.publish", amountCents: null, business: post.business, requestedBy: post.createdBy, entityType: "post" };
  // the same rule as the «Опубликовать» button (posts/[id] approve): the owner publishes their own post — no «second person» re-check at send time
  const subject = s.role === "owner" ? { ...subject0, requestedBy: null } : subject0;
  return canDecide(await getApprovalPolicy(), s, subject as never) ? null : "У человека, который одобрил публикацию, больше нет права её утверждать.";
}

async function windowSent(d: Delivery): Promise<Date[]> {
  const since = new Date(Date.now() - DAY_MS);
  const rows = await db().select({ at: D.startedAt }).from(D).where(and(
    d.connectionId ? eq(D.connectionId, d.connectionId) : and(isNull(D.connectionId), eq(D.channel, d.channel)),
    inArray(D.status, ["published", "submitting", "unknown"]), gt(D.startedAt, since), sql`${D.id} <> ${d.id}`,
  ));
  return rows.map((r) => r.at).filter((x): x is Date => !!x);
}

export const STOP_TEXT = "Включён «Стоп всё»: публикация не отправлена, она подождёт в очереди.";
/** `stop.state.active` (lib/stop). A failure to read the state is treated as «stopped»: the safe direction for an outgoing publication. */
export async function publishingStopped(): Promise<boolean> {
  try { return (await (await import("@/lib/stop")).getStopState()).active; } catch { return true; }
}

/** Wait before the next safe retry: 2^attempts minutes, at most an hour; a rate limit waits at least 15 minutes. */
export function retryDelayMs(attempts: number, code: string, _now: Date = new Date()): number {
  const min = Math.min(2 ** Math.max(1, attempts), 60);
  return (code === "rate_limited" ? Math.max(min, 15) : min) * 60_000;
}

/** How late a queued publication may still go out on its own. */
const LATE_LIMIT_MS = 6 * 3_600_000;

/** Claim and run one queued, non-manual delivery. Never throws: the outcome says what happened. */
export async function runDelivery(id: string, opts: { finalAttempt?: boolean; now?: Date } = {}): Promise<RunOutcome> {
  const now = opts.now ?? new Date();
  const [pre] = await db().select().from(D).where(eq(D.id, id));
  if (!pre) return { status: "skipped", message: "нет такой публикации" };
  if (isManualChannel(pre.channel)) return { status: "manual" };
  if (pre.scheduledAt && pre.scheduledAt.getTime() > now.getTime() + EARLY_MS) return { status: "skipped", message: "ещё не время" };
  // «Стоп всё» (S3): nothing leaves while the stop is on. The row stays `queued` (not claimed, no attempt counted): after the owner
  // releases the stop, the next sweep (`enqueueDue`) sends it. Checked BEFORE the claim, so no irreversible step can start.
  if (await publishingStopped()) return { status: "skipped", message: STOP_TEXT };
  // startedAt = moment of the claim (re-set at `submitting`): the stuck-sweep measures preparing / media_ready from it, not from
  // createdAt (review-5b: a delivery approved long before its time was «stale» at once and could be claimed twice).
  const claimed = await transition(id, ["queued"], "preparing", { attempts: sql`${D.attempts} + 1` as never, startedAt: new Date(), finishedAt: null });
  if (!claimed) return { status: "skipped", message: "уже взято другим процессом" };
  const d = claimed;
  const network = channelNetwork(d.channel);
  let known: string[] = [];
  const fail = async (code: string, message: string, status: "failed" | "unknown" = "failed", extra: { note?: string } = {}): Promise<RunOutcome> => {
    const row = await transition(id, IN_FLIGHT, status, { error: redact(message, known).slice(0, 500), errorCode: code, finishedAt: new Date() },
      { type: status === "unknown" ? "delivery_unknown" : "delivery_failed", message: `${deliveryLabel(d)}: ${extra.note ?? message}` });
    return { status: row ? status : "skipped", message };
  };
  try {
    const [post] = await db().select().from(schema.posts).where(eq(schema.posts.id, d.postId));
    if (!post || isDeletedPost(post) || !network) return await fail("no_post", "Пост или сеть не найдены.");
    if (!["approved", "scheduled", "publishing"].includes(post.status)) return await fail("post_state", `Пост сейчас «${post.status}»: публикация отменена.`);
    // 1. the approved version must still be the post as it is now
    if (postFingerprint(post) !== d.requestHash) {
      await db().update(schema.posts).set({ status: "ready", updatedAt: new Date() }).where(and(eq(schema.posts.id, post.id), inArray(schema.posts.status, ["approved", "scheduled", "publishing"])));
      const { ensurePostApproval } = await import("@/lib/approvals/posts");
      await ensurePostApproval(post.id);
      return await fail("content_changed", "Пост изменён после одобрения: нужно одобрить заново («Устарел»). Ничего не опубликовано.");
    }
    // 1b. far too late (worker was down): a dated story or promo must not go out days later without a person deciding again
    if (pre.scheduledAt && now.getTime() - pre.scheduledAt.getTime() > LATE_LIMIT_MS)
      return await fail("too_late", "Время публикации прошло больше 6 часов назад: ничего не опубликовано. Назначьте новое время.");
    // 2. rights of the approver are re-checked now
    const rp = await rightsProblem(d, post);
    if (rp) return await fail("permission_revoked", rp);
    // 3. account and token
    let auth: Auth;
    let connState: ConnectionState | null = null;
    if (d.connectionId) {
      const conn = await getConnection(d.connectionId);
      if (!conn) return await fail("no_connection", "Подключение удалено: опубликуйте вручную или подключите аккаунт заново.");
      connState = connectionState(conn, now);
      if (!usable(connState)) return await fail(connState === "revoked" ? "connection_revoked" : "token_expired", connState === "revoked" ? "Подключение отозвано." : "Токен аккаунта истёк или сломан: переподключите аккаунт.");
      try { auth = authOf(conn); } catch (e) { return await fail("token_unreadable", e instanceof TokenUnreadable ? e.message : "Токен нельзя прочитать."); }
    } else if (network === "instagram") {
      // the old single token is one business's account: a post of the other business never goes there
      if ((await instagramPath(post.business)).kind !== "legacy") return await fail("no_connection", "Старый ключ Instagram относится не к этому бизнесу: опубликуйте вручную или подключите аккаунт в «Настройки» → «Подключено».");
      const c = await ig.getConnection();
      if (!c) return await fail("no_connection", "Instagram не подключён — зайди в Настройки → Интеграции.");
      auth = { token: c.token, externalId: c.igUserId, mode: c.mode };
    } else return await fail("no_connection", "Нет подключения для этой сети.");
    known = [auth.token];
    const adapter = adapterFor(network);
    // 4. media, limits, schedule window
    const m = await loadMedia(post, d.format as DeliveryFormat);
    const spec = specFor(post, network, d.format as DeliveryFormat, m);
    const issues = adapter.check(spec);
    if (issues.length) return await fail("limits", `Не проходит по правилам сети: ${issues.map((i) => i.message).join(" ")}`);
    const sent = await windowSent(d);
    const w = windowState(network, sent, now);
    if (w.full && w.freeAt) {
      const row = await transition(id, IN_FLIGHT, "queued", { scheduledAt: w.freeAt, attempts: Math.max(0, d.attempts - 1), error: `Суточный лимит сети (${PER_DAY[network]}): публикация перенесена`, errorCode: "rate_window" },
        { type: "delivery_deferred", message: `${deliveryLabel(d)}: лимит ${PER_DAY[network]} публикаций за сутки, перенесено на ${w.freeAt.toISOString()}` });
      return { status: row ? "deferred" : "skipped", message: "лимит суток" };
    }
    if (w.used >= PER_DAY[network] * 0.8 && adapter.quota) {
      const q = await adapter.quota(auth).catch(() => null);
      if (q && q.used >= q.total) return await fail("quota", "Суточный лимит публикаций сети исчерпан: повторите завтра.");
    }
    // 5. the media is ready; from the next call on the irreversible step may start
    if (!(await transition(id, ["preparing"], "media_ready", {}))) return { status: "skipped", message: "отменено" };
    let inSubmit = false;
    let submitClaimed = false;
    // Stories resume only from THIS delivery's own remote ids (post.igMediaIds holds the feed publication: it would skip the stories).
    const seed = Array.from(new Set([...(d.remoteIds ?? []), ...(network === "instagram" && d.format === "feed" ? post.igMediaIds : [])]));
    const hooks: PublishHooks = {
      done: seed,
      async beforeSubmit() {
        // Only THIS run may continue a `submitting` it moved there itself (stories: several irreversible steps). A row another
        // run has put into `submitting` is not ours: stop before the irreversible call (review-5b: double publication).
        if (!submitClaimed) {
          const first = await transition(id, ["media_ready"], "submitting", { startedAt: new Date() });
          if (!first) throw new PublishFailure("Публикация отменена до отправки.", "fatal", "cancelled");
          submitClaimed = true;
        } else {
          const [cur] = await db().select({ s: D.status }).from(D).where(eq(D.id, id));
          if (cur?.s !== "submitting") throw new PublishFailure("Публикация отменена до отправки.", "fatal", "cancelled");
        }
        inSubmit = true;
      },
      async onPublished(rid) {
        inSubmit = false;
        await withTx(async (tx) => {
          await tx.update(D).set({ remoteIds: sql`${D.remoteIds} || ${JSON.stringify([rid])}::jsonb` }).where(eq(D.id, id));
          if (network === "instagram" && !(d.format === "story" && post.format !== "story")) await tx.update(schema.posts).set({ igMediaIds: sql`${schema.posts.igMediaIds} || ${JSON.stringify([rid])}::jsonb` }).where(eq(schema.posts.id, post.id));
        });
      },
    };
    try {
      const res = await adapter.publish(auth, spec, hooks);
      const row = await transition(id, [...IN_FLIGHT], "published", { finishedAt: new Date(), permalink: res.permalink, error: null, errorCode: null, remoteIds: Array.from(new Set([...seed, ...res.remoteIds])) },
        { type: "delivery_published", message: `${deliveryLabel(d)}: опубликовано${res.permalink ? ` · ${res.permalink}` : ""}` });
      if (row && network === "instagram" && res.permalink) await db().update(schema.posts).set({ igPermalink: res.permalink }).where(eq(schema.posts.id, post.id));
      return { status: row ? "published" : "skipped" };
    } catch (e) {
      // Lost the row before the irreversible call (cancelled, or another run holds it): leave the row to its owner.
      if (e instanceof PublishFailure && e.code === "cancelled" && !inSubmit) return { status: "skipped", message: e.message };
      const c = classify(e, inSubmit, known);
      if (c.tokenInvalid && d.connectionId) await markBroken(d.connectionId);
      if (c.kind === "unknown") return await fail(c.code, c.message, "unknown");
      if (c.kind === "retry_safe" && !opts.finalAttempt && d.attempts < MAX_ATTEMPTS) {
        // Backoff: the sweep (every minute) must not burn all attempts in five minutes.
        const wait = retryDelayMs(d.attempts, c.code, now);
        const row = await transition(id, IN_FLIGHT, "queued", { error: c.message.slice(0, 500), errorCode: c.code, scheduledAt: new Date(now.getTime() + wait) },
          { type: "delivery_retry", message: `${deliveryLabel(d)}: временная ошибка, повторим через ${Math.round(wait / 60_000)} мин (${c.message})` });
        return { status: row ? "retry" : "skipped", message: c.message, error: new Error(c.message) };
      }
      return await fail(c.kind === "retry_safe" ? "retries_exhausted" : c.code, c.message);
    }
  } catch (e) {
    const c = classify(e, false, known);
    return await fail(c.code, c.message);
  }
}

async function markBroken(connectionId: string) {
  const conn = await getConnection(connectionId);
  if (!conn || conn.health === "broken") return;
  await withTx(async (tx) => {
    await tx.update(schema.socialConnections).set({ health: "broken", healthCheckedAt: new Date(), updatedAt: new Date() }).where(eq(schema.socialConnections.id, connectionId));
    await mutate(tx, {
      entityType: "social_connection", entityId: connectionId, actor: SYSTEM, changes: { health: [conn.health, "broken"] },
      event: { name: "social.connection_changed", data: { connectionId, channel: conn.channel, status: "broken" }, business: conn.business },
    });
  });
}

// ------------------------------------------------------------------ the post as a whole

const NOT_SETTLED_POST = ["draft", "generating", "ready", "pending_approval", "rejected"];

/** Recompute the post status from its deliveries. Called after every delivery outcome. */
export async function settlePostStatus(postId: string): Promise<Post["status"] | null> {
  const [post] = await db().select().from(schema.posts).where(eq(schema.posts.id, postId));
  if (!post || NOT_SETTLED_POST.includes(post.status)) return post?.status ?? null;
  const ds = (await db().select().from(D).where(and(eq(D.postId, postId), sql`${D.status} <> 'cancelled'`))).filter((d) => d.requestHash === postFingerprint(post) || FINAL.includes(d.status as never) || IN_FLIGHT.includes(d.status as never));
  if (!ds.length) return post.status;
  const auto = ds.filter((d) => !isManualChannel(d.channel));
  const manual = ds.filter((d) => isManualChannel(d.channel));
  const flight = ds.some((d) => (IN_FLIGHT as readonly string[]).includes(d.status));
  const queuedAuto = auto.filter((d) => d.status === "queued");
  const unknown = ds.filter((d) => d.status === "unknown");
  const failed = auto.filter((d) => d.status === "failed");
  const pubAuto = auto.filter((d) => d.status === "published");
  let status: Post["status"];
  let error: string | null = null;
  if (flight) status = "publishing";
  else if (queuedAuto.length) status = queuedAuto.some((d) => d.scheduledAt && d.scheduledAt.getTime() > Date.now() + EARLY_MS) ? "scheduled" : "approved";
  else if (unknown.length) { status = "failed"; error = `Итог публикации неизвестен (${unknown.map(deliveryLabel).join(", ")}): проверьте аккаунт и сверьте вручную. Автоповтора нет.`; }
  else if (failed.length) { status = "failed"; error = `${pubAuto.length ? "Опубликовано частично. " : ""}Не получилось: ${failed.map((d) => `${deliveryLabel(d)} — ${d.error ?? d.errorCode ?? "ошибка"}`).join("; ")}`.slice(0, 500); }
  else if (auto.length && pubAuto.length === auto.length) status = "published";
  else if (!auto.length && manual.length && manual.every((d) => d.status === "published")) status = "published";
  else status = post.scheduledAt && post.scheduledAt.getTime() > Date.now() + EARLY_MS ? "scheduled" : "approved";
  const patch: Partial<typeof schema.posts.$inferInsert> = { status, error, updatedAt: new Date() };
  if (status === "published") {
    const times = ds.filter((d) => d.status === "published" && d.finishedAt).map((d) => d.finishedAt!.getTime());
    patch.publishedAt = post.publishedAt ?? new Date(times.length ? Math.max(...times) : Date.now());
    const link = ds.map((d) => d.permalink).filter(Boolean)[0];
    if (link && !post.igPermalink) patch.igPermalink = link;
  }
  await db().update(schema.posts).set(patch).where(eq(schema.posts.id, postId));
  if (status === "published" && post.status !== "published") {
    // M1-6: «использовано» — the materials of this post get the publication time.
    await import("../../pool/usage").then((m) => m.markPostPublished(postId, patch.publishedAt ?? new Date())).catch(() => undefined);
    await journal(null, postId, "published", ds.map((d) => d.permalink).filter(Boolean).join(", ") || "опубликован");
    await markIdeaDone(postId);
    if (post.telegramChatId) {
      const tg = await import("@/lib/telegram");
      const link = patch.igPermalink ?? post.igPermalink;
      await tg.sendText(post.telegramChatId, `✅ ${({ story: "Сторис", post: "Фото", carousel: "Карусель", reel: "Reels" })[post.format]} — вышло${link ? `: ${link}` : ""}`).catch(() => undefined);
    }
  }
  return status;
}

/**
 * The job body: make sure the post has deliveries (posts approved before this package get the old Instagram one), run the due
 * ones one by one. Returns what to tell the job runner: a retryable error (pg-boss retries) and the messages of final failures.
 */
export async function publishPostDeliveries(postId: string, opts: { finalAttempt?: boolean } = {}): Promise<{ retryError: Error | null; failures: string[]; outcomes: RunOutcome[] }> {
  const [post] = await db().select().from(schema.posts).where(eq(schema.posts.id, postId));
  if (!post) return { retryError: null, failures: [], outcomes: [] };
  const existing = await db().select({ id: D.id }).from(D).where(and(eq(D.postId, postId), sql`${D.status} <> 'cancelled'`)).limit(1);
  if (!existing.length) await ensureDeliveries(postId, { channels: await defaultChannels(post), at: post.scheduledAt ?? new Date() });
  const due = await db().select().from(D).where(and(eq(D.postId, postId), eq(D.status, "queued"), sql`${D.channel} not like 'manual%'`, or(isNull(D.scheduledAt), lte(D.scheduledAt, new Date(Date.now() + EARLY_MS))))).orderBy(asc(D.createdAt));
  const outcomes: RunOutcome[] = [];
  for (const d of due) outcomes.push(await runDelivery(d.id, { finalAttempt: opts.finalAttempt }));
  await settlePostStatus(postId);
  const retry = outcomes.find((o) => o.status === "retry");
  return {
    retryError: retry?.error ?? null,
    failures: outcomes.filter((o) => o.status === "failed").map((o) => o.message ?? "ошибка"),
    outcomes,
  };
}

// ------------------------------------------------------------------ people: retry, reconcile, manual

export type ActorUser = { userId: string; name: string };
const actorOf = (u: ActorUser): Actor => userActor(u.userId);

/** Retry a failed (certainly not published) delivery. The content must still be the approved one. */
export async function retryDelivery(id: string, by: ActorUser): Promise<Delivery> {
  const [d] = await db().select().from(D).where(eq(D.id, id));
  if (!d) throw new Error("Публикация не найдена.");
  if (d.status !== "failed") throw new Error("Повторить можно только публикацию с ошибкой.");
  const [post] = await db().select().from(schema.posts).where(eq(schema.posts.id, d.postId));
  if (!post) throw new Error("Пост не найден.");
  if (postFingerprint(post) !== d.requestHash) throw new Error("Пост изменён после одобрения: согласуйте его заново, повтор не нужен.");
  const row = await transition(id, ["failed"], "queued", { attempts: 0, error: null, errorCode: null, finishedAt: null, scheduledAt: new Date() }, { type: "delivery_retry", message: `${deliveryLabel(d)}: повтор по просьбе человека`, actor: by.name });
  if (!row) throw new Error("Публикация уже изменилась: обновите страницу.");
  await db().update(schema.posts).set({ status: "approved", error: null, updatedAt: new Date() }).where(and(eq(schema.posts.id, d.postId), inArray(schema.posts.status, ["failed", "approved", "scheduled"])));
  const { enqueue, Q } = await import("@/lib/queue");
  await enqueue(Q.publishPost, { postId: d.postId }, { singletonKey: `publish:${d.postId}:retry:${row.attempts}:${Date.now()}` });
  return row;
}

export type Reconciliation = { kind: "published"; remoteId?: string | null; permalink?: string | null } | { kind: "not_published" };

/**
 * Close an `unknown` delivery. Only a person with `content.publish` (the route checks) and always an explicit choice:
 * «it is there» → published (with the link), «it is not there» → queued again (the person checked the account).
 */
export async function resolveUnknown(id: string, r: Reconciliation, by: ActorUser): Promise<Delivery> {
  const [d] = await db().select().from(D).where(eq(D.id, id));
  if (!d) throw new Error("Публикация не найдена.");
  if (d.status !== "unknown") throw new Error("Сверка нужна только публикациям с неизвестным итогом.");
  const row = r.kind === "published"
    ? await transition(id, ["unknown"], "published", {
      finishedAt: new Date(), error: null, errorCode: "reconciled", permalink: r.permalink || d.permalink,
      remoteIds: r.remoteId ? Array.from(new Set([...(d.remoteIds ?? []), r.remoteId])) : d.remoteIds,
    }, { type: "delivery_reconciled", message: `${deliveryLabel(d)}: человек подтвердил, что опубликовано${r.permalink ? ` · ${r.permalink}` : ""}`, actor: by.name })
    : await transition(id, ["unknown"], "queued", { attempts: 0, error: null, errorCode: "confirmed_not_published", finishedAt: null, scheduledAt: new Date() },
      { type: "delivery_reconciled", message: `${deliveryLabel(d)}: человек проверил аккаунт — не опубликовано, повторяем`, actor: by.name });
  if (!row) throw new Error("Публикация уже изменилась: обновите страницу.");
  await withTx((tx) => mutate(tx, { entityType: "publication_delivery", entityId: id, actor: actorOf(by), changes: { status: ["unknown", row.status], reconciled: [null, r.kind] } }));
  if (row.status === "queued") {
    await db().update(schema.posts).set({ status: "approved", error: null, updatedAt: new Date() }).where(and(eq(schema.posts.id, d.postId), inArray(schema.posts.status, ["failed", "approved", "scheduled"])));
    const { enqueue, Q } = await import("@/lib/queue");
    await enqueue(Q.publishPost, { postId: d.postId }, { singletonKey: `publish:${d.postId}:reconcile:${Date.now()}` });
  } else await settlePostStatus(d.postId);
  return row;
}

/** «Опубликовано вручную»: the person published the exported package and says so. */
export async function markManualPublished(id: string, input: { permalink?: string | null }, by: ActorUser): Promise<Delivery> {
  const [d] = await db().select().from(D).where(eq(D.id, id));
  if (!d) throw new Error("Публикация не найдена.");
  if (!isManualChannel(d.channel)) throw new Error("Это автоматическая публикация: отмечать вручную можно только выгрузку.");
  const row = await transition(id, ["queued"], "published", { finishedAt: new Date(), startedAt: new Date(), permalink: input.permalink || null, errorCode: "manual" },
    { type: "delivery_manual", message: `${deliveryLabel(d)}: опубликовано вручную${input.permalink ? ` · ${input.permalink}` : ""}`, actor: by.name });
  if (!row) throw new Error("Эту выгрузку уже отметили.");
  await withTx((tx) => mutate(tx, { entityType: "publication_delivery", entityId: id, actor: actorOf(by), changes: { status: ["queued", "published"], manual: [null, true] } }));
  await settlePostStatus(d.postId);
  return row;
}

export async function cancelDelivery(id: string, by: ActorUser): Promise<Delivery> {
  const row = await transition(id, ["queued"], "cancelled", { finishedAt: new Date(), error: "Отменено человеком", errorCode: "cancelled" }, { type: "delivery_cancelled", message: `публикация отменена`, actor: by.name });
  if (!row) throw new Error("Отменить можно только то, что ещё не началось.");
  await settlePostStatus(row.postId);
  return row;
}

/** Candidates for reconciling an unknown delivery: what the account shows now (the person picks; nothing is automatic). */
export async function reconcileCandidates(id: string): Promise<{ id: string; permalink: string | null; createdAt: string | null; text: string }[]> {
  const [d] = await db().select().from(D).where(eq(D.id, id));
  const network = d ? channelNetwork(d.channel) : null;
  if (!d || !network || isManualChannel(d.channel)) return [];
  let auth: Auth;
  if (d.connectionId) { const c = await getConnection(d.connectionId); if (!c) return []; try { auth = authOf(c); } catch { return []; } }
  else if (network === "instagram") { const c = await ig.getConnection(); if (!c) return []; auth = { token: c.token, externalId: c.igUserId, mode: c.mode }; }
  else return [];
  try { return await adapterFor(network).recent(auth, 10); } catch { return []; }
}

// ------------------------------------------------------------------ sweeps (worker, every minute)

/** Delivery stuck in the middle: `submitting` → unknown (never re-run); preparing/media_ready → queued (nothing was published). */
export async function recoverStuckDeliveries(now = new Date()): Promise<{ unknown: number; requeued: number }> {
  const stale = await db().select().from(D).where(or(
    and(eq(D.status, "submitting"), lte(D.startedAt, new Date(now.getTime() - SUBMIT_STALE_MS))),
    and(inArray(D.status, ["preparing", "media_ready"]), or(lte(D.startedAt, new Date(now.getTime() - PREPARE_STALE_MS)), and(isNull(D.startedAt), lte(D.createdAt, new Date(now.getTime() - PREPARE_STALE_MS))))),
  ));
  let unknown = 0, requeued = 0;
  for (const d of stale) {
    if (d.status === "submitting") {
      const row = await transition(d.id, ["submitting"], "unknown", { finishedAt: now, errorCode: "worker_died", error: "Процесс оборвался в момент публикации: итог неизвестен." }, { type: "delivery_unknown", message: `${deliveryLabel(d)}: процесс оборвался в момент публикации` });
      if (row) { unknown++; await settlePostStatus(d.postId); }
    } else {
      const row = await transition(d.id, ["preparing", "media_ready"], "queued", { error: "Подготовка оборвалась, начнём заново" });
      if (row) { requeued++; await settlePostStatus(d.postId); }
    }
  }
  return { unknown, requeued };
}

/** Queued automatic deliveries whose time came but no job runs: enqueue the post job (claims make it safe to enqueue twice). */
export async function enqueueDue(now = new Date()): Promise<number> {
  if (await publishingStopped()) return 0; // «Стоп всё»: the due rows wait in the queue; the sweep after the release picks them up
  const due = await db().select({ postId: D.postId }).from(D).where(and(eq(D.status, "queued"), sql`${D.channel} not like 'manual%'`, lte(D.scheduledAt, now)));
  const ids = [...new Set(due.map((d) => d.postId))];
  if (!ids.length) return 0;
  const { enqueue, Q } = await import("@/lib/queue");
  const minute = Math.floor(now.getTime() / 60_000);
  let n = 0;
  for (const postId of ids) {
    const [p] = await db().select({ s: schema.posts.status, deletedAt: schema.posts.deletedAt }).from(schema.posts).where(eq(schema.posts.id, postId));
    if (!p || isDeletedPost(p) || !["approved", "scheduled"].includes(p.s)) continue; // `publishing` has a runner; others are not publishable
    await enqueue(Q.publishPost, { postId }, { singletonKey: `publish:${postId}:due:${minute}` });
    n++;
  }
  return n;
}

export { scheduleProblem, isNetwork };
export type { Business };
