/** Выбор шрифта (из Social Assist, под встроенные шрифты приложения): закрытое состояние и данные для списка. */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { FontPicker } from "@/components/ui/font-picker";
import { FONT_GROUPS, plaqueFontOptions } from "@/lib/video-editor/plaques";
import { BUNDLED_FONTS, bundledFont } from "@/lib/content/editor/fonts-catalog";
import { bundledFaceData, fontFileUrl, isBundledFamily } from "@/lib/video-editor/client/fonts";

const html = (value: string, extra: object = {}) => renderToStaticMarkup(
  <FontPicker label="Шрифт плашки" value={value} options={plaqueFontOptions()} groups={FONT_GROUPS} testId="anim-font" defaultOption={{ label: "Как в монтаже" }} onChange={() => undefined} {...extra} />);

describe("FontPicker", () => {
  it("кнопка показывает выбранный шрифт его же начертанием и подписана полем", () => {
    const h = html("Montserrat");
    expect(h).toContain('role="combobox"');
    expect(h).toContain('aria-haspopup="listbox"');
    expect(h).toContain('aria-expanded="false"');
    expect(h).toContain('data-testid="anim-font"');
    expect(h).toContain("font-family:&quot;Montserrat&quot;, sans-serif");
    expect(h).toContain(">Montserrat<");
    expect(h).toContain("Шрифт плашки");
  });
  it("пустое значение — «как в монтаже», без своего начертания", () => {
    const h = html("");
    expect(h).toContain(">Как в монтаже<");
    expect(h).not.toContain("font-family");
  });
  it("список закрыт, пока его не открыли", () => { expect(html("Inter")).not.toContain('role="listbox"'); });
  it("недоступный шрифт блокирует кнопку", () => { expect(html("Inter", { disabled: true })).toContain("disabled"); });
});

describe("встроенные шрифты для выбора", () => {
  it("каждый вариант — встроенный шрифт со своей группой", () => {
    const groups = new Set(FONT_GROUPS.map((g) => g.id));
    for (const o of plaqueFontOptions()) { expect(bundledFont(o.family)).toBeDefined(); expect(groups.has(o.group as never)).toBe(true); }
    expect(plaqueFontOptions()).toHaveLength(BUNDLED_FONTS.length);
  });
  it("в песочницу уходят только встроенные шрифты", async () => {
    expect(isBundledFamily("Inter")).toBe(true);
    expect(isBundledFamily("Comic Sans MS")).toBe(false);
    expect(await bundledFaceData("Comic Sans MS")).toEqual([]);
    expect(fontFileUrl(BUNDLED_FONTS.find((f) => f.family === "PT Sans")!, 700)).toBe("/api/content/editor/fonts/file?dir=PTSans&w=700");
  });
});
