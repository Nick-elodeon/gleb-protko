import { describe, it, expect } from "vitest";
import { captionFor } from "@/lib/content/publish/limits";
import { mixAudio, voiceSpans } from "@/lib/video-editor/audio";

describe("audit 30.11", () => {
  it("Instagram caption keeps whole hashtags only and stays under 2200", () => {
    const caption = "a".repeat(2150);
    const tags = Array.from({ length: 15 }, (_, i) => `tag${i}word`);
    const text = captionFor("instagram", caption, tags);
    expect(text.length).toBeLessThanOrEqual(2200);
    const tail = text.slice(caption.length).trim().split(" ").filter(Boolean);
    for (const t of tail) expect(t).toMatch(/^#tag\d+word$/);
  });
  it("loud voice plus music is normalised, not clipped", () => {
    const rate = 8000, n = rate * 2;
    const voice = [Float32Array.from({ length: n }, (_, i) => 0.95 * Math.sin(i / 3))];
    const music = [Float32Array.from({ length: n }, (_, i) => 0.95 * Math.sin(i / 5))];
    const out = mixAudio({ voice, rate, kept: [{ sourceStart: 0, sourceEnd: 2, outputStart: 0, outputEnd: 2 }], outputDuration: 2, music, settings: { volume: 1, fadeIn: 0, fadeOut: 0, duck: false, duckLevel: 0.2 } })[0];
    const peak = out.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
    expect(peak).toBeLessThanOrEqual(0.9);
    expect(out.filter((x) => Math.abs(x) >= 0.999).length).toBe(0);
  });
  it("speech is found in the voice when no spans were given", () => {
    const rate = 8000, v = new Float32Array(rate * 4);
    for (let i = rate; i < rate * 2; i++) v[i] = 0.5 * Math.sin(i / 4);
    const s = voiceSpans(v, rate);
    expect(s.length).toBe(1);
    expect(s[0].start).toBeCloseTo(1, 1);
    expect(s[0].end).toBeCloseTo(2, 1);
  });
});

import { Masker, publicValuesIn } from "@/lib/ai/mask";
describe("brand public contacts are not masked", () => {
  it("keeps the brand phone and address, masks a client's phone", () => {
    const keep = publicValuesIn("Salons: Brīvības iela 148A-2, Rīga, +371 22 523 399");
    const m = new Masker([], keep);
    const out = m.text("Zvaniet +371 22523399, Brīvības iela 148a. Klients: +371 29 111 222");
    expect(out).toContain("+371 22523399");
    expect(out).toContain("Brīvības iela 148a");
    expect(out).toContain("[PHONE_1]");
    expect(out).not.toContain("29 111 222");
  });
});
