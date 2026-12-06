import { describe, it, expect } from "vitest";
import sharp from "sharp";
import { writeFile } from "node:fs/promises";
import { pickLocal } from "@/lib/content/reel-covers";
import { renderFrame } from "@/lib/render";

describe("reel cover variants", () => {
  it("local pick: the crispest frames, spread over the video", () => {
    const c = Array.from({ length: 16 }, (_, i) => ({ t: i, sharp: i === 3 || i === 4 ? 50 : i === 12 ? 40 : 5 }));
    const r = pickLocal(c);
    expect(r.length).toBe(3);
    expect(r[0].idx).toBe(3);
    expect(r.map((x) => x.idx)).not.toContain(4);
    expect(r.map((x) => x.idx)).toContain(12);
  });
  it("cover title goes on top or bottom", async () => {
    const photo = await sharp({ create: { width: 1080, height: 1920, channels: 3, background: "#7a9" } }).jpeg().toBuffer();
    const brand = { colors: { bg: "#0b1d2a", fg: "#fff", accent: "#3cf", muted: "#999" }, name: "Polar", handle: "@polar", address: "Piņķi" } as never;
    for (const layout of ["top", "bottom", "middle"] as const) {
      const r = await renderFrame({ templateId: "reel_cover", fields: { title: "Aukstā vanna: ko jūt klients" }, photo, brand, layout });
      expect(r.jpeg.length).toBeGreaterThan(1000);
      if (process.env.COVER_OUT) await writeFile(`${process.env.COVER_OUT}/${layout}.jpg`, r.jpeg);
    }
  });
});
