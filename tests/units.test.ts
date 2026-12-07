import { describe, it, expect } from "vitest";
import { keepSegments, capSegments } from "@/lib/video";
import { validateGenerated } from "@/lib/ai";
import { countActions, mapAttendance } from "@/lib/sync";
import { encrypt, decrypt } from "@/lib/crypto";

describe("video segments", () => {
  it("inverts silences into padded speech segments and merges small gaps", () => {
    const segs = keepSegments([{ start: 2, end: 4 }, { start: 4.2, end: 5 }, { start: 9, end: Infinity }], 10);
    expect(segs).toEqual([{ start: 0, end: 2.15 }, { start: 4.85, end: 9.15 }]);
  });
  it("caps total duration", () => {
    const c = capSegments([{ start: 0, end: 30 }, { start: 40, end: 80 }], 45);
    expect(c.reduce((s, x) => s + x.end - x.start, 0)).toBe(45);
  });
});

describe("AI output validation", () => {
  const assets = [{ index: 0, kind: "image" }, { index: 1, kind: "video" }];
  it("drops unknown templates, fixes asset indexes and normalises hashtags", () => {
    const g = validateGenerated({
      pillar: "experience", caption: "x", hashtags: ["polar", "#polar", "cold plunge"],
      frames: [
        { template: "story_photo_title", assetIndex: 7, fields: { title: "A" } },
        { template: "post_quote", assetIndex: 0, fields: { quote: "q" } },
        { template: "story_offer", assetIndex: 1, fields: { big: "1", title: "t" } },
      ],
    }, "story", assets);
    expect(g.frames.map((f) => f.template)).toEqual(["story_photo_title", "story_offer"]);
    expect(g.frames[0].assetIndex).toBe(0);       // required photo → first image
    expect(g.frames[1].assetIndex).toBeNull();    // video can't be a story photo
    expect(g.hashtags).toEqual(["#polar", "#coldplunge"]);
  });
  it("throws when nothing is renderable", () => {
    expect(() => validateGenerated({ pillar: "offer", caption: "", hashtags: [], frames: [{ template: "nope", fields: {} }] }, "post", [])).toThrow();
  });
});

describe("integrations mapping", () => {
  it("counts leads without double counting duplicate action types", () => {
    expect(countActions([{ action_type: "lead", value: "3" }, { action_type: "onsite_conversion.lead_grouped", value: "3" }], ["lead", "onsite_conversion.lead_grouped"])).toBe(3);
    expect(countActions(undefined, ["lead"])).toBe(0);
  });
  it("maps Altegio attendance", () => {
    expect(mapAttendance({ id: 1, datetime: "", attendance: 1 })).toBe("attended");
    expect(mapAttendance({ id: 1, datetime: "", attendance: -1 })).toBe("no_show");
    expect(mapAttendance({ id: 1, datetime: "", deleted: true })).toBe("cancelled");
  });
  it("round-trips encrypted tokens", () => {
    const e = encrypt("IGQVJ-secret");
    expect(e).not.toContain("secret");
    expect(decrypt(e)).toBe("IGQVJ-secret");
  });
});

describe("validateGenerated: a Reels with no video", () => {
  it("keeps the texts (no render error), the post then says «нет видео»", async () => {
    const { validateGenerated } = await import("@/lib/ai/legacy");
    const g = { frames: [{ template: "reel_cover", assetIndex: null, fields: { title: "x" } }], caption: "Teksts", hashtags: ["a"], pillar: "experience", coverTitle: "x" } as never;
    expect(() => validateGenerated(g, "reel", [])).not.toThrow();
  });
});
