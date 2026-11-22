/**
 * П8, дефект 08-reacceptance §4: на `/content/plan` у владельца была вторая строка вкладок («План/Студия/…») под строкой оболочки
 * («План/Материалы/Опубликовано»). С `ui.owner_v2` экраны раздела показывают одну строку: ту, что рисует оболочка.
 */
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

let pathname = "/content/plan";
vi.mock("next/navigation", () => ({ usePathname: () => pathname }));

describe("вкладки «Контент»: одна строка у владельца", async () => {
  const { ContentTabs } = await import("@/components/content/tabs");
  const { sectionForV2, SECTIONS_V2 } = await import("@/components/nav-config");
  const FLAGS = { "content.plan": true, "marketing.pool": true, "content.library": true, "content.video": true };
  const html = (path: string, v2: boolean) => { pathname = path; return renderToStaticMarkup(<ContentTabs features={FLAGS} v2={v2} />); };

  it("одна полная строка раздела на всех экранах: Студия (карусели), Видео и остальное не прячутся", () => {
    expect(SECTIONS_V2.find((s) => s.id === "content")).toBeUndefined();
    for (const p of ["/content/plan", "/content/pool", "/content/library", "/content/video"]) {
      expect(sectionForV2(p)).toBeNull();
      const out = html(p, true);
      expect((out.match(/<nav/g) ?? []).length).toBe(1);
      for (const l of ["План", "Студия", "Материалы", "Опубликовано", "Видео"]) expect(out).toContain(l);
    }
  });

  it("на «Студии», «Видео» и других экранах оболочка вкладок не рисует: остаётся одна строка раздела", () => {
    const out = html("/content/studio", true);
    expect(out).toContain("Студия");
    expect((out.match(/<nav/g) ?? []).length).toBe(1);
  });

  it("без ui.owner_v2 поведение прежнее: вкладки раздела на месте", () => {
    const out = html("/content/plan", false);
    expect(out).toContain("Студия");
    expect(out).toContain('aria-current="page"');
  });
});
