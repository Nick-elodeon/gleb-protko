import { describe, it, expect } from "vitest";
import sharp from "sharp";
import { renderFrame } from "@/lib/render";
import { templates, clip, sanitizeFields, templateById, cleanGlyphs } from "@/templates";
import { DEFAULT_BRAND } from "@/lib/brand-defaults";

const photo = () => sharp({ create: { width: 1200, height: 1600, channels: 3, background: "#3a7ca5" } }).jpeg().toBuffer();

describe("templates", () => {
  it("clips long text on a word boundary with ellipsis", () => {
    expect(clip("Ļoti garš teksts par ledus vannām un elpošanu", 20)).toMatch(/…$/);
    expect(clip("Ļoti garš teksts par ledus vannām un elpošanu", 20).length).toBeLessThanOrEqual(20);
  });
  it("strips emoji and arrows the fonts cannot draw", () => {
    expect(cleanGlyphs("Пятница ❄️ 7:00 →")).toBe("Пятница 7:00 —");
  });
  it("sanitizes fields to template limits", () => {
    const f = sanitizeFields(templateById.story_photo_title, { title: "x".repeat(200), extra: "drop me" });
    expect(f.title.length).toBeLessThanOrEqual(48);
    expect(f).not.toHaveProperty("extra");
  });
  it.each(templates.map((t) => t.id))("renders %s to a JPEG of the right size", async (id) => {
    const t = templateById[id];
    const { jpeg, width, height } = await renderFrame({
      templateId: id, brand: DEFAULT_BRAND, photo: t.photo === "none" ? null : await photo(), index: 2, total: 5, lang: "lv",
      fields: Object.fromEntries(t.fields.map((f) => [f.key, f.key === "bullets" ? "Āčē ģīķ\nļņš ūž\nЁЙЩ" : "Ledus rituāls Āčēģīķļņšūž"])),
    });
    const meta = await sharp(jpeg).metadata();
    expect(meta.format).toBe("jpeg");
    expect([meta.width, meta.height]).toEqual([width, height]);
  });
  it("refuses to render a photo template without a photo", async () => {
    await expect(renderFrame({ templateId: "post_photo_title", fields: { title: "x" }, brand: DEFAULT_BRAND })).rejects.toThrow(/требует фото/);
  });
});
