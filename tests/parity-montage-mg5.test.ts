/**
 * SA MG5 (как на проде SA: MONTAGE_LINK=1, MONTAGE_LEADERS=1): строка montage_runs на каждый план, правки и экспорт; сервис сам находит
 * опубликованный Reels и предлагает его одним касанием; после 3 измеренных — «Сила хука» и «Продающая сила» по своим данным; лидеры — в память монтажа.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, afterAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
let dbm: typeof import("@/lib/db");
let run: typeof import("@/lib/video-editor/montage-run");
const D = () => dbm.db(), S = () => dbm.schema;
const project = "11111111-1111-4111-8111-111111111111";
const plan = { summary: "", cuts: [{ startSec: 1, endSec: 1.5, reason: "" }], captions: { top: 1300, uppercase: false, accentWords: [], fontSize: 72, hiddenRanges: [], look: "word" }, animations: [], beats: { hook: { startSec: 0, endSec: 2, pattern: "number" } } } as never;

beforeAll(async () => { dbm = await import("@/lib/db"); run = await import("@/lib/video-editor/montage-run"); });
beforeEach(async () => { await resetDb(); });
afterAll(async () => { await dbm.closeDb(); });

async function exported(planId: string, genre: string, at: Date, sig: number[] = []) {
  await run.recordMontageRun({ planId, business: "homestory", projectId: project, genre, genreSource: "confirmed", planVersion: "owner-rules-v2", costCents: 40, features: run.planFeatures(plan, { durationSec: 30, wordCount: 60, stillCount: 24 }, 40) });
  await run.recordMontageExport({ planId, business: "homestory", exportSec: 12, final: { outputSec: 28, cuts: 4, animations: 3, zooms: 1, captionCards: 20 }, wordSig: sig }, at);
}

describe("SA MG5", () => {
  it("строка плана, правки и экспорт: только числа; шкалы без своих данных не выше 70", async () => {
    const planId = randomUUID();
    await run.recordMontageRun({ planId, business: "homestory", projectId: project, genre: "listicle", genreSource: "auto", planVersion: "owner-rules-v2", costCents: 50, features: run.planFeatures(plan, { durationSec: 30, wordCount: 60, stillCount: 24 }, 50) });
    expect(await run.recordMontageRevision({ planId, business: "homestory", costCents: 10, manual: true })).toBe(true);
    expect(await run.recordMontageRevision({ planId, business: "polar", costCents: 10, manual: true })).toBe(false);
    await run.recordMontageExport({ planId, business: "homestory", exportSec: 5, final: { outputSec: 27, cuts: 3 }, scores: { hook: 85, tempo: 50, sell: 90, judge: true, tips: 1, warnings: 0, hookData: true }, wordSig: [1, 2, 3, 0x1fffff] });
    const [row] = await D().select().from(S().montageRuns).where(eq(S().montageRuns.planId, planId));
    expect(row.revisions).toBe(1);
    expect(row.costCents).toBe(60);
    expect(row.features).toMatchObject({ hookPattern: "number", captionLook: "word", manualRevisions: 1, finalOutputSec: 27, finalCuts: 3 });
    expect(row.scores).toMatchObject({ hook: 70, sell: 70, hasData: false, basis: "rules+judge" });
    expect(row.wordSig).toEqual([1, 2, 3]);
  });

  it("находит опубликованный Reels, предлагает одним касанием; «Да» связывает, «Нет» больше не предлагает", async () => {
    const { wordSignature } = await import("@/lib/montage/link-match");
    const at = new Date(Date.now() - 3 * 86_400_000);
    const a = randomUUID(), b = randomUUID();
    await exported(a, "listicle", at, wordSignature("три ошибки при выборе штор блэкаут замер монтаж карниз"));
    await exported(b, "tutorial", at);
    await D().insert(S().mediaInsights).values([
      { igMediaId: "1790000000001", business: "homestory", channel: "instagram", mediaType: "REELS", postedAt: new Date(at.getTime() + 3600_000), caption: "Три ошибки при выборе штор: блэкаут, замер, карниз", permalink: "https://instagram.com/r/1", thumbnailUrl: "https://cdn/x.jpg" },
      { igMediaId: "1790000000002", business: "polar", channel: "instagram", mediaType: "REELS", postedAt: new Date(at.getTime() + 3600_000), caption: "сауна" },
    ]);
    expect((await run.proposeMontageLinks()).proposed).toBe(1);
    const board = await run.readMontageBoard("homestory");
    expect(board.candidates.map((c) => [c.candidate.remoteId, c.candidate.thumbnailUrl])).toEqual([["1790000000001", "https://cdn/x.jpg"]]);
    const planId = board.candidates[0].planId;
    expect(await run.decideMontageLink({ planId, business: "polar", remoteId: "1790000000001", decision: "yes" })).toBe("unknown");
    expect(await run.decideMontageLink({ planId, business: "homestory", remoteId: "1790000000001", decision: "yes" })).toBe("linked");
    expect(await run.decideMontageLink({ planId, business: "homestory", remoteId: "1790000000001", decision: "yes" })).toBe("stale");
    // the other run must not get the Reels already taken
    expect((await run.proposeMontageLinks()).proposed).toBe(0);
  });

  it("3 связанных измеренных ролика — свои данные для шкал и лидеры в память монтажа", async () => {
    const at = new Date(Date.now() - 20 * 86_400_000);
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) { const p = randomUUID(); ids.push(p); await exported(p, "listicle", at); await D().update(S().montageRuns).set({ remoteId: `17900000000${i}0` }).where(eq(S().montageRuns.planId, p)); }
    // the business's Reels group: the three montages (strong) and seven ordinary Reels
    const rows = [...[0, 1, 2].map((i) => ({ remoteId: `17900000000${i}0`, engagement: 400 })), ...Array.from({ length: 7 }, (_, i) => ({ remoteId: `1800000000${i}`, engagement: 100 }))];
    await D().insert(S().ideaOutcomes).values(rows.map((r) => ({ business: "homestory" as const, network: "instagram", format: "reel", remoteId: r.remoteId, windowKind: "final", metrics: { likes: r.engagement }, engagement: r.engagement, exposure: null, publishedAt: at })));
    const data = await run.readMontageBrandData("homestory");
    expect(data.genres.listicle?.n).toBe(3);
    expect(data.genres.listicle!.lift).toBeGreaterThan(1);
    const traits = await run.readMontageLeaderTraits("homestory");
    expect(traits.length).toBeGreaterThan(0);
    expect(traits[0]).toMatchObject({ genre: "listicle", hook: "number", captions: "word" });
    expect(await run.readMontageLeaderTraits("polar")).toEqual([]);
    const { montageSystem } = await import("@/lib/video-editor/claude-montage");
    const sys = montageSystem({ width: 1080, height: 1920, fps: 30 }, { name: "HS", colors: [] }, null, "owner-rules-v2", traits);
    expect(sys).toContain("<montage_leaders>");
    expect(sys).toContain("genre=listicle; hook=number; captions=word");
    expect(montageSystem({ width: 1080, height: 1920, fps: 30 }, { name: "HS", colors: [] }, null, "owner-rules-v2", [])).not.toContain("<montage_leaders>");
  });
});
