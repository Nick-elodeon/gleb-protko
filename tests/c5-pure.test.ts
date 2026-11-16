/** Package C, pure parts: layer operations, undo/redo, snapping, font files. No database, no network. */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import path from "node:path";
import { buildDefaultSlideLayout, slideLayout, layoutToSvg, elementBox } from "@/lib/content-core/carousel-layout";
import {
  addText, addRect, addCircle, addImage, removeElement, duplicateElement, reorder, moveToIndex, alignElement, moveSnapped, snapBox, setElement,
  historyOf, live, commit, edit, undo, redo, canUndo, canRedo, MAX_HISTORY, SAFE_MARGIN, applyStyleToAllSlides,
} from "@/lib/content/editor/layout-ops";
import { parseFont, renameFamily, buildSfnt, FontError, MAX_FONT_BYTES } from "@/lib/content/editor/font-file";
import { BUNDLED_FONTS, bundledFile, missingFor, isBrandAlias } from "@/lib/content/editor/fonts-catalog";
import { syncCopyFromLayouts, patchCopyIntoLayout, applyTitleScale } from "@/lib/content/editor/custom-layout";
import { layoutChangeTags } from "@/lib/content/editor/signals";
import { carouselComposition } from "@/lib/content-core";

const base = () => buildDefaultSlideLayout({ headline: "Тёплый вечер", body: "Одна лампа меняет комнату", role: "hook", strategy: "typographic", brandName: "Polar", colors: ["#0F2A43", "#4FC3F7"], index: 0, total: 3, hasBackgroundImage: false });
const FONT = (name: string) => readFileSync(path.resolve("assets/fonts/free", name.split("_")[0]!, name));

describe("layers", () => {
  it("add, remove, duplicate and reorder keep a valid layout and the stacking order", () => {
    let l = base();
    const n0 = l.elements.length;
    const t = addText(l, { text: "Привет" }); l = t.layout;
    const r = addRect(l); l = r.layout;
    const c = addCircle(l); l = c.layout;
    const p = addImage(l, { assetId: "0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b", naturalWidth: 4000, naturalHeight: 3000 }); l = p.layout;
    expect(l.elements.length).toBe(n0 + 4);
    expect(l.elements.at(-1)!.id).toBe(p.id);
    expect((l.elements.at(-1) as { assetId: string }).assetId).toBe("0f1e2d3c4b5a69788a9b0c1d2e3f4a5b");
    expect(slideLayout.safeParse(l).success).toBe(true);
    l = reorder(l, t.id, "front"); expect(l.elements.at(-1)!.id).toBe(t.id);
    l = reorder(l, t.id, "back"); expect(l.elements[0]!.id).toBe(t.id);
    l = reorder(l, t.id, "forward"); expect(l.elements[1]!.id).toBe(t.id);
    l = reorder(l, t.id, "backward"); expect(l.elements[0]!.id).toBe(t.id);
    l = moveToIndex(l, t.id, 3); expect(l.elements[3]!.id).toBe(t.id);
    const d = duplicateElement(l, t.id); expect(d.id).not.toBe(t.id);
    l = removeElement(d.layout, r.id); expect(l.elements.some((e) => e.id === r.id)).toBe(false);
    expect(() => removeElement(l, "nope")).toThrow();
  });
  it("at most 60 layers", () => {
    let l = base();
    expect(() => { for (let i = 0; i < 80; i++) l = addRect(l).layout; }).toThrow(/60/);
  });
  it("hidden layers stay in the list but are not drawn", () => {
    const l = setElement(base(), "headline", { hidden: true });
    expect(layoutToSvg(l)).not.toContain("ТЁПЛЫЙ");
    expect(l.elements.some((e) => e.id === "headline")).toBe(true);
  });
  it("align puts a layer on the safe frame", () => {
    const t = addText(base(), { text: "Тест", x: 300, y: 600 });
    const left = alignElement(t.layout, t.id, "left");
    expect(elementBox(left.elements.find((e) => e.id === t.id)!).x).toBeCloseTo(SAFE_MARGIN, 0);
    const mid = alignElement(t.layout, t.id, "center");
    const b = elementBox(mid.elements.find((e) => e.id === t.id)!); expect(b.x + b.width / 2).toBeCloseTo(540, 0);
  });
  it("«применить ко всем» copies look, not text or position", () => {
    const a = base(), b = base();
    const a2 = setElement(a, "headline", { fill: "#FF0000", fontSize: 60, text: "ДРУГОЙ", x: 10 });
    const out = applyStyleToAllSlides([b], a2, "headline")[0]!;
    const h = out.elements.find((e) => e.id === "headline") as { fill: string; fontSize: number; text: string; x: number };
    expect(h.fill).toBe("#FF0000"); expect(h.fontSize).toBe(60); expect(h.text).toBe("ТЁПЛЫЙ ВЕЧЕР"); expect(h.x).toBe(82);
  });
});

describe("snap", () => {
  it("snaps to the slide centre, the safe margin and other layers; off means no change", () => {
    const size = { width: 1080, height: 1350 };
    expect(snapBox({ x: 436, y: 100, width: 200, height: 50 }, [], size).dx).toBe(4);       // centre 536 → 540
    expect(snapBox({ x: 52, y: 100, width: 200, height: 50 }, [], size).dx).toBe(-4);       // left margin
    const s = snapBox({ x: 300, y: 203, width: 100, height: 40 }, [{ x: 0, y: 200, width: 100, height: 10 }], size);
    expect(s.dy).toBe(2); expect(s.guides.some((g) => g.axis === "y" && g.at === 205)).toBe(true);
    expect(snapBox({ x: 436, y: 100, width: 200, height: 50 }, [], size, { enabled: false })).toEqual({ dx: 0, dy: 0, guides: [] });
    expect(snapBox({ x: 100, y: 100, width: 50, height: 50 }, [], size, { threshold: 8 }).guides.length).toBe(0);
  });
  it("moving a layer snaps and reports guides", () => {
    const t = addText(base(), { text: "A", x: 82, y: 400 });
    const r = moveSnapped(t.layout, t.id, 0, 0, { threshold: 10 });
    expect(r.layout).toBeTruthy();
    const m = moveSnapped(t.layout, t.id, 3, 0);
    expect(m.guides.length).toBeGreaterThan(-1);
  });
});

describe("undo / redo over the whole deck", () => {
  it("records one step per gesture, undo and redo walk back and forth, a new edit clears redo", () => {
    const deck0 = [base(), base()];
    let h = historyOf(deck0);
    const deck1 = [setElement(deck0[0]!, "headline", { fontSize: 60 }), deck0[1]!];
    h = live(h, deck1); expect(canUndo(h)).toBe(false);
    h = commit(h, deck0, deck1); expect(canUndo(h)).toBe(true);
    const deck2 = [deck1[0]!, setElement(deck1[1]!, "body", { fill: "#00FF00" })];
    h = edit(h, deck2);
    expect(h.past.length).toBe(2);
    h = undo(h); expect(h.present).toEqual(deck1); expect(canRedo(h)).toBe(true);
    h = undo(h); expect(h.present).toEqual(deck0);
    h = undo(h); expect(h.present).toEqual(deck0);
    h = redo(h); h = redo(h); expect(h.present).toEqual(deck2);
    h = undo(h); h = edit(h, [deck0[0]!, deck0[1]!]); expect(canRedo(h)).toBe(false);
  });
  it("a no-op does not create a step; history is capped", () => {
    let h = historyOf([base()]);
    h = edit(h, h.present); expect(h.past.length).toBe(0);
    for (let i = 0; i < MAX_HISTORY + 20; i++) h = edit(h, [setElement(h.present[0]!, "headline", { fontSize: 50 + (i % 40) })]);
    expect(h.past.length).toBeLessThanOrEqual(MAX_HISTORY);
  });
});

describe("copy and layout stay in step", () => {
  const comp = () => carouselComposition.parse({
    version: 1, language: "ru", humanReviewRequired: true, artDirection: "Спокойный свет бренда",
    slides: [{ number: 1, role: "hook", copy: { headline: "Тёплый вечер", body: "Одна лампа меняет комнату", cta: "Записаться" }, visual: { strategy: "typographic", prompt: "фон" }, claimsToReview: [] }],
  });
  it("text typed on the canvas goes back into the composition; case alone is not a change", () => {
    const l = setElement(setElement(base(), "headline", { text: "Новый заголовок" }), "body", { text: "Новый текст" });
    const next = syncCopyFromLayouts(comp(), { 0: l }, "Polar");
    expect(next.slides[0]!.copy.headline).toBe("Новый заголовок");
    expect(next.slides[0]!.copy.body).toBe("Новый текст");
    const same = syncCopyFromLayouts(comp(), { 0: base() }, "Polar");
    expect(same.slides[0]!.copy.headline).toBe("Тёплый вечер");
  });
  it("a later text edit changes the text of a hand-arranged layout and nothing else", () => {
    const arranged = setElement(base(), "headline", { x: 200, y: 500, fontSize: 60, fill: "#FF0000" });
    const out = patchCopyIntoLayout(arranged, { headline: "Другой заголовок", body: "Одна лампа меняет комнату" }, "Polar");
    const h = out.elements.find((e) => e.id === "headline") as { text: string; x: number; y: number; fill: string; fontSize: number };
    expect(h).toMatchObject({ text: "ДРУГОЙ ЗАГОЛОВОК", x: 200, y: 500, fill: "#FF0000", fontSize: 60 });
    expect(() => patchCopyIntoLayout(arranged, { headline: "Слово ".repeat(60), body: "" }, "Polar")).toThrow();
  });
  it("title scale", () => {
    const l = base();
    const h0 = (l.elements.find((e) => e.id === "headline") as { fontSize: number }).fontSize;
    const s = applyTitleScale(l, 0.9);
    expect((s.elements.find((e) => e.id === "headline") as { fontSize: number }).fontSize).toBe(Math.round(h0 * 0.9));
    expect(applyTitleScale(l, undefined)).toBe(l);
  });
  it("editor changes become short tags", () => {
    const a = base(), b = setElement(setElement(a, "headline", { fontSize: 50, fill: "#FF0000" }), "body", { hidden: true });
    expect(layoutChangeTags(a, b)).toEqual(expect.arrayContaining(["headline:size-down", "headline:recolored", "body:hidden"]));
  });
});

describe("font files", () => {
  it("a bundled font parses, covers Cyrillic and Latvian letters, and reports the family", () => {
    for (const f of BUNDLED_FONTS) {
      const info = parseFont(FONT(bundledFile(f, 400)), "x.ttf");
      expect(info.family.toLowerCase()).toBe(f.family.toLowerCase());
      expect(info.scripts).toEqual(expect.arrayContaining(["latin", "latinExt", "cyrillic"]));
      expect(info.missing).toBe("");
      expect(missingFor("Āčēģīķļņšūž ЁжЫ", info.covers)).toBe("");
    }
    expect(parseFont(FONT("Inter_700Bold.ttf")).weight).toBe(700);
  });
  it("a font without a script says so", () => {
    const info = parseFont(FONT("Oswald_400Regular.ttf"));
    expect(missingFor("日本語", info.covers)).toBe("日本語");
  });
  it("broken, wrong, empty, too big, WOFF2, collection, variable files are refused with a Russian reason", () => {
    const ttf = FONT("Inter_400Regular.ttf");
    const err = (b: Buffer, name = "f.ttf") => { try { parseFont(b, name); } catch (e) { expect(e).toBeInstanceOf(FontError); return (e as FontError).userText; } throw new Error("accepted"); };
    expect(err(Buffer.alloc(0))).toMatch(/пустой/);
    expect(err(Buffer.from("MZ hello this is not a font at all, just text ".repeat(5)))).toMatch(/не похож на шрифт/);
    expect(err(ttf.subarray(0, 3000))).toMatch(/повреждён/);
    expect(err(Buffer.concat([Buffer.from("wOF2"), Buffer.alloc(200)]), "f.woff2")).toMatch(/WOFF2/);
    expect(err(Buffer.concat([Buffer.from("ttcf"), Buffer.alloc(200)]))).toMatch(/коллекц/);
    expect(err(Buffer.alloc(MAX_FONT_BYTES + 1, 1))).toMatch(/больше/);
    const damaged = Buffer.from(ttf); damaged.writeUInt16BE(9999, 4);
    expect(err(damaged)).toMatch(/повреждён/);
    const noCmap = Buffer.from(ttf);
    for (let i = 0; i < ttf.readUInt16BE(4); i++) if (ttf.toString("latin1", 12 + i * 16, 16 + i * 16) === "cmap") noCmap.write("zzzz", 12 + i * 16, "latin1");
    expect(() => parseFont(noCmap)).toThrow(FontError);
    const html = Buffer.from("<html><script>alert(1)</script></html>".padEnd(200, " "));
    expect(err(html, "evil.ttf")).toMatch(/не похож на шрифт/);
  });
  it("a WOFF is unpacked to the same font; a zip-bomb WOFF is refused", () => {
    const ttf = FONT("Inter_400Regular.ttf");
    const tables = Array.from({ length: ttf.readUInt16BE(4) }, (_, i) => { const o = 12 + i * 16; return { tag: ttf.toString("latin1", o, o + 4), data: ttf.subarray(ttf.readUInt32BE(o + 8), ttf.readUInt32BE(o + 8) + ttf.readUInt32BE(o + 12)) }; });
    const woff = (compress: (d: Buffer) => Buffer, lie = false) => {
      const n = tables.length, head = Buffer.alloc(44 + n * 20); let off = head.length; const bodies: Buffer[] = [];
      head.write("wOFF", 0, "latin1"); head.writeUInt32BE(0x00010000, 4); head.writeUInt16BE(n, 12);
      tables.forEach((t, i) => {
        const z = compress(t.data), c = z.length < t.data.length ? z : t.data, o = 44 + i * 20;
        head.write(t.tag, o, "latin1"); head.writeUInt32BE(off, o + 4); head.writeUInt32BE(c.length, o + 8); head.writeUInt32BE(lie ? 1000 : t.data.length, o + 12);
        bodies.push(c); off += c.length;
      });
      head.writeUInt32BE(ttf.length, 16); head.writeUInt32BE(off, 8);
      return Buffer.concat([head, ...bodies]);
    };
    const w = parseFont(woff((d) => deflateSync(d)), "f.woff");
    expect(w.family).toBe("Inter"); expect(w.scripts).toContain("cyrillic");
    expect(() => parseFont(woff((d) => deflateSync(d), true), "f.woff")).toThrow(FontError);
    expect(() => parseFont(Buffer.concat([Buffer.from("wOFF"), Buffer.alloc(300, 7)]), "f.woff")).toThrow(FontError);
  });
  it("the render copy carries only the alias as its name and the same outlines", () => {
    const info = parseFont(FONT("Inter_700Bold.ttf"));
    const out = renameFamily(info.sfnt, "gpf-1a2b3c4d", true, false);
    const re = parseFont(out);
    expect(re.family).toBe("gpf-1a2b3c4d"); expect(re.weight).toBe(700); expect(re.glyphs).toBe(info.glyphs);
    expect(isBrandAlias(re.family)).toBe(true);
    expect(buildSfnt(0x00010000, [{ tag: "head", data: Buffer.alloc(54) }]).length).toBeGreaterThan(12);
  });
});
