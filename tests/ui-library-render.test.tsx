/** WP8 «Библиотека»: что рисуют карточка, панель выбора и строка фильтров (SSR; поведение кликов — в живом прогоне). */
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createRef } from "react";

vi.mock("next/navigation", () => ({ usePathname: () => "/content/library", useRouter: () => ({ push: () => {}, refresh: () => {} }), useSearchParams: () => new URLSearchParams() }));

const item = (o: Partial<import("@/app/(app)/content/library/library-types").Item> = {}) => ({
  id: "11111111-1111-4111-8111-111111111111", business: "polar" as const, format: "carousel" as const, status: "approved", shown: "approved", brief: "Летняя акция на купели для всей семьи, скидка 10%", caption: "Лето в Polar", language: "lv", preset: "sale",
  hasOutput: true, deletable: false, progress: null, at: "2026-12-01T10:00:00Z", updatedAt: "2026-12-01T10:00:00Z", tagIds: [], favorite: false, thumb: null, assetCount: 5, ideaTitle: null, insights: null, ...o,
});
const base = { layout: "grid" as const, selecting: false, picked: false, canWrite: true, busy: false, returnTo: "/content/library?status=approved", tagNames: [], percent: null, onPick: () => {}, onFavorite: () => {}, onDelete: () => {}, onAnother: () => {} };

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
    expect(html).toContain("Удалить");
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
