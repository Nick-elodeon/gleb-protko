/**
 * Round 9 (live tester 5/10 on «Контент → План»): a first-time business owner must see at once what will go out and what is only
 * suggested, nothing twice, one primary action per state. The proposals block (3 steps, «Поставить все N в календарь», the trial in
 * words, flags «на это время уже есть пост» / «время прошло», no rejected plate next to live proposals), the calendar (one legend with
 * counts, «план 18:00» explained, «Пост создаётся», no «Без даты: N» / «Календарь загружен» / visible keys, «↻ повтор», the business
 * mark, «Сделать пост» on an idea), the idea window's Threads sentence and «Ждут вас» (why «Посмотрите внимательно», «Не публиковать»,
 * «?» with words, «Открыть в календаре»).
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }), usePathname: () => "/content/plan", useSearchParams: () => new URLSearchParams("") }));

import { withLocale } from "@/i18n/server";
import { tr } from "@/i18n/core";
import { proposalFlags } from "@/lib/content/plan-proposals-view";
import { ProposalsBlock, type ProposalsData } from "@/app/(app)/content/plan/proposals-block";
import { SummaryLine, REVIEW_ALL_HREF } from "@/components/content/cal/summary-line";
import { LEGEND_GROUPS } from "@/components/content/cal/legend-filter";
import { BrandMarks, CalendarChip, SeriesMark } from "@/components/content/cal/calendar-chip";
import { EntryCard } from "@/components/content/cal/entry-card";
import { heldSlotsOf } from "@/components/content/cal/calendar-page";
import { calText } from "@/lib/content/cal/text";
import type { CalendarEntry } from "@/lib/content/cal/types";
import type { IdeaView } from "@/lib/content/d/ideas";
import { toCardModel } from "@/lib/decisions/card-model";
import { DecisionCard } from "@/components/ui/decision-card";
import type { ApprovalView } from "@/lib/approvals/views";

const src = (p: string) => readFileSync(p, "utf8");
const RUN = "11111111-1111-4111-8111-111111111111";
const view = (n: number, o: Partial<IdeaView> = {}): IdeaView => ({ id: `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`, title: `Идея ${n}`, format: "carousel", pillar: "education", rubric: null, status: "new", business: "homestory", date: "2026-12-16", time: "10:00", hook: "Первая фраза", cta: "", postId: null, planRunId: RUN, source: "plan", labItemId: null, reason: null, ...o } as IdeaView);
const run = (o: Record<string, unknown> = {}) => ({ runId: RUN, businesses: ["homestory"], from: "2026-12-14", days: 7, trial: false, remainingWeeks: 0, approvalId: "a", approvalStatus: "pending", perBusiness: [], ...o });
const data = (ideas: IdeaView[], p: Partial<ProposalsData> = {}): ProposalsData => ({ runs: [run() as never], ideas, open: null, rejected: null, ...p });
const noop = () => {};
const block = (d: ProposalsData, o: { today?: string; nowTime?: string; held?: { business: string; date: string; time: string; threads: boolean }[] } = {}) => withLocale("ru", () => renderToStaticMarkup(
  <ProposalsBlock data={d} period={{ from: "2026-12-14", to: "2026-12-20", brand: "all" }} brands={["homestory", "polar"]} today={o.today ?? "2026-12-14"} nowTime={o.nowTime ?? "12:00"} held={o.held ?? []}
    canWrite canDecide busy={null} onOpen={noop} onTake={noop} onDrop={noop} onTakeAll={noop} onAskReject={noop} onRestore={noop} onShowWeek={noop} />));

describe("1. the way to publishing", () => {
  it("the block says the three steps; «Взять все» says what it does and that nothing is published", () => {
    const h = block(data([view(1), view(2, { date: "2026-12-17" })]));
    expect(h).toContain("1. Взять в план → 2. Сделать пост → 3. Одобрить — только тогда выйдет");
    expect(h).not.toContain("Этих идей ещё нет в календаре");
    expect(h).toContain(">Поставить все в календарь<");
    expect(h).toContain("Публиковать ничего не будет");
    expect(h).toMatch(/data-testid="plan-take-all"[^>]*title="Все предложения недели встанут в календарь как идеи/);
    expect(h.match(/data-primary=""/g)?.length).toBe(1);
  });
  it("an accepted idea in the calendar: the panel's one main button is «Сделать пост», the hint says what makes it go out", () => {
    const entry: CalendarEntry = { key: "idea:1", kind: "idea", state: "idea", status: "idea", brand: "polar", at: "2026-12-16T16:00:00Z", timed: true, title: "Идея", format: "carousel", networks: [], ideaId: "1", move: "idea", planTime: true, rev: "r" };
    const ctx = { locale: "ru", zone: "Europe/Riga", t: (k: string, v?: Record<string, string | number>) => calText("ru", k as never, v), today: "2026-12-14", focusDay: "2026-12-16", setFocusDay: noop, hrefFor: () => "/x", makeHref: () => "/make", canMake: () => true,
      mover: {} as never, canDrag: () => false, canAdd: () => false, addOn: noop, openDay: noop, openDayView: noop, planHref: () => null, nowMs: () => Date.now(), previewEnter: noop, previewLeave: noop, occasionsOn: () => [], slotsOn: () => [], reload: noop };
    const h = withLocale("ru", () => renderToStaticMarkup(createElement(EntryCard, { ctx: ctx as never, entry, day: "2026-12-16", onMove: null, canWrite: true })));
    expect(h).toContain("Идея, поста нет");
    expect(h).toMatch(/data-testid="calendar-entry-make"[^>]*>Сделать пост</);
    expect(h).toContain("Это пока идея: чтобы она вышла, сделайте из неё пост и одобрите его.");
    expect(h.match(/cal-btn-primary/g)?.length).toBe(1);
    // a series post: «Повторяется: каждый день 08:00. Каждый повтор — отдельный пост.» with the way to the series
    const post: CalendarEntry = { ...entry, key: "content:2", kind: "material", status: "review", state: "review", contentId: "2", ideaId: undefined, move: "publication", series: { id: "s", mode: "rule", freq: "daily", interval: 1, byWeekday: [], time: "08:00", date: "2026-12-16" } };
    const p = withLocale("ru", () => renderToStaticMarkup(createElement(EntryCard, { ctx: ctx as never, entry: post, day: "2026-12-16", onMove: null, canWrite: true })));
    expect(p).toContain("Повторяется: каждый день 08:00. Каждый повтор — отдельный пост.");
    expect(p).toContain('data-testid="calendar-entry-series-edit"');
    expect(p).not.toContain("Это пока идея");
  });
});

describe("2. statuses in words, one legend", () => {
  it("«Готовится» is «Пост создаётся»; the line under the title explains «план 18:00» and has no second row of counts", () => {
    expect(withLocale("ru", () => calText("ru", LEGEND_GROUPS[1]!.word!))).toBe("Пост создаётся");
    const h = withLocale("ru", () => renderToStaticMarkup(createElement(SummaryLine, { counts: { ideas: 3, materials: 0, posts: 6, gaps: 0, review: 6, scheduled: 0, published: 0, failed: 0 }, zone: "Время по Риге" })));
    expect(h).toContain("«план 18:00» — время из плана, пост ещё не запланирован. «18:00» — время публикации.");
    expect(h).not.toMatch(/Идеи <strong>|Ждут одобрения <strong>|Запланировано|Вышло/);
    const more = withLocale("ru", () => renderToStaticMarkup(createElement(SummaryLine, { counts: { ideas: 0, materials: 0, posts: 0, gaps: 0, review: 1, scheduled: 0, published: 0, failed: 0, reviewAll: 4 } })));
    expect(more).toContain(`href="${REVIEW_ALL_HREF}"`);
    expect(more).toContain("Ждут одобрения: всего 4");
  });
});

describe("3. nothing twice, no service text", () => {
  const cal = src("src/components/content/cal/calendar-page.tsx");
  it("the plan page has no «Без даты: N» (the list below counts); no «Календарь загружен»; the keys sit behind «?»", () => {
    expect(cal).toMatch(/\{!plan && shown\.data\.undatedCount > 0/);
    expect(cal).not.toMatch(/t\('cal\.tip\.undated'\)\}: \{/);
    expect(cal).not.toContain("cal.a11y.loaded");
    expect(cal).toMatch(/<details className="cal-keys"[\s\S]*aria-label=\{t\('cal\.keys\.button'\)\}[\s\S]*id="cal-shortcuts"/);
    expect(src("src/components/content/cal/day-panel.tsx")).not.toContain("cal.day.summary");
    for (const lang of ["ru", "lv"]) {
      const m = JSON.parse(src(`src/messages/${lang}/content.json`)) as Record<string, string>;
      expect(m["content.cal.a11y.loaded"]).toBeUndefined();
      expect(m["content.cal.keys.button"]).toBeTruthy();
    }
  });
});

describe("4–5. a series says «↻ повтор»; with «Все» each card names its business", () => {
  const e: CalendarEntry = { key: "content:9", kind: "material", state: "review", status: "review", brand: "polar", at: "2026-12-16T06:00:00Z", timed: true, title: "Tumšs rīts", format: "story", networks: ["instagram"], contentId: "9", move: "publication", rev: "r",
    series: { id: "s", mode: "rule", freq: "daily", interval: 1, byWeekday: [], time: "08:00", date: "2026-12-16" } };
  const chip = (marks: boolean) => withLocale("ru", () => renderToStaticMarkup(createElement(BrandMarks.Provider, { value: marks }, createElement(CalendarChip, { entry: e, href: "/x", variant: "chip", locale: "ru", zone: "Europe/Riga", day: "2026-12-16" }))));
  it("the series mark has a word and the card is marked as a series", () => {
    const h = withLocale("ru", () => renderToStaticMarkup(createElement(SeriesMark, { entry: e })));
    expect(h).toContain(">повтор<");
    expect(h).toContain("Серия: каждый день 08:00");
    expect(chip(false)).toContain('data-series=""');
  });
  it("the business mark only when both businesses are shown", () => {
    expect(chip(true)).toMatch(/data-testid="cal-brand-mark"[^>]*>Polar</);
    expect(chip(false)).not.toContain("cal-brand-mark");
    expect(src("src/components/content/cal/calendar-page.tsx")).toMatch(/<BrandMarks\.Provider value=\{query\.brand === 'all' && brands\.length > 1\}>/);
  });
});

describe("6. the rejected plan is not shown next to new proposals", () => {
  const rejected = { runId: "r0", businesses: ["homestory" as const], from: "2026-12-14", to: "2026-12-20", ideas: 13 };
  it("with live proposals for the week: no plate; without: the plate stays", () => {
    expect(block(data([view(1)], { rejected }))).not.toContain('data-testid="plan-rejected"');
    expect(block(data([], { runs: [], rejected }))).toContain('data-testid="plan-rejected"');
  });
  it("«Убранные идеи» offers «Вернуть весь прежний план»", () => {
    const screen = src("src/app/(app)/content/plan/plan-screen.tsx");
    expect(screen).toMatch(/data-testid="plan-restore-whole"/);
    expect(screen).toMatch(/content\.planBoard\.restoreWholePlan/);
    expect(screen).toMatch(/rejected=\{data\.rejected && !data\.rejected\.newer \? data\.rejected : null\}/);
    expect(withLocale("ru", () => tr("ru", "content.planBoard.restoreWholePlan", { from: "пн 14 дек", to: "вс 20 дек" }))).toBe("Вернуть весь прежний план (пн 14 дек — вс 20 дек)");
  });
});

describe("7. taken and past times", () => {
  const held = [{ business: "homestory", date: "2026-12-16", time: "10:00", threads: false }];
  it("proposalFlags: past (earlier today / before today), busy (a post or an accepted idea at that time), twice (the second proposal)", () => {
    const list = [view(1), view(2), view(3, { date: "2026-12-14", time: "09:00" }), view(4, { date: "2026-12-17" }), view(5, { date: "2026-12-17" }), view(6, { threads: { kind: "text" } as never }), view(7, { date: "2026-12-13" }), view(8, { date: "2026-12-14", time: "15:00" })];
    const f = proposalFlags(list, held, { today: "2026-12-14", time: "12:00" });
    expect(f.get(list[0]!.id)).toBe("busy");
    expect(f.get(list[1]!.id)).toBe("busy");
    expect(f.get(list[2]!.id)).toBe("past");
    expect(f.get(list[3]!.id)).toBeUndefined();
    expect(f.get(list[4]!.id)).toBe("twice");
    expect(f.get(list[5]!.id)).toBeUndefined(); // a Threads text at the time of a feed post does not take its place
    expect(f.get(list[6]!.id)).toBe("past");
    expect(f.get(list[7]!.id)).toBeUndefined();
  });
  it("the rows say it in words; a past row's «Взять в план» says it goes to the nearest free time", () => {
    const h = block(data([view(1), view(3, { date: "2026-12-14", time: "09:00" })]), { held });
    expect(h).toContain("на это время уже есть пост");
    expect(h).toContain("время прошло — выберите другое");
    expect(h).toContain("«Взять в план» поставит идею на ближайшее свободное время");
  });
  it("the calendar hands the times it holds (Riga clock, no failures) to the block", () => {
    const base = { kind: "material", state: "review", status: "review", brand: "polar", timed: true, title: "x", format: "carousel", networks: [], move: null, rev: "r" } as const;
    const held2 = heldSlotsOf([{ ...base, key: "a", at: "2026-12-16T16:00:00Z" }, { ...base, key: "b", at: "2026-12-16T17:00:00Z", status: "failed" }, { ...base, key: "c", at: "2026-12-17T07:00:00Z", format: "threads" }] as unknown as CalendarEntry[]);
    expect(held2).toEqual([{ business: "polar", date: "2026-12-16", time: "18:00", threads: false }, { business: "polar", date: "2026-12-17", time: "09:00", threads: true }]);
  });
  it("the screen names the new time when the server moved a past proposal", () => {
    expect(src("src/app/(app)/content/plan/plan-screen.tsx")).toMatch(/content\.proposals\.takenMoved/);
  });
});

describe("8. the trial week in plain words", () => {
  it("says what it is and what happens next (nothing comes by itself)", () => {
    const h = block(data([view(1)], { runs: [run({ trial: true, remainingWeeks: 2 }) as never] }));
    expect(h).toContain("Пробная неделя: ИИ сначала предлагает одну неделю, чтобы вы проверили, подходят ли такие идеи.");
    expect(h).toContain("Следующие недели сами не появятся");
    expect(h).not.toContain("(пробная неделя)");
  });
});

describe("9. the idea window's Threads sentence", () => {
  it("is a correct sentence in both languages", () => {
    expect(tr("ru", "content.ideaThreads.note")).toBe("Текст правится и одобряется в «Ленте Threads», отсюда он не публикуется.");
    expect(tr("lv", "content.ideaThreads.note")).not.toMatch(/[А-Яа-яЁё]/);
  });
});

describe("10–11. «Ждут вас»", () => {
  const NOW = new Date("2026-12-14T08:00:00Z");
  const caps = { adsWrite: false, messageChannel: false, instagram: { polar: true, homestory: true } };
  const v = (over: Partial<ApprovalView>): ApprovalView => ({
    id: "a1", kind: "post.publish", kindLabel: "Пост", group: "Контент", primary: "Утвердить", title: "Пост «Кухня»", summary: "", why: "Пост готов. Он из плана недели.",
    business: "homestory", risk: "low", status: "pending", reversible: true, amountCents: null, checks: [], preview: { text: "Подпись", origin: "photo", manual: false }, payload: {}, editable: [],
    entity: { type: "post", id: "p1", href: "/content/posts/p1" } as never, requestedBy: null, requestedByName: null, assigneeName: null, createdAt: "2026-12-14T07:00:00Z", expiresAt: null, snoozedUntil: null, undoUntil: null, batchKey: null,
    decidedAt: null, decidedByName: null, decidedVia: null, comment: null, rejectReason: null, closedReason: null, executedAt: null, execError: null,
    stale: false, green: false, notGreenReason: null, canDecide: true, mine: false, effect: "publish", source: { kind: "rule", name: null }, exec: null, shadow: false, proposalId: null, ...over,
  });
  it("a post card: the warn badge says why, «Нет» is «Не публиковать» with its hint, «Открыть в календаре» on the post's week", () => {
    const m = withLocale("ru", () => toCardModel(v({}), { now: NOW, caps, slotAt: new Date("2026-12-16T16:00:00Z") }));
    expect(m.risk).toBe("warn");
    expect(m.riskWhy).toBe("пост увидят подписчики");
    expect(m.noLabel).toBe("Не публиковать");
    expect(m.calendarHref).toBe("/content/plan?cview=week&date=2026-12-16");
    const h = withLocale("ru", () => renderToStaticMarkup(createElement(DecisionCard, { model: { ...m, effectMore: "Пост уйдёт в выбранное время." } })));
    expect(h).toContain("Посмотрите внимательно: пост увидят подписчики");
    expect(h).toMatch(/title="Отказаться: ничего не будет сделано[^"]*"[^>]*data-action="no"[^>]*>Не публиковать</);
    expect(h).toMatch(/href="\/content\/plan\?cview=week&amp;date=2026-12-16"[^>]*>Открыть в календаре</);
    expect(h).toContain(">Как это работает<"); // the «?» has its words
  });
  it("a non-post card keeps «Нет» but with the hint; no calendar link without a time", () => {
    const m = withLocale("ru", () => toCardModel(v({ kind: "ads.pause", effect: "ads", entity: null }), { now: NOW, caps }));
    expect(m.noLabel).toBeUndefined();
    expect(m.calendarHref).toBeUndefined();
    expect(m.riskWhy).toBeTruthy();
  });
  it("the page heading names the filtered type", () => {
    expect(src("src/app/(app)/decisions/page.tsx")).toMatch(/title=\{filters\.kind \? `\$\{tl\("decisions\.waiting\.title"\)\} · \$\{kindLabel\(filters\.kind\)\}`/);
  });
});
