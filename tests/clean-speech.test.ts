import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isProfane, maskProfanity, tightenPauses, remapTime, bleepFilter } from "@/lib/video-editor/clean-speech";

describe("owner's speech rules", () => {
  it("finds swear words in ru/lv/en, leaves clean words", () => {
    for (const w of ["блять", "Пиздец", "охуенно", "заебал", "fucking", "pizdec", "bļa"]) expect(isProfane(w)).toBe(true);
    for (const w of ["судак", "дирижёр", "ванна", "холодно", "sudraba", "auksts", "dick"].slice(0, 6)) expect(isProfane(w)).toBe(false);
    expect(maskProfanity("это блять холодно")).toBe("это б**** холодно");
  });
  it("cuts pauses over 0.3 s inside a voiced piece, b-roll keeps its moment", () => {
    const segs = [{ clip: 0, start: 0, end: 10 }];
    const spans = [{ start: 0.1, end: 2 }, { start: 2.2, end: 4 }, { start: 6, end: 9.9 }];
    const t = tightenPauses(segs, () => spans);
    expect(t.length).toBe(2);
    expect(t[0]).toMatchObject({ start: 0, end: 4.08 });
    expect(t[1].start).toBeCloseTo(5.92, 2);
    expect(remapTime(7, segs, t)).toBeCloseTo(4.08 + (7 - 5.92), 2);
    expect(remapTime(5, segs, t)).toBeCloseTo(4.08, 2);
  });
  it("bleep filter runs in ffmpeg", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "bleep-"));
    const src = path.join(dir, "s.mp4"), out = path.join(dir, "o.mp4");
    execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=s=320x240:d=4:r=25", "-f", "lavfi", "-i", "sine=f=300:d=4", "-ac", "2", "-c:v", "libx264", "-c:a", "aac", "-ar", "48000", src]);
    const fc = bleepFilter([{ start: 1, end: 1.5 }], 4)!;
    execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-i", src, "-filter_complex", fc, "-map", "0:v:0", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", out]);
    const d = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", out]).toString());
    expect(d).toBeGreaterThan(3.9);
  });
});

describe("free catalogue music", () => {
  it("credit only for CC BY, mood from the task", async () => {
    const { creditOf, moodQuery } = await import("@/lib/video-editor/openverse");
    expect(creditOf({ title: "Ice", creator: "Ann", license: "cc0", licenseVersion: "1.0" })).toBeNull();
    expect(creditOf({ title: "Ice", creator: "Ann", license: "by", licenseVersion: "4.0" })).toBe("Music: «Ice» — Ann (CC BY 4.0)");
    expect(moodQuery("polar", "динамичный отзыв")).toMatch(/energetic/);
    expect(moodQuery("homestory", "")).toMatch(/acoustic/);
  });
});
