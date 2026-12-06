/**
 * SA MG6 «монтаж по примеру» (включён по умолчанию, как на проде SA: MONTAGE_REFERENCE=1; только для планов V2/V3).
 * Из примера в модель уходят только ≤6 маленьких кадров через гейт; ответ — закрытые списки; сбой = только ритм («partial»).
 */
import { describe, expect, it, vi } from "vitest";
import { assembleSkeleton, NEUTRAL_LOOK } from "@/lib/montage/reference-skeleton";

const store = vi.fn();
vi.mock("@/lib/video-editor/frames", () => ({ storeSheets: (...a: unknown[]) => store(...a), dropSheets: vi.fn(async () => undefined) }));
vi.mock("@/lib/storage", () => ({ getObject: vi.fn(async () => Buffer.from([0xff, 0xd8, 1])) }));
vi.mock("@/lib/db", () => ({ db: () => ({ select: () => ({ from: () => ({ where: async () => [{ id: "a1", key: "k1" }, { id: "a2", key: "k2" }] }) }) }), schema: { assets: { id: "id", storageKey: "k" } } }));

const measured = { durationSec: 20, shots: [2, 3, 5, 10], speechRatio: 0.8, wpm: 150 };
const base = { business: "homestory" as const, projectId: "11111111-1111-4111-8111-111111111111", userId: null, measured, stills: [Buffer.from([0xff, 0xd8]), Buffer.from([0xff, 0xd8])] };

describe("монтаж по примеру (SA MG6)", () => {
  it("вид читается быстрой моделью с промптом SA; ответ вне списков отбрасывается", async () => {
    const { readReference, REFERENCE_AGENT } = await import("@/lib/video-editor/montage-reference");
    store.mockResolvedValue({ assetIds: ["a1", "a2"], allowed: ["a1", "a2"], refused: 0, times: [[0], [1]] });
    const ask = vi.fn(async () => ({ text: JSON.stringify({ captionsPresent: true, band: "middle", wordsPerCard: "2", case: "upper", highlight: true, box: false, hookKind: "nope", textOnScreenSec: 99, textDensity: "high", loopEnding: false, needsUnsupported: ["music", "x"] }), stopReason: "end_turn", costCents: 0, aiRunId: "r", model: "m" }));
    const r = await readReference(base, ask as never);
    expect(r.partial).toBe(false);
    expect(r.skeleton?.captions).toMatchObject({ present: true, wordsPerCard: 2, case: "upper", highlight: true });
    expect(r.skeleton?.hook.kind).toBe(NEUTRAL_LOOK.hook.kind);
    expect(r.skeleton?.hook.textOnScreenSec).toBe(10);
    expect(r.skeleton?.needsUnsupported).toEqual(["music"]);
    const call = (ask.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(call).toMatchObject({ agentKey: REFERENCE_AGENT, tier: "fast", effort: "low", maxTokens: 500, inlineImageAssetIds: ["a1", "a2"] });
    expect(String(call.system)).toMatch(/^You describe HOW a short video looks/u);
  });
  it("гейт не пустил кадры или модель упала — только ритм, partial", async () => {
    const { readReference } = await import("@/lib/video-editor/montage-reference");
    store.mockResolvedValue({ assetIds: ["a1", "a2"], allowed: ["a1"], refused: 1, times: [[0], [1]] });
    const ask = vi.fn();
    expect(await readReference(base, ask as never)).toEqual({ skeleton: assembleSkeleton(measured, NEUTRAL_LOOK), partial: true });
    expect(ask).not.toHaveBeenCalled();
    store.mockResolvedValue({ assetIds: ["a1", "a2"], allowed: ["a1", "a2"], refused: 0, times: [[0], [1]] });
    expect((await readReference(base, vi.fn(async () => { throw new Error("x"); }) as never)).partial).toBe(true);
  });
  it("включён по умолчанию для V2/V3, выключается MONTAGE_REFERENCE=0 и для V1; без примера запрос не меняется", async () => {
    const { referenceFor, montageReferenceEnabled } = await import("@/lib/video-editor/montage-reference");
    const sk = assembleSkeleton(measured, NEUTRAL_LOOK);
    expect(montageReferenceEnabled({} as NodeJS.ProcessEnv, "owner-rules-v2" as never)).toBe(true);
    expect(montageReferenceEnabled({ MONTAGE_REFERENCE: "0" } as unknown as NodeJS.ProcessEnv, "owner-rules-v2" as never)).toBe(false);
    expect(referenceFor(sk, "owner-rules-v1" as never, {} as NodeJS.ProcessEnv)).toEqual({});
    expect(referenceFor(undefined, "owner-rules-v2" as never, {} as NodeJS.ProcessEnv)).toEqual({});
    expect(referenceFor({ ...sk, extra: "слово из примера" }, "owner-rules-v2" as never, {} as NodeJS.ProcessEnv).reference).toEqual(sk);
  });
});
