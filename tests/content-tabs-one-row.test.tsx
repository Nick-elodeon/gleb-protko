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
      for (const l of ["План", "Новый пост (все форматы)", "Фото и видео", "Посты", "Монтаж"]) expect(out).toContain(l);
    }
  });

  it("на «Студии», «Видео» и других экранах оболочка вкладок не рисует: остаётся одна строка раздела", () => {
    const out = html("/content/studio", true);
    expect(out).toContain("Новый пост (все форматы)");
    // redesign 13.12: «Студия» lives under «Ещё ▾», but the page opened from there shows its tab in the row as the current one
    expect(out).toMatch(/aria-current="page"[^>]*>Новый пост \(все форматы\)</);
    expect((out.match(/<nav/g) ?? []).length).toBe(1);
  });

  it("без ui.owner_v2 поведение прежнее: вкладки раздела на месте", () => {
    const out = html("/content/plan", false);
    expect(out).toContain("Новый пост (все форматы)");
    expect(out).toContain('aria-current="page"');
  });

  it("redesign 13.12: the row is План · Посты · Фото и видео · Монтаж; Знания, Тренды, Threads, SEO are under «Ещё ▾»", async () => {
    const all = { ...FLAGS, "content.knowledge": true, "content.trends": true, "content.seo": true, "content.queue": true };
    pathname = "/content/plan";
    const out = renderToStaticMarkup(<ContentTabs features={all} v2 />);
    const [row, more] = out.split('data-testid="content-tabs-more"');
    for (const l of ["План", "Посты", "Фото и видео", "Монтаж"]) expect(row).toContain(`>${l}<`);
    for (const l of ["Знания", "Тренды", "Лента Threads", "SEO", "Новый пост (все форматы)", "Очередь"]) { expect(row).not.toContain(`>${l}<`); expect(more).toContain(`>${l}<`); }
  });
});
