/**
 * Music library of a business: upload metadata, the default track per business, business isolation (list / file / edit / delete /
 * montage reference), soft delete, rights (read = staff of the business, write = content.write), and the new-project default.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { and, eq, isNull, sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let lib: typeof import("@/lib/video-editor/music-library");
let svc: typeof import("@/lib/video-editor/service");
let doc: typeof import("@/lib/video-editor/doc");
let storage: typeof import("@/lib/storage");
type Session = import("@/lib/auth").Session;
const D = () => dbm.db();
const S = () => dbm.schema;

const sess = (role: Session["role"], o: Partial<Session> = {}): Session => ({
  userId: o.userId ?? "00000000-0000-4000-8000-0000000000a1", role, name: role, job: (o.job ?? (role === "owner" ? "owner" : "manager")) as Session["job"],
  businesses: o.businesses ?? ["polar", "homestory"], flags: { finance: false, health: false, export: false, approve: false }, approveLimitCents: null, features: {}, ...o,
});
const owner = () => sess("owner");
const smmPolar = () => sess("staff", { job: "smm", businesses: ["polar"], userId: "00000000-0000-4000-8000-0000000000a2" });
const smmHome = () => sess("staff", { job: "smm", businesses: ["homestory"], userId: "00000000-0000-4000-8000-0000000000a4" });
const viewerPolar = () => sess("viewer", { job: "viewer" as Session["job"], businesses: ["polar"], userId: "00000000-0000-4000-8000-0000000000a3" });

const mp3 = (n = 2000) => Buffer.concat([Buffer.from("ID3\x03\x00\x00\x00\x00\x00\x00"), Buffer.alloc(n, 1)]);
const wav = () => Buffer.concat([Buffer.from("RIFF"), Buffer.from([1, 0, 0, 0]), Buffer.from("WAVEfmt "), Buffer.alloc(100)]);
const m4a = () => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypM4A "), Buffer.alloc(100)]);

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  lib = await import("@/lib/video-editor/music-library");
  svc = await import("@/lib/video-editor/service");
  doc = await import("@/lib/video-editor/doc");
  storage = await import("@/lib/storage");
}, 120_000);
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await D().execute(sql`truncate music_tracks, assets, audit_log, domain_events, video_versions, video_projects restart identity cascade`); });

describe("upload", () => {
  it("stores a private audio asset + metadata; the first track of a business becomes its default", async () => {
    const t = await lib.uploadTrack(owner(), { business: "polar", fileName: "Calm Morning.mp3", data: mp3(), tags: "спокойная, Спокойная, утро", durationSec: 93.456 });
    expect(t).toMatchObject({ business: "polar", name: "Calm Morning", tags: ["спокойная", "утро"], durationSec: 93.46, mime: "audio/mpeg", isDefault: true });
    expect(t.url).toBe(`/api/video/music/${t.id}/file`);
    const [row] = await D().select().from(S().musicTracks).where(eq(S().musicTracks.id, t.id));
    const [asset] = await D().select().from(S().assets).where(eq(S().assets.id, row.assetId));
    expect(asset).toMatchObject({ kind: "audio", visibility: "private", dataClass: "C2", bytes: mp3().length });
    expect(asset.storageKey).toMatch(/^att\//u); // never a public `aud/…` key
    expect((await storage.getObject(asset.storageKey)).length).toBe(mp3().length);
    const log = await D().select().from(S().auditLog);
    expect(log.some((l) => l.entityType === "music_track" && l.action === "create")).toBe(true);
  });
  it("recognises MP3, M4A, WAV by the bytes, not by the name; refuses everything else", async () => {
    expect((await lib.uploadTrack(owner(), { business: "polar", fileName: "a.bin", data: wav() })).mime).toBe("audio/wav");
    expect((await lib.uploadTrack(owner(), { business: "polar", fileName: "b.txt", data: m4a() })).mime).toBe("audio/mp4");
    await expect(lib.uploadTrack(owner(), { business: "polar", fileName: "c.mp3", data: Buffer.from("this is not audio at all, just text") })).rejects.toMatchObject({ status: 422 });
    await expect(lib.uploadTrack(owner(), { business: "polar", fileName: "d.mp3", data: Buffer.alloc(0) })).rejects.toMatchObject({ status: 400 });
    expect(lib.sniffAudio(Buffer.concat([Buffer.from([0xff, 0xf1]), Buffer.alloc(20)]))?.ext).toBe("aac");
    expect(lib.sniffAudio(Buffer.concat([Buffer.from("OggS"), Buffer.alloc(20)]))?.ext).toBe("ogg");
  });
  it("refuses a file over 30 MB", async () => {
    await expect(lib.uploadTrack(owner(), { business: "polar", fileName: "big.mp3", data: mp3(30 * 1024 * 1024 + 1) })).rejects.toMatchObject({ status: 413 });
  });
  it("the library holds at most 50 tracks per business", async () => {
    for (let i = 0; i < lib.MUSIC_LIMITS.maxPerBusiness; i++) await D().insert(S().musicTracks).values({ business: "polar", assetId: "00000000-0000-4000-8000-000000000001", name: `t${i}` });
    await expect(lib.uploadTrack(owner(), { business: "polar", fileName: "x.mp3", data: mp3() })).rejects.toMatchObject({ status: 422 });
    await lib.uploadTrack(owner(), { business: "homestory", fileName: "x.mp3", data: mp3() }); // the other business has its own room
  });
});

describe("default track per business", () => {
  it("one default per business; marking another moves it; the other business is untouched", async () => {
    const a = await lib.uploadTrack(owner(), { business: "polar", fileName: "a.mp3", data: mp3() });
    const b = await lib.uploadTrack(owner(), { business: "polar", fileName: "b.mp3", data: mp3() });
    const h = await lib.uploadTrack(owner(), { business: "homestory", fileName: "h.mp3", data: mp3() });
    expect([a.isDefault, b.isDefault, h.isDefault]).toEqual([true, false, true]);
    await lib.updateTrack(owner(), b.id, { isDefault: true });
    const list = await lib.listTracks(owner(), "polar");
    expect(list.filter((x) => x.isDefault).map((x) => x.name)).toEqual(["b"]);
    expect(list[0].name).toBe("b"); // the default is listed first
    expect((await lib.defaultTrackOf("polar"))?.id).toBe(b.id);
    expect((await lib.defaultTrackOf("homestory"))?.id).toBe(h.id);
    await lib.updateTrack(owner(), b.id, { isDefault: false });
    expect(await lib.defaultTrackOf("polar")).toBeNull();
  });
  it("the database itself refuses two defaults in one business", async () => {
    const mk = () => D().insert(S().musicTracks).values({ business: "polar", assetId: "00000000-0000-4000-8000-000000000001", name: "x", isDefault: true });
    await mk();
    await expect(mk()).rejects.toThrow();
  });
  it("a new project starts with the default track (and without one, with no music)", async () => {
    const none = await svc.projectDefaults("polar");
    expect(none.defaultTrack).toBeNull();
    expect(svc.startMusic(none)).toEqual({});
    const t = await lib.uploadTrack(owner(), { business: "polar", fileName: "Theme.mp3", data: mp3() });
    const d = await svc.projectDefaults("polar");
    expect(d.defaultTrack).toEqual({ id: t.id, name: "Theme" });
    const start = svc.startMusic(d) as { music: Record<string, unknown> };
    expect(start.music).toMatchObject({ name: "Theme", trackId: t.id, volume: d.music.volume, duck: d.music.duck });
    expect(doc.MusicSettings.safeParse(start.music).success).toBe(true);
    expect(svc.startMusic(await svc.projectDefaults("homestory"))).toEqual({}); // the other business has no default
  });
});

describe("business isolation", () => {
  it("list, file, rename, delete: a person of the other business gets nothing (404, or 403 for writing into the business)", async () => {
    const t = await lib.uploadTrack(owner(), { business: "polar", fileName: "a.mp3", data: mp3() });
    await expect(lib.listTracks(smmHome(), "polar")).rejects.toMatchObject({ status: 404 });
    await expect(lib.trackFile(smmHome(), t.id)).rejects.toMatchObject({ status: 404 });
    await expect(lib.updateTrack(smmHome(), t.id, { name: "x" })).rejects.toMatchObject({ status: 404 });
    await expect(lib.deleteTrack(smmHome(), t.id)).rejects.toMatchObject({ status: 404 });
    await expect(lib.uploadTrack(smmHome(), { business: "polar", fileName: "z.mp3", data: mp3() })).rejects.toMatchObject({ status: 403 });
    expect((await lib.listTracks(smmHome(), "homestory"))).toEqual([]);
    expect((await lib.trackFile(smmPolar(), t.id)).mime).toBe("audio/mpeg");
  });
  it("read for staff of the business, write needs content.write: a viewer can list and fetch but not change", async () => {
    const t = await lib.uploadTrack(smmPolar(), { business: "polar", fileName: "a.mp3", data: mp3() });
    expect(await lib.listTracks(viewerPolar(), "polar")).toHaveLength(1);
    await expect(lib.updateTrack(viewerPolar(), t.id, { name: "x" })).rejects.toMatchObject({ status: 403 });
    await expect(lib.deleteTrack(viewerPolar(), t.id)).rejects.toMatchObject({ status: 403 });
    await expect(lib.uploadTrack(viewerPolar(), { business: "polar", fileName: "b.mp3", data: mp3() })).rejects.toMatchObject({ status: 403 });
  });
  it("a montage never references the other business's track: the reference is dropped on create and on save", async () => {
    const polar = await lib.uploadTrack(owner(), { business: "polar", fileName: "p.mp3", data: mp3() });
    const home = await lib.uploadTrack(owner(), { business: "homestory", fileName: "h.mp3", data: mp3() });
    expect(await lib.trackBelongs(polar.id, "polar")).toBe(true);
    expect(await lib.trackBelongs(polar.id, "homestory")).toBe(false);
    const d = await svc.projectDefaults("polar");
    const base = { duration: 10, cuts: [], words: [], cards: [], overlays: [], zooms: [], captionOff: [], style: d.style, frame: d.frame };
    const mine = await svc.createProject(owner(), { business: "polar", title: "Мой", doc: { ...base, music: { name: "p", trackId: polar.id, ...d.music } } });
    const foreign = await svc.createProject(owner(), { business: "polar", title: "Чужой", doc: { ...base, music: { name: "h", trackId: home.id, ...d.music } } });
    expect((await svc.getVersion(owner(), mine.id, 1)).doc.music?.trackId).toBe(polar.id);
    const fdoc = (await svc.getVersion(owner(), foreign.id, 1)).doc;
    expect(fdoc.music?.trackId).toBeUndefined();
    expect(fdoc.music?.name).toBe("h");
    // saving a new version with the other business's id drops it too
    const saved = await svc.saveVersion(owner(), mine.id, { baseVersion: 1, doc: { ...base, duration: 11, music: { name: "h", trackId: home.id, ...d.music } } });
    expect((await svc.getVersion(owner(), mine.id, saved.version)).doc.music?.trackId).toBeUndefined();
  });
});

describe("soft delete", () => {
  it("the track disappears from the list and the file route, the rows and the file stay; a deleted default leaves no default", async () => {
    const t = await lib.uploadTrack(owner(), { business: "polar", fileName: "a.mp3", data: mp3() });
    const [row] = await D().select().from(S().musicTracks).where(eq(S().musicTracks.id, t.id));
    const [asset] = await D().select().from(S().assets).where(eq(S().assets.id, row.assetId));
    await lib.deleteTrack(owner(), t.id);
    expect(await lib.listTracks(owner(), "polar")).toEqual([]);
    await expect(lib.trackFile(owner(), t.id)).rejects.toMatchObject({ status: 404 });
    await expect(lib.updateTrack(owner(), t.id, { name: "x" })).rejects.toMatchObject({ status: 404 });
    expect(await lib.defaultTrackOf("polar")).toBeNull();
    expect(await lib.trackBelongs(t.id, "polar")).toBe(false);
    const [after] = await D().select().from(S().musicTracks).where(eq(S().musicTracks.id, t.id));
    expect(after.deletedAt).not.toBeNull();
    expect((await storage.getObject(asset.storageKey)).length).toBeGreaterThan(0); // soft: the bytes are kept
    const [a2] = await D().select().from(S().assets).where(and(eq(S().assets.id, asset.id), isNull(S().assets.deletedAt)));
    expect(a2).toBeUndefined();
  });
  it("a new default can be uploaded after the old one was deleted", async () => {
    const a = await lib.uploadTrack(owner(), { business: "polar", fileName: "a.mp3", data: mp3() });
    await lib.deleteTrack(owner(), a.id);
    const b = await lib.uploadTrack(owner(), { business: "polar", fileName: "b.mp3", data: mp3() });
    expect(b.isDefault).toBe(true); // first live track of the business
  });
  it("a project that referenced the deleted track saves again (the reference is dropped, the name stays)", async () => {
    const t = await lib.uploadTrack(owner(), { business: "polar", fileName: "a.mp3", data: mp3() });
    const d = await svc.projectDefaults("polar");
    const base = { duration: 10, cuts: [], words: [], cards: [], overlays: [], zooms: [], captionOff: [], style: d.style, frame: d.frame };
    const p = await svc.createProject(owner(), { business: "polar", title: "x", doc: { ...base, music: { name: "a", trackId: t.id, ...d.music } } });
    await lib.deleteTrack(owner(), t.id);
    const r = await svc.saveVersion(owner(), p.id, { baseVersion: 1, doc: { ...base, duration: 12, music: { name: "a", trackId: t.id, ...d.music } } });
    const saved = (await svc.getVersion(owner(), p.id, r.version)).doc;
    expect(saved.music?.trackId).toBeUndefined();
    expect(saved.music?.name).toBe("a");
  });
});

describe("rename and tags", () => {
  it("rename trims and refuses an empty name; tags are cleaned, de-duplicated and capped", async () => {
    const t = await lib.uploadTrack(owner(), { business: "polar", fileName: "a.mp3", data: mp3() });
    const r = await lib.updateTrack(owner(), t.id, { name: "  Новое   имя  ", tags: ["Энергичная", "энергичная", " ", ...Array.from({ length: 12 }, (_, i) => `т${i}`)] });
    expect(r.name).toBe("Новое имя");
    expect(r.tags).toHaveLength(lib.MUSIC_LIMITS.maxTags);
    expect(r.tags[0]).toBe("Энергичная");
    await expect(lib.updateTrack(owner(), t.id, { name: "   " })).rejects.toMatchObject({ status: 400 });
  });
});
