/** WP8 «Библиотека»: что рисуют карточка, панель выбора и строка фильтров (SSR; поведение кликов — в живом прогоне). */
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createRef } from "react";

vi.mock("next/navigation", () => ({ usePathname: () => "/content/library", useRouter: () => ({ push: () => {}, refresh: () => {} }), useSearchParams: () => new URLSearchParams() }));

const item = (o: Partial<import("@/app/(app)/content/library/library-types").Item> = {}) => ({
  id: "11111111-1111-4111-8111-111111111111", business: "polar" as const, format: "carousel" as const, status: "approved", shown: "approved", brief: "Летняя акция на купели для всей семьи, скидка 10%", caption: "Лето в Polar", language: "lv", preset: "sale",
  hasOutput: true, deletable: false, progress: null, at: "2026-12-01T10:00:00Z", updatedAt: "2026-12-01T10:00:00Z", tagIds: [], favorite: false, thumb: null, assetCount: 5, ideaTitle: null, insights: null, archived: false, video: null, ...o,
});
const base = { layout: "grid" as const, selecting: false, picked: false, canWrite: true, busy: false, returnTo: "/content/library?status=approved", tagNames: [], percent: null, onPick: () => {}, onFavorite: () => {}, onDelete: () => {}, onAnother: () => {}, onArchive: () => {} };

describe("карточка библиотеки", async () => {
  const { LibraryCard } = await import("@/app/(app)/content/library/library-card");
  it("ведёт в пост со ссылкой возврата на те же фильтры; показывает запрос и «Сделать ещё одну такую»", () => {
    const html = renderToStaticMarkup(<LibraryCard {...base} item={item()} />);
    expect(html).toContain("/content/posts/11111111-1111-4111-8111-111111111111?returnTo=%2Fcontent%2Flibrary%3Fstatus%3Dapproved");
    expect(html).toContain("Сделать ещё одну такую");
    expect(html).toContain("Согласован");
    expect(html).toContain("Летняя акция");
    expect(html).not.toContain('type="checkbox"');
    expect(html).toContain('data-view="grid"');
  });
  it("статус по доставке: «Опубликован не везде», «Не подтверждён», «Не создался»", () => {
    expect(renderToStaticMarkup(<LibraryCard {...base} item={item({ shown: "published_partial" })} />)).toContain("Опубликован не везде");
    expect(renderToStaticMarkup(<LibraryCard {...base} item={item({ shown: "uncertain" })} />)).toContain("Не подтверждён");
    const failed = renderToStaticMarkup(<LibraryCard {...base} item={item({ shown: "creation_failed", status: "failed", hasOutput: false })} />);
    expect(failed).toContain("Не создался"); expect(failed).toContain("Повторить запрос"); expect(failed).not.toContain("Сделать ещё одну такую");
  });
  it("«создаётся N%»: без слайдов — полоса хода работы и «Смотреть ход создания», без «ещё одну такую»", () => {
    const html = renderToStaticMarkup(<LibraryCard {...base} item={item({ shown: "generating", status: "generating", hasOutput: false, progress: 40, assetCount: 0 })} percent={60} />);
    expect(html).toContain("Создаётся 60%"); expect(html).toContain('role="progressbar"'); expect(html).toContain('aria-valuenow="60"');
    expect(html).toContain("Смотреть ход создания"); expect(html).not.toContain("Сделать ещё одну такую");
  });
  it("режим «Выбрать»: чекбокс на карточке, ссылка не ведёт в пост; вид «Список»", () => {
    const html = renderToStaticMarkup(<LibraryCard {...base} item={item({ deletable: true })} selecting picked layout="list" />);
    expect(html).toContain('type="checkbox"'); expect(html).toContain('data-selected="true"'); expect(html).toContain('data-view="list"'); expect(html).toContain('tabindex="-1"');
    // owner 13.12: «Удалить» lives in the card's «⋯» menu; while picking cards a tap selects, so the menu steps aside
    expect(html).not.toContain('aria-haspopup="menu"');
    expect(renderToStaticMarkup(<LibraryCard {...base} item={item({ deletable: true })} />)).toContain("Действия: ");
  });
  it("owner 13.12: «⋯» items — draft: open, editor, ZIP, archive, delete; published: archive only, no delete; reel: poster + duration + montage + MP4", async () => {
    const { postMenu } = await import("@/app/(app)/content/library/library-card");
    const o = { canWrite: true, href: "/p", another: false, returnTo: "/content/library", onAnother: () => {}, onArchive: () => {}, onDelete: () => {} };
    expect(postMenu(item({ deletable: true, status: "draft", shown: "draft" }), o).map((m) => m.key)).toEqual(["open", "edit", "download", "archive", "delete"]);
    const pub = postMenu(item({ status: "published", shown: "published" }), { ...o, another: true });
    expect(pub.map((m) => m.key)).toEqual(["open", "edit", "duplicate", "download", "archive"]);
    expect(pub.find((m) => m.key === "download")).toMatchObject({ href: "/api/content/carousel/11111111-1111-4111-8111-111111111111/export?kind=zip" });
    const reel = item({ format: "reel", hasOutput: true, video: { poster: "/api/content/library/poster?post=11111111-1111-4111-8111-111111111111&v=1", durationSec: 42, projectId: "22222222-2222-4222-8222-222222222222", download: "/api/files/vid/2026/12/x.mp4" } });
    expect(postMenu(reel, o).find((m) => m.key === "edit")).toMatchObject({ label: "Открыть в монтаже" });
    expect(postMenu(reel, o).find((m) => m.key === "download")).toMatchObject({ href: "/api/files/vid/2026/12/x.mp4" });
    const html = renderToStaticMarkup(<LibraryCard {...base} item={reel} />);
    expect(html).toContain("/api/content/library/poster?post=11111111-1111-4111-8111-111111111111"); expect(html).toContain("0:42");
    expect(postMenu(item({ deletable: true }), { ...o, canWrite: false }).map((m) => m.key)).toEqual(["open"]);
  });
  it("чужой доступ на чтение: ни «ещё одну такую», ни удаления, ни выбора", () => {
    const html = renderToStaticMarkup(<LibraryCard {...base} canWrite={false} selecting item={item({ deletable: true })} />);
    expect(html).not.toContain("Сделать ещё одну такую"); expect(html).not.toContain('type="checkbox"'); expect(html).not.toContain("Удалить:");
  });
});

describe("строка фильтров и панель выбора", async () => {
  const { LibraryToolbar } = await import("@/app/(app)/content/library/library-toolbar");
  const { LibraryBulkBar } = await import("@/app/(app)/content/library/library-bulk");
  it("поиск, сортировка (4 порядка), вид «Плитки/Список», «Выбрать»; подсказка про /", () => {
    const html = renderToStaticMarkup(<LibraryToolbar query="" onQuery={() => {}} sort="attention" onSort={() => {}} layout="list" onLayout={() => {}} canSelect selecting={false} onToggleSelect={() => {}} searchRef={createRef()}
      status={<i />} />);
    for (const s of ["Сначала новые", "Сначала старые", "Сначала требующие внимания", "По дате публикации", "Плитки", "Список", "Выбрать", "Нажмите / для поиска"]) expect(html).toContain(s);
    expect(html).toMatch(/<option value="attention" selected/);
    expect(html).toMatch(/aria-label="Список"[^>]*aria-pressed="true"|aria-pressed="true"[^>]*aria-label="Список"/);
    // P2-8: one place to choose the format (the chips above), no second «Любой формат» list
    expect(html).not.toContain("Любой формат");
  });
  it("в режиме выбора кнопка называется «Закончить выбор»; без права записи кнопки нет", () => {
    const mk = (canSelect: boolean, selecting: boolean) => renderToStaticMarkup(<LibraryToolbar query="" onQuery={() => {}} sort="new" onSort={() => {}} layout="grid" onLayout={() => {}} canSelect={canSelect} selecting={selecting} onToggleSelect={() => {}} searchRef={createRef()} status={null} />);
    expect(mk(true, true)).toContain("Закончить выбор"); expect(mk(false, false)).not.toContain("Выбрать");
  });
  it("липкая панель: «Выбрано: N», все действия SA и теги; закреплена внизу (fixed)", () => {
    const html = renderToStaticMarkup(<LibraryBulkBar count={3} visibleCount={10} deletableCount={2} busy={false} result="Теги обновлены: 3." showBusiness={false} tags={[{ id: "t1", business: "polar", name: "акция", color: null, n: 2 }]}
      onSelectAll={() => {}} onClear={() => {}} onCopy={() => {}} onDelete={() => {}} onFavorite={() => {}} onTag={() => {}} onCreateTag={() => {}} />);
    for (const s of ["Выбрано: 3", "Выбрать все видимые", "Скопировать запросы", "Удалить выбранные", "Снять выбор", "Добавить тег", "Снять тег", "Создать и добавить", "Теги обновлены: 3.", "акция"]) expect(html).toContain(s);
    expect(html).toContain("fixed"); expect(html).toContain('role="toolbar"');
  });
  it("«Удалить выбранные» заблокировано, пока среди выбранных нет удаляемых", () => {
    const html = renderToStaticMarkup(<LibraryBulkBar count={1} visibleCount={1} deletableCount={0} busy={false} result="" showBusiness={false} tags={[]} onSelectAll={() => {}} onClear={() => {}} onCopy={() => {}} onDelete={() => {}} onFavorite={() => {}} onTag={() => {}} onCreateTag={() => {}} />);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>(<svg.*?<\/svg>)?Удалить выбранные/);
  });
});

describe("owner 13.12: «Видео в работе (без поста)» — cards with a poster, duration and «⋯»", async () => {
  const { VideoDrafts } = await import("@/app/(app)/content/library/video-drafts");
  it("a montage draft shows its poster frame (9:16 frame cropped into the card), «▶ 0:42» and the menu; no write → still a menu with «Открыть»", () => {
    const p = { id: "33333333-3333-4333-8333-333333333333", business: "polar", title: "Сауна зимой", postId: null, durationSec: 42, exportedAt: "2026-12-12T10:00:00Z", updatedAt: "2026-12-12T10:00:00Z", exportUrl: "/api/files/vid/2026/12/a.mp4" };
    const html = renderToStaticMarkup(<VideoDrafts biz="" projects={[p]} writable={["polar"]} />);
    expect(html).toContain("/api/content/library/poster?project=33333333-3333-4333-8333-333333333333");
    expect(html).toContain("0:42"); expect(html).toContain('aria-haspopup="menu"'); expect(html).toContain('data-testid="library-video-card"');
  });
});
