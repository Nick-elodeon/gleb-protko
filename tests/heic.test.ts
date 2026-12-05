/**
 * 13 P1-9: an iPhone HEIC (HEVC) is converted with a system decoder before sharp (the prebuilt sharp cannot decode HEVC); without a decoder
 * the refusal is explicit, with a hint — never silent. Fixture: tests/fixtures/heic/iphone.heic (HEVC, EXIF DateTimeOriginal 2026-11-12 09:41:07 +02:00;
 * made by gen.py next to it). A real iPhone photo is the owner's acceptance (DEFERRED M1P-D4).
 */
import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import sharp from "sharp";
import { useTestEnv } from "./setup-db";

useTestEnv();
const FIX = readFileSync("tests/fixtures/heic/iphone.heic");
const hasDecoder = spawnSync("heif-convert", ["--help"]).error === undefined;

let H: typeof import("@/lib/pool/heic");
let N: typeof import("@/lib/pool/normalize");
let decoder: string | null;

beforeAll(async () => {
  H = await import("@/lib/pool/heic");
  N = await import("@/lib/pool/normalize");
  decoder = await H.heicConverterAvailable();
});

describe("HEIC detection", () => {
  it("recognises the fixture by brand, mime and name; a JPEG is not HEIC", async () => {
    expect(H.isoBrand(FIX)).toMatch(/^(heic|heix|mif1)$/);
    expect(H.looksLikeHeif(FIX)).toBe(true);
    expect(H.looksLikeHeif(Buffer.from("not a heic file at all"), "image/heic")).toBe(true);
    expect(H.looksLikeHeif(Buffer.from("x"), "", "IMG_0001.HEIC")).toBe(true);
    const jpg = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#fff" } }).jpeg().toBuffer();
    expect(H.looksLikeHeif(jpg, "image/jpeg", "a.jpg")).toBe(false);
  });
});

describe("conversion", () => {
  it("the prebuilt sharp really cannot read this HEVC file (why the converter exists)", async () => {
    await expect(sharp(FIX).jpeg().toBuffer()).rejects.toThrow();
  });

  it.skipIf(!hasDecoder)(
    "with libheif-examples: JPEG out, size kept, EXIF shooting date read", async () => {
      const n = await N.normalizeImage(FIX, { mime: "image/heic", name: "IMG_0001.HEIC" });
      expect(n.heic).toBe(true);
      expect(n.width).toBe(640);
      expect(n.height).toBe(480);
      expect(n.orientation).toBe("landscape");
      expect((await sharp(n.buf).metadata()).format).toBe("jpeg");
      expect(n.thumb).not.toBeNull();
      expect(n.capturedAt?.toISOString()).toBe("2026-11-12T07:41:07.000Z");
    });

  it("a converter that writes the picture but exits with an error (auxiliary image of an iPhone file) still gives the JPEG", async () => {
    H.setHeicConverters([{ id: "half", bin: "sh", args: (i, o) => ["-c", `heif-convert -q 90 '${i}' '${o}' >/dev/null 2>&1 || true; exit 1`] }]);
    try {
      const n = await N.normalizeImage(FIX, { mime: "image/heic", name: "IMG.HEIC" });
      expect((await sharp(n.buf).metadata()).format).toBe("jpeg");
    } finally { H.setHeicConverters(undefined); }
  });

  it("no system decoder at all: the WebAssembly libheif decodes it", async () => {
    H.setHeicConverters([]);
    try {
      const n = await N.normalizeImage(FIX, { mime: "image/heic", name: "IMG.HEIC" });
      expect(n.heic).toBe(true);
      expect(n.width).toBe(640);
      expect((await sharp(n.buf).metadata()).format).toBe("jpeg");
    } finally { H.setHeicConverters(undefined); }
  });

  it("without any decoder: HeicUnsupportedError with the hint (what to do on the iPhone)", async () => {
    H.setHeicConverters([]); H.setHeicWasm(false);
    try {
      await expect(N.normalizeImage(FIX, { mime: "image/heic", name: "IMG.HEIC" })).rejects.toBeInstanceOf(H.HeicUnsupportedError);
      await N.normalizeImage(FIX, { name: "IMG.HEIC" }).catch((e) => {
        expect(e.userMessage).toContain("Наиболее совместимые");
        expect(e.userMessage).toContain("нет декодера");
      });
    } finally { H.setHeicConverters(undefined); H.setHeicWasm(true); }
  });

  it("a decoder that fails is reported, not swallowed", async () => {
    H.setHeicConverters([{ id: "broken", bin: "false" }]); H.setHeicWasm(false);
    try {
      await expect(H.convertHeicToJpeg(FIX)).rejects.toThrow(/не смог открыть/);
    } finally { H.setHeicConverters(undefined); H.setHeicWasm(true); }
  });

  it("an ordinary JPEG passes through untouched by the HEIC path", async () => {
    const jpg = await sharp({ create: { width: 300, height: 600, channels: 3, background: "#123456" } }).jpeg().toBuffer();
    const n = await N.normalizeImage(jpg, { mime: "image/jpeg", name: "a.jpg" });
    expect(n.heic).toBe(false);
    expect(n.orientation).toBe("vertical");
  });
});
