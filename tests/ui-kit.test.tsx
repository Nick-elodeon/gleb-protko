import { describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { createInline } from "@/components/ui/inline-edit-core";
import { sheetKeyAction } from "@/components/ui/sheet";
import { StatusPill, STATUS_TONES, STATUS_TONE_CLASS } from "@/components/ui/status-pill";
import { EmptyState } from "@/components/ui/empty-state";
import { SectionTabs, activeTab } from "@/components/ui/section-tabs";
import { DecisionCard, EXEC_STATES, EXEC_VIEW, cardActions, sanitizeExternal, sourceLabel, type DecisionCardModel } from "@/components/ui/decision-card";
import { InfoTip, clampTip, popShift, registerTips, tipText, TIP_MAX } from "@/components/ui/info-tip";
import { Num, numCaption } from "@/components/ui/num";
import { OwnerLine } from "@/components/ui/owner-line";
import { EMPTY_KINDS } from "@/components/ui/empty-state";
import { FilterChips } from "@/components/ui/filter-chips";
import { StatusBadge, BADGE_TONES } from "@/components/ui/status-badge";
import { SetupItem, SETUP_STATUS } from "@/components/ui/setup-item";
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
    expect(renderToStaticMarkup(StatusPill({ tone: "done", children: "Готово" }))).toContain("bg-ok/10 text-ok-text");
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
    expect(NAV_GROUPS.flatMap((g) => g.items.map((i) => i.label))).toEqual(["Сегодня", "Ждут вас", "Переписка", "Задачи", "Клиенты", "Заказы", "Записи", "Деньги", "Маркетинг", "Лаборатория", "Автопилот"]);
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

const html = (el: React.ReactElement) => renderToStaticMarkup(el);
const card: DecisionCardModel = {
  id: "c1", kind: "post.publish", type: "yesno", business: "homestory", topic: "Контент", source: { kind: "ai" },
  title: "Опубликовать карусель в Instagram завтра 12:00", effect: "Пост выйдет в 12:00.", undo: "Отменить можно до 11:59.",
  why: "«До/после» дают больше сохранений", risk: "warn", deadlineLabel: "ответ до завтра 18:00", altLabel: "Другой формат",
};

describe("DecisionCard", () => {
  it("до решения: yesno = Да · Другой формат · Нет · Комментарий; manual = ссылка · Сделано · Передать · Не нужно", () => {
    expect(cardActions(card).map((a) => a.id)).toEqual(["yes", "other_format", "no", "comment"]);
    const manual = cardActions({ ...card, type: "manual", manualPrimary: { label: "Открыть Ads Manager", href: "https://x" } });
    expect(manual.map((a) => a.label)).toEqual(["Открыть Ads Manager", "Сделано", "Передать исполнителю", "Не нужно"]);
    expect(manual[0].href).toBe("https://x");
  });
  it("кнопки не длиннее 24 знаков", () => {
    for (const s of [undefined, ...EXEC_STATES]) for (const t of ["yesno", "manual"] as const)
      for (const a of cardActions({ ...card, type: t, canRollback: true, openHref: "#", manualPrimary: { label: "Открыть Ads Manager", href: "#" }, exec: s ? { state: s } : undefined })) expect(a.label.length).toBeLessThanOrEqual(24);
  });
  it("все 10 состояний ExecState рендерятся с текстом, ролью status и без кнопки «Да»", () => {
    expect(EXEC_STATES).toHaveLength(10);
    for (const state of EXEC_STATES) {
      const out = html(<DecisionCard model={{ ...card, canRollback: true, openHref: "#", exec: { state } }} />);
      expect(out).toContain(`data-exec="${state}"`);
      expect(out).toContain('role="status"');
      expect(out).toContain(EXEC_VIEW[state].text);
      expect(out).not.toContain(">Да<");
    }
  });
  it("точный текст состояния из модели важнее типового", () => {
    expect(html(<DecisionCard model={{ ...card, exec: { state: "scheduled", text: "Запланировано на 12:00 · отменить можно до 11:59" } }} />)).toContain("отменить можно до 11:59");
  });
  it("действия по состояниям", () => {
    const ids = (state: (typeof EXEC_STATES)[number], extra: Partial<DecisionCardModel> = {}) => cardActions({ ...card, ...extra, exec: { state } }).map((a) => a.id);
    expect(ids("undo_window")).toEqual(["undo"]);
    expect(ids("scheduled")).toEqual(["undo"]);
    expect(ids("done")).toEqual([]);
    expect(ids("done", { canRollback: true })).toEqual(["rollback"]);
    expect(ids("failed")).toEqual(["retry", "do_myself"]);
    expect(ids("rejected")).toEqual(["requeue"]);
    expect(ids("expired")).toEqual(["requeue"]);
    for (const s of ["cancelled", "stale"] as const) expect(ids(s)).toEqual([]);
  });
  it("полоса риска и слово риска (цвет не единственный носитель)", () => {
    for (const [risk, word, bar] of [["good", "Без риска", "bg-ok"], ["warn", "Посмотрите внимательно", "bg-warn"], ["bad", "Нельзя вернуть", "bg-bad"]] as const) {
      const out = html(<DecisionCard model={{ ...card, risk }} />);
      expect(out).toContain(word); expect(out).toContain(`w-1 ${bar}`);
    }
  });
  it("внешний текст: только цитата, без ссылок, ≤200 знаков; Polar скрыт", () => {
    const t = sanitizeExternal("Привет https://evil.example/x www.a.lv " + "слово ".repeat(80));
    expect(t).not.toMatch(/https?:|www\./); expect(t.length).toBeLessThanOrEqual(200);
    const out = html(<DecisionCard model={{ ...card, external: { label: "Из сообщения клиента:", text: "Звоните http://x.io" } }} />);
    expect(out).toContain("<blockquote"); expect(out).not.toContain("http://x.io");
    expect(html(<DecisionCard model={{ ...card, externalHidden: true }} />)).toContain("Вопрос клиента ждёт в панели");
  });
  it("источник указан всегда; «Что будет» и срок видны до решения, после — срок скрыт", () => {
    expect(sourceLabel({ kind: "ai" })).toBe("ИИ предложил");
    expect(sourceLabel({ kind: "human", name: "Анна" })).toBe("Анна предложил");
    const out = html(<DecisionCard model={card} />);
    expect(out).toContain("Что будет: "); expect(out).toContain("ответ до завтра 18:00"); expect(out).toContain("ИИ предложил");
    expect(html(<DecisionCard model={{ ...card, exec: { state: "done" } }} />)).not.toContain("ответ до завтра 18:00");
  });
  it("заголовок без обрезки: break-words, нет truncate", () => {
    const out = html(<DecisionCard model={{ ...card, title: "Apstiprināt publicēšanu Instagram rīt plkst. 12:00 un nosūtīt paziņojumu visiem klientiem" }} />);
    expect(out).toContain("break-words"); expect(out).not.toContain("truncate");
  });
});

describe("InfoTip", () => {
  it("≤240 знаков: длинное обрезается с «…»", () => {
    expect(clampTip("коротко")).toBe("коротко");
    const c = clampTip("слово ".repeat(100));
    expect(c.length).toBeLessThanOrEqual(TIP_MAX); expect(c.endsWith("…")).toBe(true);
  });
  it("словарь по id; без текста и id — ничего", () => {
    registerTips({ "t.test": "Пояснение из словаря" });
    expect(tipText("t.test")).toBe("Пояснение из словаря");
    expect(tipText("нет-такого")).toBeNull();
    expect(html(<InfoTip id="нет-такого" />)).toBe("");
  });
  it("кнопка с aria-describedby на tooltip, зона 44 px, скрыта по умолчанию", () => {
    const out = html(<InfoTip text="Пояснение" />);
    expect(out).toMatch(/aria-describedby="([^"]+)"/); const id = out.match(/aria-describedby="([^"]+)"/)![1];
    expect(out).toContain(`id="${id}"`); expect(out).toContain('role="tooltip"'); expect(out).toContain("hidden");
    expect(out).toContain("h-11 w-11"); expect(out).toContain("h-5 w-5"); expect(out).toContain('aria-expanded="false"');
  });
  it("сдвиг всплывашки внутрь экрана", () => {
    expect(popShift(-20, 220, 390)).toBe(28); expect(popShift(200, 430, 390)).toBe(-48); expect(popShift(20, 260, 390)).toBe(0);
  });
});

describe("Num, OwnerLine", () => {
  it("без периода не рендерится; с периодом и источником — подпись", () => {
    expect(html(<Num n={{ value: "5", period: "" }} />)).toBe("");
    expect(numCaption({ period: "за 30 дней", source: "Meta Ads" })).toBe("за 30 дней · Meta Ads");
    const out = html(<Num n={{ value: "1 240 €", period: "за 30 дней", source: "Meta Ads", freshness: "stale", freshLabel: "данные от 3 дней назад" }} size="display" />);
    expect(out).toContain("за 30 дней · Meta Ads"); expect(out).toContain("text-display"); expect(out).toContain("данные от 3 дней назад");
  });
  it("OwnerLine: числа без периода отбрасываются, пусто — null, раскрытие скрыто", () => {
    expect(html(<OwnerLine line={{ items: [{ value: "1", period: "" }] }} />)).toBe("");
    const out = html(<OwnerLine line={{ items: [{ value: "1", period: "30 дней", label: "A" }], breakdown: [{ biz: "polar", name: "Polar", items: [{ value: "2", period: "30 дней" }] }] }} />);
    expect(out).toContain('aria-expanded="false"'); expect(out).toContain("По бизнесам");
  });
});

describe("EmptyState (7 типов), FilterChips, StatusBadge, SetupItem", () => {
  it("7 типов: у каждого заголовок и data-kind; error = alert", () => {
    expect(EMPTY_KINDS).toHaveLength(7);
    for (const kind of EMPTY_KINDS) expect(html(<EmptyState kind={kind} text="Причина" />)).toContain(`data-kind="${kind}"`);
    expect(html(<EmptyState kind="error" />)).toContain('role="alert"');
    const done = html(<EmptyState kind="done" checkedAt="Проверено в 09:12" next="Дальше: завтра" />);
    expect(done).toContain("Проверено в 09:12"); expect(done).toContain("Дальше: завтра");
  });
  it("FilterChips: кнопки с aria-pressed и ссылки с aria-current", () => {
    const opts = [{ value: "a", label: "A" }, { value: "b", label: "B", count: 3 }];
    const b = html(<FilterChips label="Период" options={opts} value="b" onChange={() => {}} />);
    expect(b.match(/aria-pressed="true"/g)).toHaveLength(1); expect(b).toContain("rounded-full");
    const l = html(<FilterChips label="Период" options={opts} value="a" hrefFor={(v) => `?p=${v}`} />);
    expect(l.match(/aria-current="true"/g)).toHaveLength(1); expect(l).toContain('href="?p=b"');
  });
  it("StatusBadge: 5 тонов, у каждого глиф и слово, текст только *-text", () => {
    for (const tone of BADGE_TONES) { const o = html(<StatusBadge tone={tone} label="Слово" />); expect(o).toContain("Слово"); expect(o).toContain(`data-tone="${tone}"`); expect(o).not.toMatch(/text-(ok|warn|bad)(?![-\w])/); }
    expect(html(<StatusBadge tone="good" label="x" />)).toContain("✓");
  });
  it("SetupItem: статус словом, кнопка ссылкой или кнопкой", () => {
    expect(Object.keys(SETUP_STATUS)).toHaveLength(4);
    const o = html(<SetupItem title="2FA" gives="Защита денег" status="todo" action={{ label: "Включить", href: "/x" }} />);
    expect(o).toContain("Не сделано"); expect(o).toContain('href="/x"');
    expect(html(<SetupItem title="ИИ" gives="g" status="done" />)).toContain("Готово");
  });
});
