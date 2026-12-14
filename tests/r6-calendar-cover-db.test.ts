/**
 * Round 6 (14.12): the calendar's side panel showed a big grey tile instead of the picture — its `/api/media/<id>` route never existed.
 * Now: the first public picture (cover, first slide, first photo) as `/api/files/<key>`, else a Reels video's first frame; without
 * media a compact format mark. Private test DB + pure parts.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
const D = () => dbm.db();
const S = () => dbm.schema;
beforeAll(async () => { dbm = await import("@/lib/db"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); });

const asset = async (kind: "image" | "video", key: string, visibility: "public" | "private" = "public") =>
  (await D().insert(S().assets).values({ kind, storageKey: key, mime: kind === "image" ? "image/jpeg" : "video/mp4", visibility } as never).returning())[0]!.id;

describe("calendar covers", () => {
  it("the first public picture; a video when there is no picture; nothing without media", async () => {
    const { postCovers } = await import("@/lib/content/d/calendar-read");
    const priv = await asset("image", "p/private.jpg", "private");
    const slide = await asset("image", "c/slide1.png");
    const vid = await asset("video", "v/reel.mp4");
    const m = await postCovers([
      { id: "a", coverAssetId: null, outputAssetIds: [slide], sourceAssetIds: [] },
      { id: "b", coverAssetId: priv, outputAssetIds: [vid], sourceAssetIds: [] },
      { id: "c", coverAssetId: null, outputAssetIds: [], sourceAssetIds: [] },
    ]);
    expect(m.get("a")).toBe("/api/files/c/slide1.png");
    expect(m.get("b")).toBe("video:/api/files/v/reel.mp4");
    expect(m.has("c")).toBe(false);
  });
  it("the card reads them (no /api/media) and a card without media has a compact mark", async () => {
    const { coverSrc, coverVideo } = await import("@/components/content/cal/calendar-format");
    expect(coverSrc("/api/files/c/slide1.png")).toBe("/api/files/c/slide1.png");
    expect(coverSrc("/api/media/abc")).toBeUndefined();
    expect(coverVideo("video:/api/files/v/reel.mp4")).toBe("/api/files/v/reel.mp4#t=0.1");
    expect(coverSrc("video:/api/files/v/reel.mp4")).toBeUndefined();
    const card = readFileSync("src/components/content/cal/entry-card.tsx", "utf8");
    expect(card).toMatch(/data-empty="" data-testid="calendar-entry-nocover"/);
    expect(readFileSync("src/app/cal.css", "utf8")).toMatch(/\.cal-card-cover\[data-empty\] \{[^}]*width: 40px/);
  });
});
