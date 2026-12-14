/**
 * Round 8 (owner 14.12): «План» is ONE view — the calendar with only what is accepted, «Предложения ИИ на неделю» under it. Pure rules,
 * the block's markup, the calendar builder without proposals, and the page wiring (one view, no view switch, «Новый пост» in the tabs).
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }), usePathname: () => "/content/plan", useSearchParams: () => new URLSearchParams("") }));

import { withLocale } from "@/i18n/server";
import { buildCalendarEntries, type IdeaSource } from "@/lib/content/cal/entries";
import { otherProposalWeeks, proposalCounts, proposalsInPeriod, proposalsPrimary, proposeHref, runsOf } from "@/lib/content/plan-proposals-view";
import { ProposalsBlock, type ProposalsData } from "@/app/(app)/content/plan/proposals-block";
import type { IdeaView } from "@/lib/content/d/ideas";

const src = (p: string) => readFileSync(p, "utf8");
const RUN = "11111111-1111-4111-8111-111111111111";

describe("the calendar shows only what is accepted", () => {
  const brands = new Map([["polar", { slug: "polar", writable: true }]]);
  const opts = { from: new Date("2026-12-14T00:00:00Z"), to: new Date("2026-12-21T00:00:00Z"), brands };
  const idea = (o: Partial<IdeaSource> & { id: string }): IdeaSource => ({ business: "polar", source: "plan", format: "carousel", status: "new", plannedAt: new Date("2026-12-15T17:00:00Z"), title: "Idea", hook: "", postId: null, details: {}, ie: null, planRunId: "open", ...o });
  it("proposals of an open plan are not in the grid; planned ideas, own ideas and ideas of a decided plan are", () => {
    const ideas = [
      idea({ id: "p1" }), idea({ id: "p2", source: "threads", format: "post", details: { threads: { origin: "plan", weekStart: "2026-12-14", text: "t" } } }),
      idea({ id: "taken", status: "planned" }), idea({ id: "own", planRunId: null }), idea({ id: "old", planRunId: "accepted-run" }),
    ];
    const { entries } = buildCalendarEntries({ posts: [], ideas, deliveries: [] }, { ...opts, openRuns: new Set(["open"]) });
    expect(entries.map((e) => e.ideaId).sort()).toEqual(["old", "own", "taken"]);
    expect(entries.some((e) => e.proposal)).toBe(false);
  });
});

const view = (n: number, o: Partial<IdeaView> = {}): IdeaView => ({ id: `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`, title: `Идея ${n}`, format: "carousel", pillar: "education", rubric: null, status: "new", business: "homestory", date: "2026-12-15", time: "10:00", hook: "Первая фраза идеи", cta: "", postId: null, planRunId: RUN, source: "plan", labItemId: null, reason: null, ...o } as IdeaView);
const period = { from: "2026-12-14", to: "2026-12-20", brand: "all", brands: ["homestory", "polar"] };

describe("the pure rules of the block", () => {
  const list = [view(1), view(2, { date: "2026-12-16", business: "polar" }), view(3, { date: "2026-12-22" }), view(4, { date: "2026-12-30" }), view(5, { threads: { kind: "text" } as never })];
  it("the period on screen, the brand filter and the header scope", () => {
    expect(proposalsInPeriod(list, period).map((i) => i.title)).toEqual(["Идея 1", "Идея 5", "Идея 2"]);
    expect(proposalsInPeriod(list, { ...period, brand: "polar" }).map((i) => i.title)).toEqual(["Идея 2"]);
    expect(proposalsInPeriod(list, { ...period, brands: ["polar"] }).map((i) => i.title)).toEqual(["Идея 2"]);
  });
  it("other weeks: «Есть предложения на … → Показать», nearest first", () => {
    expect(otherProposalWeeks(list, period)).toEqual([{ from: "2026-12-21", to: "2026-12-27", n: 1 }, { from: "2026-12-28", to: "2027-01-03", n: 1 }]);
  });
  it("counts, the one primary button, the runs", () => {
    expect(proposalCounts(proposalsInPeriod(list, period))).toEqual({ total: 3, feed: 2, threads: 1 });
    expect(proposalsPrimary({ shown: 3, canDecide: true, canWrite: true, building: false, past: false })).toBe("takeAll");
    expect(proposalsPrimary({ shown: 0, canDecide: true, canWrite: true, building: false, past: false })).toBe("propose");
    expect(proposalsPrimary({ shown: 0, canDecide: true, canWrite: true, building: true, past: false })).toBeNull();
    expect(proposalsPrimary({ shown: 0, canDecide: true, canWrite: true, building: false, past: true })).toBeNull();
    expect(runsOf(list)).toEqual([RUN]);
    expect(proposeHref("2026-12-21", "2026-12-14")).toBe("/content/plan/studio?from=2026-12-21");
    expect(proposeHref("2026-12-14", "2026-12-16")).toBe("/content/plan/studio");
  });
});

describe("the block «Предложения ИИ на неделю»", () => {
  const noop = () => {};
  const data = (ideas: IdeaView[], p: Partial<ProposalsData> = {}): ProposalsData => ({ runs: [{ runId: RUN, businesses: ["homestory"], from: "2026-12-14", days: 7, trial: false, remainingWeeks: 0, approvalId: "a", approvalStatus: "pending", perBusiness: [] }], ideas, open: null, rejected: null, ...p });
  const html = (d: ProposalsData, o: { canDecide?: boolean; today?: string } = {}) => withLocale("ru", () => renderToStaticMarkup(
    <ProposalsBlock data={d} period={{ from: period.from, to: period.to, brand: "all" }} brands={period.brands} today={o.today ?? "2026-12-14"} canWrite canDecide={o.canDecide ?? true} busy={null}
      onOpen={noop} onTake={noop} onDrop={noop} onTakeAll={noop} onAskReject={noop} onRestore={noop} onShowWeek={noop} />));
  it("13 proposals: the header count with the split, one primary «Взять все», each row with day, time, format, business, title, idea, «Взять в план», «Убрать»", () => {
    const ideas = [...Array.from({ length: 8 }, (_, i) => view(i + 1)), ...Array.from({ length: 5 }, (_, i) => view(20 + i, { threads: { kind: "text" } as never, format: "post" }))];
    const h = html(data(ideas));
    expect(h).toContain("Предложения ИИ на неделю");
    expect(h).toContain("13 предложений — 8 для Instagram/Facebook и 5 для Threads");
    expect(h.match(/data-primary=""/g)?.length).toBe(1);
    expect(h).toMatch(/class="btn-primary[^"]*"[^>]*data-testid="plan-take-all"|data-testid="plan-take-all"/);
    expect(h).toContain("Поставить все в календарь");
    expect(h.match(/data-testid="plan-proposal"/g)?.length).toBe(13);
    expect(h.match(/>Взять в план</g)?.length).toBe(13);
    expect(h.match(/>Убрать</g)?.length).toBe(13);
    expect(h).toContain("вт 15 дек, 10:00");
    expect(h).toContain("Карусель");
    expect(h).toContain("HomeStory");
    expect(h).toContain("Первая фраза идеи");
    expect(h).toContain("Отклонить все…");
    expect(h).not.toContain("Предложить идеи на неделю");
    expect(h).toContain("1. Взять в план → 2. Сделать пост → 3. Одобрить — только тогда выйдет"); // round 9: the 3 steps replace the note
  });
  it("an empty week: «Предложить идеи на неделю» is the one primary; other weeks with proposals are offered", () => {
    const h = html(data([view(1, { date: "2026-12-22" })]));
    expect(h).toContain('data-testid="plan-propose"');
    expect(h.match(/data-primary=""/g)?.length).toBe(1);
    expect(h).toContain("На эти дни предложений ИИ нет.");
    expect(h).toMatch(/Есть предложения на пн 21 дек — вс 27 дек: 1/);
    expect(h).toContain(">Показать<");
    expect(h).not.toContain("Поставить все");
  });
  it("a past week proposes nothing; a person who may not decide gets no take / drop buttons", () => {
    expect(html(data([]), { today: "2026-12-28" })).toBe(""); // nothing waiting on days that passed: no block (the calendar says «Неделя прошла»)
    expect(src("src/components/content/cal/calendar-page.tsx")).toMatch(/\(!plan \|\| \(filtersOn && rawInRange > 0\) \|\| pastPeriod\)/);
    const h = html(data([view(1)]), { canDecide: false });
    expect(h).not.toContain("plan-proposal-take");
    expect(h).not.toContain("plan-take-all");
    expect(h).toContain("Открыть «Что ждёт одобрения»");
  });
  it("a plan being built is a line of the block, not a banner above the calendar", () => {
    const h = html(data([], { open: { run: { id: RUN, status: "running", businesses: ["homestory"], error: null, params: {} } } }));
    expect(h).toContain('data-testid="plan-building"');
    expect(h).not.toContain("plan-propose");
  });
});

describe("the page: one view", () => {
  it("no view switch, no week board, no list; the calendar with the block under it; the calendar's own «Предложить» is off there", () => {
    const page = src("src/app/(app)/content/plan/page.tsx");
    expect(page).not.toMatch(/PlanViewTabs|PlanBoard|PlanList/);
    expect(page).toMatch(/legacyPlanHref\(sp/);
    const screen = src("src/app/(app)/content/plan/plan-screen.tsx");
    expect(screen).toMatch(/<CalendarPage brands=\{brands\} canCreate=\{canCreate\} plan below=\{below\} \/>/);
    const cal = src("src/components/content/cal/calendar-page.tsx");
    expect(cal).toMatch(/\{plan \? null : <Link className="cal-btn cal-btn-primary" href="\/content\/plan\/studio"/);
    expect(cal).not.toContain("view=ideas");
    for (const gone of ["plan-board.tsx", "plan-list.tsx", "view-tabs.tsx"]) expect(() => src(`src/app/(app)/content/plan/${gone}`)).toThrow();
  });
  it("«Ждут вас»: the plan row leads to the block", () => {
    expect(src("src/lib/decisions/feed.ts")).toMatch(/v\.kind === "content\.plan" && v\.status === "pending" && v\.entity \? v\.entity\.href/);
    expect(src("src/lib/content/entity-defs.ts")).toMatch(/href: \(id\) => `\/content\/plan\?run=\$\{id\}`/);
  });
  it("the idea window: a proposal gets «Взять в план» as its primary button instead of «Сделать пост»", () => {
    const d = src("src/app/(app)/content/plan/idea-dialog.tsx");
    expect(d).toMatch(/\{proposal && <ProposalBlock/);
    expect(d).toMatch(/\{!proposal && !it\.threads && it\.business && <RealiseBlock/);
    expect(d).toMatch(/data-testid="idea-take"/);
  });
});
