/**
 * Instagram Audio API (Reels): the `audio_configuration` request exactly as Meta documents it, the catalog calls, the error
 * mapping to Russian, the refuse / fallback rules (never a silent drop), and who may carry a sound (Reels in the feed only).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { useTestEnv } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

const ig = await import("@/lib/instagram");
const A = await import("@/lib/content/publish/meta-audio");
const ad = await import("@/lib/content/publish/adapters");
const del = await import("@/lib/content/publish/deliveries");
const { PublishFailure } = await import("@/lib/content/publish/types");
const { postFingerprint } = await import("@/lib/approvals/registry");
type Spec = import("@/lib/content/publish/types").PublishSpec;

const conn = { igUserId: "17841400000000001", token: "TOK_SECRET_123", mode: "facebook" as const };
type Call = { url: URL; method: string; body: URLSearchParams | null };
let calls: Call[] = [];
let answer: (c: Call) => { status?: number; body: unknown };
const fakeFetch = (async (input: unknown, init?: RequestInit) => {
  const url = new URL(String(input));
  const body = init?.body instanceof URLSearchParams ? init.body : null;
  const c: Call = { url, method: init?.method ?? "GET", body };
  calls.push(c);
  const r = answer(c);
  return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;

const err = (code: number, message: string, status = 400) => ({ status, body: { error: { message, code } } });
const media = { assetId: "a1", kind: "video" as const, url: "https://polar.example.com/api/files/vid/2026/12/x.mp4", mime: "video/mp4", bytes: 1000, width: 1080, height: 1920, durationSec: 20 };
const spec = (audio: Partial<import("@/lib/content/publish/meta-audio").MetaAudio> | null): Spec => ({
  network: "instagram", format: "feed", postFormat: "reel", caption: "Привет", hashtags: [], media: [media], cover: null,
  ...(audio ? { metaAudio: { id: "9001", title: "Song", ...audio } } : {}),
});

beforeEach(() => { calls = []; answer = () => ({ body: { id: "creation-1" } }); ig.setFetch(fakeFetch); });
afterEach(() => { ig.setFetch((...a) => fetch(...a)); });

describe("audio_configuration", () => {
  it("is exactly the JSON of the docs; volumes only when set", () => {
    expect(A.buildAudioConfiguration({ id: "123" })).toBe('{"audio_id":"123"}');
    expect(A.buildAudioConfiguration({ id: "123", audioVolume: 80, videoVolume: 50 })).toBe('{"audio_id":"123","audio_volume":80,"video_volume":50}');
    expect(JSON.parse(A.buildAudioConfiguration({ id: "1", audioVolume: 0, videoVolume: 0 }))).toEqual({ audio_id: "1", audio_volume: 0, video_volume: 0 });
  });
  it("rejects ids that are not numbers and volumes outside 0-100", () => {
    expect(A.MetaAudioSchema.safeParse({ id: "12ab", title: "x" }).success).toBe(false);
    expect(A.MetaAudioSchema.safeParse({ id: "12", title: "x", audioVolume: 101 }).success).toBe(false);
    expect(A.MetaAudioSchema.safeParse({ id: "12", title: "x", videoVolume: -1 }).success).toBe(false);
    expect(A.MetaAudioSchema.safeParse({ id: "12", title: "x", audioVolume: 80, videoVolume: 0 }).success).toBe(true);
  });
});

describe("the Reels container", () => {
  it("sends media_type=REELS with audio_configuration in the POST body (token only as access_token)", async () => {
    const id = await ad.createReelContainer(conn, { mode: "facebook" }, spec({ audioVolume: 80, videoVolume: 50 }), "Привет");
    expect(id).toBe("creation-1");
    expect(calls).toHaveLength(1);
    const c = calls[0];
    expect(c.method).toBe("POST");
    expect(c.url.pathname).toMatch(/\/17841400000000001\/media$/u);
    expect(c.body!.get("media_type")).toBe("REELS");
    expect(c.body!.get("video_url")).toBe(media.url);
    expect(c.body!.get("audio_configuration")).toBe('{"audio_id":"9001","audio_volume":80,"video_volume":50}');
    expect(c.url.search).not.toContain("TOK_SECRET");
  });
  it("without a sound there is no audio_configuration", async () => {
    await ad.createReelContainer(conn, { mode: "facebook" }, spec(null), "Привет");
    expect(calls[0].body!.has("audio_configuration")).toBe(false);
  });
  it("Meta refuses the sound (permission) → the delivery fails with a clear text, no second request, nothing dropped", async () => {
    answer = () => err(10, "(#10) Application does not have permission for this action");
    const e = await ad.createReelContainer(conn, { mode: "facebook" }, spec({}), "x").catch((x) => x);
    expect(e).toBeInstanceOf(PublishFailure);
    expect(e.kind).toBe("fatal");
    expect(e.code).toBe("audio_refused");
    expect(e.message).toContain("Нет доступа к библиотеке звуков Meta");
    expect(e.message).toContain("Reels не опубликован");
    expect(calls).toHaveLength(1);
  });
  it("the person agreed (fallbackWithoutAudio) → the same Reel is created again without the sound", async () => {
    let n = 0;
    answer = () => (++n === 1 ? err(10, "(#10) permission denied") : { body: { id: "creation-2" } });
    const id = await ad.createReelContainer(conn, { mode: "facebook" }, spec({ fallbackWithoutAudio: true }), "x");
    expect(id).toBe("creation-2");
    expect(calls).toHaveLength(2);
    expect(calls[0].body!.has("audio_configuration")).toBe(true);
    expect(calls[1].body!.has("audio_configuration")).toBe(false);
  });
  it("errors that are not about the sound are not swallowed by the fallback", async () => {
    answer = () => err(190, "Invalid OAuth access token", 401);
    const e = await ad.createReelContainer(conn, { mode: "facebook" }, spec({ fallbackWithoutAudio: true }), "x").catch((x) => x);
    expect(e).toBeInstanceOf(ig.IgError);
    expect(calls).toHaveLength(1);
  });
  it("Instagram Login (no Facebook Login) cannot carry a sound: stops unless the person agreed", async () => {
    const e = await ad.createReelContainer({ ...conn, mode: "instagram" }, { mode: "instagram" }, spec({}), "x").catch((x) => x);
    expect(e).toBeInstanceOf(PublishFailure);
    expect(e.code).toBe("audio_login_mode");
    expect(calls).toHaveLength(0);
    await ad.createReelContainer({ ...conn, mode: "instagram" }, { mode: "instagram" }, spec({ fallbackWithoutAudio: true }), "x");
    expect(calls).toHaveLength(1);
    expect(calls[0].body!.has("audio_configuration")).toBe(false);
  });
});

describe("catalog", () => {
  const item = { audio_id: "111", title: "Night", display_artist: "Duo", duration_in_ms: 61_000, audio_type: "music", download_url: "https://cdn.fbsbx.com/a.mp4", cover_artwork_thumbnail_uri: "https://cdn.fbsbx.com/c.jpg" };
  it("trending: GET /ig_audio with audio_type + user_id and no search_query", async () => {
    answer = () => ({ body: { audio: [item, { audio_id: "bad id", title: "x" }, { audio_id: "112", title: "Http", download_url: "http://insecure/x.mp4" }] } });
    const r = await A.searchMetaAudio(conn, { type: "music" });
    const u = calls[0].url;
    expect(calls[0].method).toBe("GET");
    expect(u.pathname).toMatch(/\/ig_audio$/u);
    expect(u.searchParams.get("audio_type")).toBe("music");
    expect(u.searchParams.get("user_id")).toBe(conn.igUserId);
    expect(u.searchParams.has("search_query")).toBe(false);
    expect(r.map((x) => x.id)).toEqual(["111", "112"]);
    expect(r[0]).toMatchObject({ title: "Night", artist: "Duo", durationMs: 61_000, previewUrl: "https://cdn.fbsbx.com/a.mp4" });
    expect(r[1].previewUrl).toBeNull();
  });
  it("search: search_query is sent trimmed", async () => {
    answer = () => ({ body: { audio: [] } });
    await A.searchMetaAudio(conn, { type: "original_sound", query: "  lofi  " });
    expect(calls[0].url.searchParams.get("search_query")).toBe("lofi");
    expect(calls[0].url.searchParams.get("audio_type")).toBe("original_sound");
  });
  it("metadata: GET /{id} with user_id", async () => {
    answer = () => ({ body: item });
    const r = await A.getMetaAudio(conn, "111");
    expect(calls[0].url.pathname).toMatch(/\/111$/u);
    expect(calls[0].url.searchParams.get("user_id")).toBe(conn.igUserId);
    expect(r.title).toBe("Night");
  });
  it("Instagram Login: a clear text, no request", async () => {
    const e = await A.searchMetaAudio({ ...conn, mode: "instagram" }, { type: "music" }).catch((x) => x);
    expect(e.message).toContain("только при подключении через Facebook");
    expect(calls).toHaveLength(0);
  });
});

describe("error mapping", () => {
  const map = (code: number | undefined, message = "x", transient = false) => A.mapAudioError(new ig.IgError(message, code, undefined, transient));
  it("permission → «Нет доступа к библиотеке звуков Meta» (403, code audio_permission)", () => {
    for (const c of [10, 3, 200, 283]) { const e = map(c); expect(e.problem).toBe("permission"); expect(e.message).toContain(A.AUDIO_NO_ACCESS); expect(e.httpStatus).toBe(403); expect(e.extra.code).toBe("audio_permission"); }
    expect(map(100, "Requires instagram_content_publish permission").problem).toBe("permission");
  });
  it("token, rate, not found, unavailable, network, unknown", () => {
    expect(map(190).problem).toBe("token");
    expect(map(4).problem).toBe("rate");
    expect(map(100, "Invalid parameter").problem).toBe("not_found");
    expect(map(2, "Service temporarily unavailable", true).problem).toBe("unavailable");
    expect(map(999).problem).toBe("unknown");
    const n = A.mapAudioError(new TypeError("fetch failed"));
    expect(n.problem).toBe("network");
    expect(n.message).toMatch(/Нет связи с Meta/u);
  });
  it("a fetch that fails reaches the caller as a Russian network error, not a stack", async () => {
    ig.setFetch((async () => { throw new TypeError("fetch failed: TOK_SECRET_123"); }) as typeof fetch);
    const e = await A.searchMetaAudio(conn, { type: "music" }).catch((x) => x);
    expect(e).toBeInstanceOf(A.MetaAudioError);
    expect(e.message).not.toContain("TOK_SECRET");
  });
  it("isAudioContainerError: permission and audio texts only", () => {
    expect(A.isAudioContainerError(new ig.IgError("x", 10))).toBe(true);
    expect(A.isAudioContainerError(new ig.IgError("The audio_id is invalid", 100))).toBe(true);
    expect(A.isAudioContainerError(new ig.IgError("Video format", 2207026))).toBe(false);
    expect(A.isAudioContainerError(new Error("audio"))).toBe(false);
  });
});

describe("what carries a sound", () => {
  const vo = { removeSilence: true, maxDurationSec: 90, captions: false, endCard: false, metaAudio: { id: "9001", title: "Song" } };
  const post = (format: "reel" | "carousel" | "post") => ({ format, caption: "x", hashtags: [] as string[], videoOptions: vo });
  const m = { media: [media], cover: null };
  it("only an Instagram feed Reel", () => {
    expect(del.specFor(post("reel") as never, "instagram", "feed", m).metaAudio).toMatchObject({ id: "9001" });
    expect(del.specFor(post("reel") as never, "instagram", "story", m).metaAudio).toBeUndefined();
    expect(del.specFor(post("reel") as never, "facebook", "feed", m).metaAudio).toBeUndefined();
    expect(del.specFor(post("reel") as never, "threads", "feed", m).metaAudio).toBeUndefined();
    expect(del.specFor(post("carousel") as never, "instagram", "feed", m).metaAudio).toBeUndefined();
    expect(del.specFor(post("post") as never, "instagram", "feed", m).metaAudio).toBeUndefined();
  });
  it("a broken stored value is ignored, not sent", () => {
    const p = { ...post("reel"), videoOptions: { ...vo, metaAudio: { id: "not-a-number", title: "x" } } };
    expect(del.specFor(p as never, "instagram", "feed", m).metaAudio).toBeUndefined();
  });
  it("the sound is part of the approved fingerprint; posts without it keep theirs", () => {
    const base = { caption: "c", hashtags: [], outputAssetIds: ["a"], coverAssetId: null, format: "reel", language: "ru", currentVersion: 0, composition: null };
    const plain = postFingerprint(base);
    expect(postFingerprint({ ...base, videoOptions: { removeSilence: true } as never })).toBe(plain);
    const a = postFingerprint({ ...base, videoOptions: { metaAudio: { id: "1" } } });
    expect(a).not.toBe(plain);
    expect(postFingerprint({ ...base, videoOptions: { metaAudio: { id: "2" } } })).not.toBe(a);
  });
});
