/**
 * Round 6 (14.12): ONE grouping of «Ждут вас» everywhere. The header sheet said «Посты 3 · Решения (4) · Задачи (6)», /decisions
 * «Решения (1)», «Задачи (1)», «Шаг для вас 5», «Упоминания и назначения 3» and chips «Все 5 · Контент 4». Now: groups.ts —
 * Посты / Решения / Задачи / Назначения — for the sheet, the /decisions sections and chips, «Сегодня» and its parts line.
 */
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));

import { TodayFeed } from "@/components/today/today-feed";
import type { FeedCard } from "@/lib/decisions/today-feed";
import type { DecisionCardModel } from "@/lib/contracts";
import { feedGroupOf, groupChips, groupCounts, FEED_GROUP_ORDER } from "@/lib/decisions/groups";
import { groupTitle, waitingLine } from "@/lib/decisions/waiting-text";

const card = (id: string, kind: string): FeedCard => ({
  approvalId: id, chip: "content", entityHref: null, learns: false, revisable: false,
  model: { id, kind, type: "yesno", business: "polar", topic: "Контент", source: { kind: "ai" }, title: `Карточка ${id}`, effect: "—", undo: "—", risk: "warn", yesLabel: "Да" } as unknown as DecisionCardModel,
});
const dto = (cards: FeedCard[]) => ({ cards, counts: { all: cards.length, money: 0, clients: 0, content: 0, ads: 0, other: 0 }, safe: [] });

/** The client's case: 3 posts, the plan, the data «Сухой прогон», 5 steps for you, 3 assignments. */
const rows = [
  ...["p1", "p2", "p3"].map(() => ({ kind: "approval", approvalKind: "post.publish" })),
  { kind: "approval", approvalKind: "content.plan" },
  { kind: "approval", approvalKind: "data.retention" },
  ...Array.from({ length: 5 }, () => ({ kind: "ai_step" })),
  { kind: "mention" }, { kind: "assignment" }, { kind: "assignment" },
];
const groups = groupCounts(rows);

describe("one grouping", () => {
  it("every row has one group; mentions and assignments are «Назначения», not «Решения»; outbox is a task, a review a decision", () => {
    expect(groups).toEqual({ posts: 3, decisions: 1, tasks: 6, assignments: 3 });
    expect(feedGroupOf({ kind: "outbox" })).toBe("tasks");
    expect(feedGroupOf({ kind: "review" })).toBe("decisions");
    expect(feedGroupOf({ kind: "info" })).toBe("assignments");
    expect(FEED_GROUP_ORDER).toEqual(["posts", "decisions", "tasks", "assignments"]);
  });
  it("the words are the same in the sheet heading, the parts line and the chips", () => {
    expect(groupTitle("decisions", groups.decisions)).toBe("Решения (1)");
    expect(groupTitle("tasks", groups.tasks)).toBe("Ваши задачи (6)");
    expect(groupTitle("assignments", groups.assignments)).toBe("Назначения (3)");
    expect(waitingLine(13, groups)).toBe("Ждут вас: 13 — 3 поста, 1 решение, 6 ваших задач, 3 назначения");
    expect(groupChips(groups)).toEqual([{ value: "all", n: 13 }, { value: "posts", n: 3 }, { value: "decisions", n: 1 }, { value: "tasks", n: 6 }, { value: "assignments", n: 3 }]);
  });
  it("/decisions: the cards and the other rows are under ONE heading per group, the chips count all rows", () => {
    const cards = [card("p1", "post.publish"), card("p2", "post.publish"), card("p3", "post.publish"), card("plan", "content.plan"), card("d", "data.retention")];
    const h = renderToStaticMarkup(<TodayFeed feed={dto(cards)} canBatch={false} inList expandAll
      extras={{ tasks: { n: 5, node: <ul>steps</ul> }, assignments: { n: 3, node: <ul>mentions</ul> } }} />);
    expect(h).toContain("Посты ждут одобрения (3)");
    expect(h).toContain("Решения (1)");
    expect(h).toContain("Ваши задачи (6)");
    expect(h).toContain("Назначения (3)");
    expect(h).not.toMatch(/Шаг для вас|Упоминания и назначения/);
    expect(h).not.toMatch(/aria-pressed="(?:true|false)"[^>]*>Контент</);
    const chip = (l: string, n: number) => new RegExp(`aria-pressed="(?:true|false)"[^>]*>${l}<[^]*?${n}<`).test(h);
    expect(chip("Все", 13)).toBe(true);
    expect(chip("Ваши задачи", 6)).toBe(true);
  });
  it("«Сегодня»: headings take the «Ждут вас» numbers; rows that are not cards are a link per group", () => {
    const cards = [card("p1", "post.publish"), card("plan", "content.plan")];
    const h = renderToStaticMarkup(<TodayFeed feed={dto(cards)} canBatch={false} summary={{ total: 13, groups }} />);
    expect(h).toContain("3 поста, 1 решение, 6 ваших задач, 3 назначения");
    expect(h).toContain("Посты ждут одобрения (3)");
    expect(h).toContain("Ваши задачи (6)");
    expect(h).toContain("ещё 6 — в списке «Ждут вас»");
    expect(h).toContain("ещё 2 — в списке «Ждут вас»");
  });
});

describe("«Сегодня» order and the header number in the first paint", () => {
  it("the header «✓ N» has its number from the server (no «…»)", async () => {
    const { DecisionsQuick } = await import("@/app/(app)/decisions/_components/quick");
    const h = renderToStaticMarkup(<DecisionsQuick initialN={14} />);
    expect(h).toMatch(/<span class="num[^"]*">14<\/span>/);
    expect(h).not.toContain(">…<");
    const layout = (await import("node:fs")).readFileSync("src/app/(app)/layout.tsx", "utf8");
    expect(layout).toMatch(/waitingN=\{c\.decisions\}/);
  });
  it("«Ждут вас» comes before «Что создаём?»", async () => {
    const src = (await import("node:fs")).readFileSync("src/app/(app)/page.tsx", "utf8");
    const v2 = src.slice(src.indexOf("if (v2) {"), src.indexOf("const today = await ownerToday(biz, now, session);"));
    expect(v2.indexOf("<OwnerToday")).toBeGreaterThan(0);
    expect(v2.indexOf("<HomeComposer")).toBeGreaterThan(v2.indexOf("<OwnerToday"));
  });
});
