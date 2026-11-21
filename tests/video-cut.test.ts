/** Серверный рендер по плану монтажа: `cut.segments` вместо поиска пауз, кадр 9:16, горизонтальный и вертикальный исходник. */
import { describe, it, expect, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { clampSegments, processReel } from "@/lib/video";

const dir = mkdtempSync(path.join(tmpdir(), "gp-cut-"));
const clip = (name: string, size: string) => {
  const f = path.join(dir, name);
  const r = spawnSync("ffmpeg", ["-y", "-f", "lavfi", "-i", `testsrc=size=${size}:rate=25:duration=6`, "-f", "lavfi", "-i", "sine=frequency=440:duration=6", "-shortest", "-pix_fmt", "yuv420p", f], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return readFileSync(f);
};

describe("video cut", () => {
  it("clampSegments: порядок, границы, пустое отбрасывается", () => {
    expect(clampSegments([{ start: 4, end: 9 }, { start: -1, end: 2 }, { start: 3, end: 3 }], 6)).toEqual([{ start: 0, end: 2 }, { start: 4, end: 6 }]);
  });
  for (const [name, size] of [["горизонтальный", "640x360"], ["вертикальный", "360x640"]] as const) {
    it(`${name} исходник: два куска по плану, выход 1080×1920 длиной ≈ сумма кусков`, async () => {
      const r = await processReel(clip(`${name}.mp4`, size), { removeSilence: false, maxDurationSec: 90, endCardJpeg: null, cut: { segments: [{ start: 0, end: 2 }, { start: 4, end: 6 }], focusX: 0.3, fit: "cover" } });
      expect(r.duration).toBeGreaterThan(3.6);
      expect(r.duration).toBeLessThan(4.5);
      const f = path.join(dir, `out-${name}.mp4`);
      writeFileSync(f, r.mp4);
      const p = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", f], { encoding: "utf8" });
      expect(p.stdout.trim()).toBe("1080,1920");
    }, 60_000);
  }
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
});
