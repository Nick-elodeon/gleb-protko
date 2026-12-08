/**
 * Owner 08.12 (screenshot): one uploaded 71 s video showed up in «Материалы» with five more pieces cut from it.
 * «Не надо в библиотеку из 1 моего файла добавлять ещё много потом вырезок. Это путает».
 * Working files the panel makes (b-roll cuts, frame sheets, assembled draft, remix renders, montage export) are hidden rows
 * (`material_items.internal`): the editor, the AI gate and `/api/pool/[id]` still find them by asset id; no list a person sees shows them.
 * Plus the 0046 migration hides the rows the old code already made. ffmpeg runs for real; the queue is faked.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { eq, sql } from "drizzle-orm";
import sharp from "sharp";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { renderPost: "render-post", ingestAsset: "ingest-asset" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

type Session = import("@/lib/auth").Session;
let dbm: typeof import("@/lib/db");
let assets: typeof import("@/lib/assets");
let query: typeof import("@/lib/pool/query");
let gate: typeof import("@/lib/pool/gate");
let broll: typeof import("@/lib/video-editor/broll-clip");
let frames: typeof import("@/lib/video-editor/frames");
let svc: typeof import("@/lib/video-editor/service");
let fm: typeof import("@/lib/video-editor/from-materials");
let remix: typeof import("@/lib/remix/run");
let flags: typeof import("@/lib/auth/flags");
const D = () => dbm.db();
const S = () => dbm.schema;
const OWNER = "00000000-0000-4000-8000-0000000000c1";
const owner = (): Session => ({
  userId: OWNER, role: "owner", name: "t", job: "owner" as Session["job"], businesses: ["polar", "homestory"],
  flags: { finance: false, health: false, export: false, approve: false }, approveLimitCents: null, features: {},
});
const DIR = "/tmp/pool-no-clips";
let SOURCE: Buffer;

/** 12 s vertical video with sound (the owner's upload). */
function makeSource(): Buffer {
  mkdirSync(DIR, { recursive: true });
  const out = `${DIR}/src.mp4`;
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-t", "12", "-i", "testsrc2=s=540x960:r=25",
    "-f", "lavfi", "-t", "12", "-i", "sine=f=220:sample_rate=48000", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "30", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", out]);
  return readFileSync(out);
}

const listed = async () => (await query.listMaterials(owner(), {})).items;

beforeAll(async () => {
  dbm = await import("@/lib/db");
  assets = await import("@/lib/assets");
  query = await import("@/lib/pool/query");
  gate = await import("@/lib/pool/gate");
  broll = await import("@/lib/video-editor/broll-clip");
  frames = await import("@/lib/video-editor/frames");
  svc = await import("@/lib/video-editor/service");
  fm = await import("@/lib/video-editor/from-materials");
  remix = await import("@/lib/remix/run");
  flags = await import("@/lib/auth/flags");
  SOURCE = makeSource();
}, 60_000);
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await resetDb();
  const { clearFeatureFlagCache } = await import("@/lib/auth/flags");
  clearFeatureFlagCache();
  await D().insert(S().users).values({ id: OWNER, email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" });
  await flags.setFeatureFlag("content.video", true);
});

async function upload() {
  const a = await assets.ingestBuffer({ buf: SOURCE, mime: "video/mp4", name: "IMG_0071.MOV", source: "web", userId: OWNER, business: "polar" });
  await D().update(S().materialItems).set({ peopleState: "none", peopleSource: "human", aiAllowed: true }).where(eq(S().materialItems.id, a.materialId));
  return a;
}
const rowOf = async (assetId: string) => (await D().select().from(S().materialItems).where(eq(S().materialItems.assetId, assetId)))[0];

describe("one uploaded file stays one file in «Материалы»", () => {
  it("b-roll cuts (editor «Свой материал» and «Ролик из материалов»): hidden rows with the source's marks; the editor still plays them", async () => {
    const up = await upload();
    const cuts = [];
    for (const start of [0.5, 3, 5.5, 8, 10]) cuts.push(await broll.brollFromMaterial({ assetId: up.id, start, len: 1.5, business: "polar", userId: OWNER }));
    expect(cuts).toHaveLength(5);
    for (const c of cuts) {
      const m = await rowOf(c.assetId);
      expect(m.internal).toBe(true);
      // the privacy marks travel with the cut (AI gate, publication gate)
      expect(m).toMatchObject({ business: "polar", peopleState: "none", rights: "own" });
      const [a] = await D().select().from(S().assets).where(eq(S().assets.id, c.assetId));
      expect(a.source).toBe("system");
      // the editor / `/api/pool/[id]/original` resolve the clip by asset id
      expect((await gate.materialOfAsset(c.assetId))?.id).toBe(m.id);
    }
    const items = await listed();
    expect(items.map((i) => i.assetId)).toEqual([up.id]);
    expect(await query.poolCounts(owner())).toMatchObject({ inbox: 1 });
    expect((await query.poolMonths(owner(), {})).reduce((n, m) => n + m.n, 0)).toBe(1);
  });

  it("frame sheets for the AI montage: hidden, the gate still decides on their marks", async () => {
    const jpeg = await sharp({ create: { width: 320, height: 568, channels: 3, background: "#3a7ca5" } }).jpeg().toBuffer();
    const sheets = await frames.contactSheets([0, 1, 2, 3].map((t) => ({ t, jpeg })));
    const st = await frames.storeSheets(sheets, { business: "polar", userId: OWNER, peopleFree: true, aiAllowed: true });
    expect(st.assetIds.length).toBe(sheets.length);
    for (const id of st.assetIds) expect((await rowOf(id)).internal).toBe(true);
    expect(st.allowed).toEqual(st.assetIds);
    expect(await listed()).toEqual([]);
  });

  it("the assembled draft source (stored like from-materials.ts does): hidden; the picker of «Ролик из материалов» / remix offers only the upload", async () => {
    const up = await upload();
    const draft = await assets.storeSystemAsset({ buf: SOURCE, mime: "video/mp4", name: "Obzor.mp4", source: "system", userId: OWNER, business: "polar" });
    expect((await rowOf(draft.id)).internal).toBe(true);
    expect((await listed()).map((i) => i.assetId)).toEqual([up.id]);
    expect((await fm.recentVideoMaterials(owner())).map((r) => r.assetId)).toEqual([up.id]);
    expect((await remix.remixSources(owner(), "polar")).map((r) => r.assetId)).toEqual([up.id]);
  });

  it("montage export: on the project and the post (video list), never in «Материалы»", async () => {
    const up = await upload();
    const d = await svc.projectDefaults("polar");
    const p = await svc.createProject(owner(), { business: "polar", title: "Ледяная ванна утром", source: { name: "IMG_0071.MOV", bytes: SOURCE.length, durationSec: 12 }, doc: { duration: 12, words: [], cards: [], cuts: [], overlays: [], zooms: [], captionOff: [], style: d.style, frame: d.frame } });
    const { postId } = await svc.linkToPost(owner(), p.id, { create: true });
    const r = await svc.attachExport(owner(), p.id, { buf: SOURCE, mime: "video/mp4", name: "Ледяная ванна утром.mp4", version: 1 });
    const m = await rowOf(r.assetId);
    expect(m).toMatchObject({ internal: true, title: "Монтаж: Ледяная ванна утром" });
    expect((await svc.getProject(owner(), p.id)).exportAssetId).toBe(r.assetId);
    const [post] = await D().select().from(S().posts).where(eq(S().posts.id, postId));
    expect(post.sourceAssetIds).toEqual([r.assetId]);
    expect((await svc.listProjects(owner())).map((x) => x.id)).toContain(p.id);
    expect((await listed()).map((i) => i.assetId)).toEqual([up.id]);
  });
});

describe("0046_material_internal: rows the old code made are hidden, nothing deleted", () => {
  it("system/render assets, project exports, post results and «Монтаж: …» rows → internal; the owner's uploads stay", async () => {
    const mk = async (source: string, name: string, title: string | null = null) => {
      const [a] = await D().insert(S().assets).values({ kind: "video", storageKey: `pool/2026/12/${Math.random().toString(36).slice(2)}.mp4`, mime: "video/mp4", bytes: 1000, source, originalName: name, visibility: "private", dataClass: "C2" } as never).returning();
      const [m] = await D().insert(S().materialItems).values({ business: "polar", kind: "video", assetId: a.id, title }).returning();
      return { a, m };
    };
    const own = await mk("web", "IMG_0071.MOV");
    // a captions-only project of the upload is titled after the file: the upload must NOT be taken for an export
    await D().insert(S().videoProjects).values({ business: "polar", title: "IMG_0071", createdBy: OWNER } as never);
    const cuts = await Promise.all([1, 2, 3, 4].map((i) => mk("system", `IMG_0071 · ${i}.0 с.mp4`, `Подсъём: IMG_0071 · ${i}.0 с`)));
    const slide = await mk("render", "slide.jpg");
    const exp = await mk("web", "Ледяная ванна.mp4", "Монтаж: Ледяная ванна");
    await D().insert(S().videoProjects).values({ business: "polar", title: "Ледяная ванна", createdBy: OWNER, exportAssetId: exp.a.id } as never);
    const oldExp = await mk("web", "Ледяная ванна (1).mp4", "Монтаж: Ледяная ванна");
    const postOut = await mk("web", "reel.mp4");
    await D().insert(S().posts).values({ format: "reel", business: "polar", outputAssetIds: [postOut.a.id] } as never);
    // before the migration the source rule already hides system/render; the exports (source «web») still show
    expect((await listed()).map((i) => i.id).sort()).toEqual([own.m.id, exp.m.id, oldExp.m.id, postOut.m.id].sort());

    const file = readFileSync("drizzle/0046_material_internal.sql", "utf8");
    const update = file.split("--> statement-breakpoint").find((s) => s.includes("DO $$"))!;
    await D().update(S().materialItems).set({ internal: false });
    await D().execute(sql.raw(update));
    const hidden = (await D().select({ id: S().materialItems.id }).from(S().materialItems).where(eq(S().materialItems.internal, true))).map((r) => r.id).sort();
    console.log(`[0046] test DB: ${hidden.length} of 9 material rows hidden`);
    expect(hidden).toEqual([...cuts.map((c) => c.m.id), slide.m.id, exp.m.id, oldExp.m.id, postOut.m.id].sort());
    expect((await listed()).map((i) => i.id)).toEqual([own.m.id]);
    // nothing deleted: every asset and row is still there
    expect((await D().select({ n: sql<number>`count(*)::int` }).from(S().assets))[0].n).toBe(9);
    expect((await D().select({ n: sql<number>`count(*)::int` }).from(S().materialItems).where(sql`deleted_at is null`))[0].n).toBe(9);
  });
});
