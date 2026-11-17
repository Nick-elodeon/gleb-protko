import { describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { createInline } from "@/components/ui/inline-edit-core";
import { sheetKeyAction } from "@/components/ui/sheet";
import { StatusPill, STATUS_TONES, STATUS_TONE_CLASS } from "@/components/ui/status-pill";
import { EmptyState } from "@/components/ui/empty-state";
import { SectionTabs, activeTab } from "@/components/ui/section-tabs";
import { BOTTOM_BAR, isCardPath, sectionFor, countFor, NAV_GROUPS } from "@/components/nav-config";

describe("InlineEdit (логика)", () => {
  it("Enter сохраняет, значение не изменилось — вызова нет", async () => {
    const onSave = vi.fn(async () => {});
    const c = createInline({ value: "а", onSave });
    c.start(); c.change("б"); expect(await c.commit()).toBe(true);
    expect(onSave).toHaveBeenCalledWith("б"); expect(c.state.phase).toBe("idle"); expect(c.state.savedAt).not.toBeNull();
    c.start(); expect(await c.commit()).toBe(true); expect(onSave).toHaveBeenCalledTimes(1);
  });
  it("Esc отменяет и возвращает старое", () => {
    const c = createInline({ value: "а", onSave: vi.fn() });
    c.start(); c.change("zzz"); c.cancel();
    expect(c.state).toMatchObject({ phase: "idle", draft: "а", error: null });
  });
  it("ошибка сервера: поле остаётся открытым, текст не теряется", async () => {
    const c = createInline({ value: "а", onSave: async () => { throw new Error("Сервер не принял"); } });
    c.start(); c.change("б");
    expect(await c.commit()).toBe(false);
    expect(c.state).toMatchObject({ phase: "editing", draft: "б", error: "Сервер не принял" });
  });
  it("валидация и обязательность не доходят до сервера", async () => {
    const onSave = vi.fn();
    const c = createInline({ value: "а", onSave, required: true });
    c.start(); c.change("  "); expect(await c.commit()).toBe(false); expect(c.state.error).toMatch(/пустым/);
    c.change("x"); const v = createInline({ value: "а", onSave, validate: (s) => (s === "x" ? "нельзя" : null) });
    v.start(); v.change("x"); await v.commit(); expect(v.state.error).toBe("нельзя"); expect(onSave).not.toHaveBeenCalled();
  });
  it("двойной commit при сохранении не шлёт второй запрос", async () => {
    const onSave = vi.fn(() => new Promise<void>((r) => setTimeout(r, 20)));
    const c = createInline({ value: "а", onSave });
    c.start(); c.change("б"); await Promise.all([c.commit(), c.commit()]);
    expect(onSave).toHaveBeenCalledTimes(1);
  });
});

describe("Sheet: клавиши", () => {
  it("Esc закрывает, J/K листают, из поля — нет, при диалоге — нет", () => {
    expect(sheetKeyAction({ key: "Escape" }, false, false)).toBe("close");
    expect(sheetKeyAction({ key: "j" }, false, false)).toBe("next");
    expect(sheetKeyAction({ key: "K" }, false, false)).toBe("prev");
    expect(sheetKeyAction({ key: "Escape" }, true, false)).toBeNull();
    expect(sheetKeyAction({ key: "j" }, true, false)).toBeNull();
    expect(sheetKeyAction({ key: "Escape" }, false, true)).toBeNull();
    expect(sheetKeyAction({ key: "j", metaKey: true }, false, false)).toBeNull();
  });
});

describe("StatusPill, EmptyState, SectionTabs (классы)", () => {
  it("6 тонов, у каждого свои классы, без сырых цветов", () => {
    expect(STATUS_TONES).toHaveLength(6);
    expect(new Set(STATUS_TONES.map((t) => STATUS_TONE_CLASS[t])).size).toBe(6);
    for (const t of STATUS_TONES) expect(STATUS_TONE_CLASS[t]).not.toMatch(/slate|sky|indigo|emerald|amber|red-/);
    expect(renderToStaticMarkup(StatusPill({ tone: "done", children: "Готово" }))).toContain("bg-ok/10 text-ok");
  });
  it("EmptyState: 5 типов", () => {
    for (const type of ["first", "filtered", "done", "error", "loading"] as const) expect(renderToStaticMarkup(EmptyState({ type }))).toBeTruthy();
    expect(renderToStaticMarkup(EmptyState({ type: "error" }))).toContain('role="alert"');
    expect(renderToStaticMarkup(EmptyState({ type: "loading" }))).toContain('aria-busy="true"');
    expect(renderToStaticMarkup(EmptyState({ type: "first", action: "X" }))).toContain("text-muted");
  });
  it("SectionTabs: активная вкладка по пути, aria-current", () => {
    const tabs = [{ href: "/content", label: "Контент", match: ["/content"] }, { href: "/campaigns", label: "Рассылки", match: ["/campaigns"] }];
    expect(activeTab("/content/calendar", tabs)).toBe("/content");
    expect(activeTab("/ads", tabs)).toBeNull();
    const html = renderToStaticMarkup(SectionTabs({ tabs, active: "/campaigns" }));
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
  });
});

describe("Навигация", () => {
  it("нижняя панель по должности", () => {
    expect(BOTTOM_BAR.owner).toEqual(["today", "decisions", "inbox", "tasks"]);
    expect(BOTTOM_BAR.admin).toEqual(["today", "bookings", "inbox", "tasks"]);
    expect(BOTTOM_BAR.manager).toEqual(["today", "orders", "inbox", "tasks"]);
    expect(BOTTOM_BAR.master).toEqual(["today", "tasks", "orders", "camera"]);
    expect(BOTTOM_BAR.smm).toEqual(["today", "marketing", "decisions", "tasks"]);
  });
  it("меню: порядок и URL не переименованы", () => {
    expect(NAV_GROUPS.flatMap((g) => g.items.map((i) => i.label))).toEqual(["Сегодня", "Решения", "Переписка", "Задачи", "Клиенты", "Заказы", "Записи", "Деньги", "Маркетинг", "Лаборатория", "Автопилот"]);
    expect(NAV_GROUPS.flatMap((g) => g.items.map((i) => i.href))).toEqual(["/", "/decisions", "/inbox", "/tasks", "/crm/contacts", "/orders", "/bookings", "/finance", "/marketing", "/lab", "/autopilot"]);
  });
  it("карточки скрывают нижнюю навигацию, списки и формы — нет", () => {
    for (const p of ["/orders/abc", "/crm/contacts/1", "/crm/deals/9", "/tasks/214", "/inbox/5", "/orders/abc/quote"]) expect(isCardPath(p)).toBe(true);
    for (const p of ["/", "/orders", "/orders/day", "/orders/new", "/bookings/passes", "/inbox/new", "/content/calendar", "/tasks"]) expect(isCardPath(p)).toBe(false);
  });
  it("вкладки разделов только на страницах-списках", () => {
    expect(sectionFor("/crm/deals")?.id).toBe("clients");
    expect(sectionFor("/orders/day")?.id).toBe("orders");
    expect(sectionFor("/content/calendar")?.id).toBe("marketing");
    expect(sectionFor("/orders/123")).toBeNull();
    expect(sectionFor("/finance")?.id).toBe("money"); // 5C: Платежи / Счета / Расходы
    expect(sectionFor("/finance/invoices/123")).toBeNull();
  });
  it("бейдж «Решения» = к отправке + на согласовании", () => {
    expect(countFor({ inbox: 0, tasks: 0, overdue: 0, approvals: 2, orders: 0, outbox: 5 }, "decisions")).toBe(7);
  });
});

describe("Наследие цветов удалено (0B.1)", () => {
  const files: string[] = [];
  const walk = (d: string) => { for (const f of readdirSync(d)) { const p = path.join(d, f); statSync(p).isDirectory() ? walk(p) : /\.(tsx?|css)$/.test(f) && files.push(p); } };
  walk(path.resolve(__dirname, "../src"));
  files.push(path.resolve(__dirname, "../tailwind.config.ts"));
  it("нет ice/frost/glacier/fjord, сырых slate/sky/indigo, #0F1B2D, #2a3a50", () => {
    const re = /\b(?:bg|text|border|ring|from|to|via|divide|fill|stroke)-(?:ice|frost|glacier|fjord)\b|\b(?:ice-\d{2,3})\b|(?:bg|text|border)-(?:slate|sky|indigo|emerald|amber)-\d|#0F1B2D|#2a3a50|\bfrost:|\bglacier:|\bfjord:/i;
    const bad = files.filter((f) => re.test(readFileSync(f, "utf8").replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, "")) && !f.endsWith("ui-kit.test.ts"));
    expect(bad).toEqual([]);
  });
});
