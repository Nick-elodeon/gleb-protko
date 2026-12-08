/**
 * «Ремикс» end to end on a real (generated) video: own pool video → worker run → 2–3 draft video projects of the SAME business.
 * Permissions and brand separation, the Polar speech rule, the gate, no end card, whole phrases, idempotent claim, interrupted runs.
 * ffmpeg runs for real; the queue and the transcriber are faked (no network).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { eq, sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { remixRun: "remix-run", renderPost: "render-post", ingestAsset: "ingest-asset" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
const transcribeAudio = vi.fn(async () => ({ text: "Вот итог работы. Мы сделали это за день. Смотрите сами.", costCents: 1 }));
vi.mock("@/lib/ai", async (orig) => ({ ...(await orig<typeof import("@/lib/ai")>()), transcribeAudio: (...a: unknown[]) => (transcribeAudio as unknown as (...x: unknown[]) => unknown)(...a) }));

type Session = import("@/lib/auth").Session;
let dbm: typeof import("@/lib/db");
let run: typeof import("@/lib/remix/run");
let flags: typeof import("@/lib/auth/flags");
let assets: typeof import("@/lib/assets");
let doc: typeof import("@/lib/video-editor/doc");
let video: typeof import("@/lib/video");
let phrases: typeof import("@/lib/remix/phrases");
const D = () => dbm.db();
const S = () => dbm.schema;

const OWNER = "00000000-0000-4000-8000-0000000000b1";
const SMM_POLAR = "00000000-0000-4000-8000-0000000000b2";
const sess = (userId: string, o: Partial<Session> = {}): Session => ({
  userId, role: "owner", name: "t", job: "owner" as Session["job"], businesses: ["polar", "homestory"],
  flags: { finance: false, health: false, export: false, approve: false }, approveLimitCents: null, features: {}, ...o,
});
const owner = () => sess(OWNER);
const smmPolar = () => sess(SMM_POLAR, { role: "staff", job: "smm" as Session["job"], businesses: ["polar"] });

const DIR = "/tmp/remix-test-src";
let SOURCE: Buffer;

/** 24 s vertical video: three scenes, «speech» = tone phrases of 2.6 s with 0.9 s pauses. */
function makeSource(): Buffer {
  mkdirSync(DIR, { recursive: true });
  const out = `${DIR}/src.mp4`;
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-t", "8", "-i", "testsrc2=s=540x960:r=25",
    "-f", "lavfi", "-t", "8", "-i", "smptebars=s=540x960:r=25",
    "-f", "lavfi", "-t", "8", "-i", "mandelbrot=s=540x960:r=25",
    "-f", "lavfi", "-t", "24", "-i", "aevalsrc='0.4*sin(2*PI*180*t)*sin(2*PI*3*t)*lt(mod(t-0.8\\,3.5)\\,2.6)*gt(t\\,0.8)':s=48000",
    "-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0,format=yuv420p[v]", "-map", "[v]", "-map", "3:a",
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "30", "-c:a", "aac", "-shortest", out]);
  return readFileSync(out);
}

async function material(business: "polar" | "homestory" | null, patch: Record<string, unknown> = {}) {
  const a = await assets.ingestBuffer({ buf: SOURCE, mime: "video/mp4", name: "obzor.mp4", source: "web", userId: OWNER, business });
  await D().update(S().materialItems).set({ state: "ready", title: "Обзор объекта", ...patch }).where(eq(S().materialItems.id, a.materialId));
  return a;
}

beforeAll(async () => {
  SOURCE = makeSource();
  dbm = await import("@/lib/db");
  run = await import("@/lib/remix/run");
  flags = await import("@/lib/auth/flags");
  assets = await import("@/lib/assets");
  doc = await import("@/lib/video-editor/doc");
  video = await import("@/lib/video");
  phrases = await import("@/lib/remix/phrases");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await resetDb();
  const { clearSettingsCache } = await import("@/lib/settings");
  clearSettingsCache();
  flags.clearFeatureFlagCache();
  transcribeAudio.mockClear();
  await D().insert(S().users).values([
    { id: OWNER, email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" },
    { id: SMM_POLAR, email: "s@t.l", name: "SMM", passwordHash: "x", role: "staff", job: "smm", businesses: ["polar"] },
  ] as never);
  await flags.setFeatureFlag("content.video", true);
});

describe("ремикс: кто и что может запускать", () => {
  it("флаг: «Ремикс» включён по умолчанию, выключается отдельно от «Видео»", async () => {
    expect(flags.FEATURE_DEFAULTS["content.remix"]).toBe(true);
    await expect(run.assertRemixEnabled()).resolves.toBeUndefined();
    await flags.setFeatureFlag("content.remix", false);
    await expect(run.assertRemixEnabled()).rejects.toMatchObject({ status: 404 });
  });

  it("бренды не смешиваются: видео HomeStory нельзя ремиксить как Polar; SMM Polar не видит и не запускает HomeStory", async () => {
    const hs = await material("homestory");
    await expect(run.createRemixRun(owner(), { business: "polar", materialId: hs.materialId })).rejects.toMatchObject({ status: 403 });
    await expect(run.createRemixRun(smmPolar(), { business: "homestory", materialId: hs.materialId })).rejects.toMatchObject({ status: 403 });
    expect((await run.remixSources(smmPolar(), "polar")).map((m) => m.id)).not.toContain(hs.materialId);
    const r = await run.createRemixRun(owner(), { business: "homestory", materialId: hs.materialId });
    expect(r.business).toBe("homestory");
    await expect(run.getRemixRun(smmPolar(), r.id)).rejects.toMatchObject({ status: 404 });
    expect(await run.listRemixRuns(smmPolar(), null)).toEqual([]);
    const { enqueue } = await import("@/lib/queue");
    expect(vi.mocked(enqueue)).toHaveBeenCalledWith("remix-run", { runId: r.id }, { singletonKey: `remix:${r.id}` });
    // the same video twice at once: refused
    await expect(run.createRemixRun(owner(), { business: "homestory", materialId: hs.materialId })).rejects.toMatchObject({ status: 409 });
  });

  it("только свои видео: чужие права, удержание — отказ; в списке их нет", async () => {
    const third = await material("polar", { rights: "third_party" });
    const hold = await material("polar", { state: "hold" });
    await expect(run.createRemixRun(owner(), { business: "polar", materialId: third.materialId })).rejects.toMatchObject({ status: 400 });
    await expect(run.createRemixRun(owner(), { business: "polar", materialId: hold.materialId })).rejects.toMatchObject({ status: 400 });
    const ids = (await run.remixSources(owner(), "polar")).map((m) => m.id);
    expect(ids).not.toContain(third.materialId);
    expect(ids).not.toContain(hold.materialId);
  });
});

describe("ремикс: сборка в воркере на настоящем видео", () => {
  it("HomeStory без расшифровки: 2–3 версии → проекты «Видео» и материалы HomeStory, целые фразы, без заставки; повторная доставка ничего не делает", async () => {
    const hs = await material("homestory");
    const r = await run.createRemixRun(owner(), { business: "homestory", materialId: hs.materialId, options: { recipes: ["A", "B", "C"] } });
    await run.executeRemixRun(r.id);
    const done = await run.getRemixRun(owner(), r.id);
    expect(done.status, done.errorCode ?? "").toBe("done");
    expect(done.speech).toBe("off");
    expect(transcribeAudio).not.toHaveBeenCalled();
    const ok = done.variants.filter((v) => v.projectId);
    expect(ok.length).toBeGreaterThanOrEqual(2);
    const { analysis } = await run.analyzeFile(`${DIR}/src.mp4`);
    expect(analysis.phrases.length).toBeGreaterThan(3);
    for (const v of ok) {
      const [p] = await D().select().from(S().videoProjects).where(eq(S().videoProjects.id, v.projectId!));
      expect(p.business).toBe("homestory");
      expect(p.status).toBe("draft");
      const [m] = await D().select().from(S().materialItems).where(eq(S().materialItems.id, v.materialId!));
      expect(m.business).toBe("homestory");
      // a remix render is a working file: never a second item in «Материалы» (owner 08.12)
      expect(m.internal).toBe(true);
      const [ver] = await D().select().from(S().videoVersions).where(eq(S().videoVersions.projectId, p.id));
      const parsed = doc.parseDoc(ver.doc);
      expect(parsed.ok).toBe(true);
      expect((ver.doc as { overlays: Array<{ kind: string }> }).overlays.some((o) => o.kind === "endcard")).toBe(false);
      expect(phrases.cutsInsidePhrases(v.segments, analysis.phrases)).toEqual([]);
      const [a] = await D().select().from(S().assets).where(eq(S().assets.id, v.assetId!));
      const { objectToFile } = await import("@/lib/storage");
      const info = await video.probe(await objectToFile(a.storageKey, "/tmp"));
      expect(info.width).toBe(1080); expect(info.height).toBe(1920); expect(info.hasAudio).toBe(true);
      expect(Math.abs(info.duration - v.durationSec)).toBeLessThan(0.3);
      expect(info.duration).toBeLessThanOrEqual(58);
    }
    const { listMaterials } = await import("@/lib/pool/query");
    expect((await listMaterials(owner(), {})).items.map((i) => i.id)).toEqual([hs.materialId]);
    // a second delivery of the same job finds the run taken: no new versions
    await run.executeRemixRun(r.id);
    expect((await run.getRemixRun(owner(), r.id)).variants.length).toBe(done.variants.length);
    const dto = run.remixRunDto(done);
    expect(JSON.stringify(dto)).not.toMatch(/storage|pool\/20/u);
    expect(dto.variants[0].projectUrl).toMatch(/^\/content\/video\/[0-9a-f-]{36}\?source=/u);
  });

  it("Polar: речь в ИИ не уходит даже с галочкой; версии собираются без титров", async () => {
    const pl = await material("polar");
    const r = await run.createRemixRun(owner(), { business: "polar", materialId: pl.materialId, aiSpeech: true, options: { recipes: ["A", "C"] } });
    await run.executeRemixRun(r.id);
    const done = await run.getRemixRun(owner(), r.id);
    expect(done.status, done.errorCode ?? "").toBe("done");
    expect(done.speech).toBe("blocked_polar");
    expect(transcribeAudio).not.toHaveBeenCalled();
    expect(done.variants.every((v) => !v.captions)).toBe(true);
  });

  it("HomeStory с галочкой: речь расшифрована, но материал с возможными детьми — гейт закрывает расшифровку", async () => {
    const ok = await material("homestory");
    const r1 = await run.createRemixRun(owner(), { business: "homestory", materialId: ok.materialId, aiSpeech: true, options: { recipes: ["B", "C"] } });
    await run.executeRemixRun(r1.id);
    const d1 = await run.getRemixRun(owner(), r1.id);
    expect(d1.speech).toBe("transcribed");
    expect(transcribeAudio).toHaveBeenCalled();
    expect(d1.variants.filter((v) => v.projectId).length).toBeGreaterThanOrEqual(2);
    transcribeAudio.mockClear();
    const kids = await material("homestory", { minorsPossible: true });
    const r2 = await run.createRemixRun(owner(), { business: "homestory", materialId: kids.materialId, aiSpeech: true });
    await run.executeRemixRun(r2.id);
    expect((await run.getRemixRun(owner(), r2.id)).speech).toBe("blocked_gate");
    expect(transcribeAudio).not.toHaveBeenCalled();
  });

  it("удалённый исходник — понятная ошибка; зависший запуск показывается прерванным", async () => {
    const hs = await material("homestory");
    const r = await run.createRemixRun(owner(), { business: "homestory", materialId: hs.materialId });
    await D().update(S().materialItems).set({ deletedAt: new Date() }).where(eq(S().materialItems.id, hs.materialId));
    await run.executeRemixRun(r.id);
    expect((await run.getRemixRun(owner(), r.id))).toMatchObject({ status: "failed", errorCode: "REMIX_SOURCE_GONE" });
    const hs2 = await material("homestory");
    const r2 = await run.createRemixRun(owner(), { business: "homestory", materialId: hs2.materialId });
    await D().execute(sql`update remix_projects set status = 'running', created_at = now() - interval '3 hours', data = data || '{"startedAt":"2020-01-01T00:00:00Z"}'::jsonb where id = ${r2.id}`);
    expect((await run.getRemixRun(owner(), r2.id))).toMatchObject({ status: "failed", errorCode: "REMIX_INTERRUPTED" });
  });
});
