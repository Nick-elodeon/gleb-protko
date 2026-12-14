/**
 * Round 7 (14.12): the live tester (as Gleb) rated round 6 8.5/10. Each block below is one item of his list:
 *  1 tasks named apart · 2 one «Когда выпустить?» window · 3 waiting posts on the calendar · 4 network badges by format · 5 one status word ·
 *  6/7 the post card before approval and its way back · 8 folded rows · 9 deleting data · 10 a past week · 12 photo days · 16 «Посты» first paint.
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));

import { t } from "@/i18n";
import type { ApprovalView } from "@/lib/approvals/views";
import type { CalendarEntry } from "@/lib/content/cal/types";

const src = (p: string) => readFileSync(p, "utf8");

describe("1 · tasks are named apart: the team's overdue tasks vs «Ваши задачи»", () => {
  it("the red menu number says what it counts (tooltip and screen reader)", async () => {
    const { badgeTitle, BADGE_LABEL } = await import("@/components/nav");
    expect(BADGE_LABEL.overdue).toBe("просроченных задач команды");
    expect(badgeTitle("overdue", "Задачи", 86)).toBe("Задачи: 86 — столько задач команды просрочено (все задачи, не только ваши)");
    expect(badgeTitle("overdue", "Задачи", 0)).toBe("Задачи");
    expect(badgeTitle("inbox", "Переписка", 4)).toBe("Переписка");
  });
  it("«Ждут вас» calls its group «Ваши задачи» everywhere (heading, chip, parts)", async () => {
    const { groupTitle, groupChipLabel, waitingLine } = await import("@/lib/decisions/waiting-text");
    expect(groupTitle("tasks", 6)).toBe("Ваши задачи (6)");
    expect(groupChipLabel("tasks")).toBe("Ваши задачи");
    expect(waitingLine(6, { posts: 0, decisions: 0, tasks: 6, assignments: 0 })).toBe("Ждут вас: 6 — 6 ваших задач");
    expect(t("today.burning.zadachaKomandyProsrochena", { overdueTasks: 86 })).toBe("86 задач команды просрочены");
  });
  it("15 · the sheet line is the breakdown, never the title again", async () => {
    const { sheetMeta } = await import("@/app/(app)/decisions/_components/quick");
    expect(sheetMeta(14, { posts: 3, decisions: 1, tasks: 7, assignments: 3 })).toBe("14 — 3 поста, 1 решение, 7 ваших задач, 3 назначения");
    expect(sheetMeta(null, null)).toBeUndefined();
    expect(sheetMeta(3, null)).toBeUndefined();
  });
});

describe("2 · ONE «Когда выпустить?» window for the carousel and the photo / story / Reels editor", () => {
  it("both open PublishWhenDialog; the old two windows are gone", () => {
    const carousel = src("src/app/(app)/content/posts/[id]/carousel-panel.tsx");
    const editor = src("src/app/(app)/content/posts/[id]/editor.tsx");
    expect(carousel).toMatch(/<PublishWhenDialog /);
    expect(editor).toMatch(/<PublishWhenDialog /);
    expect(carousel).not.toMatch(/function PublishDialog/);
    expect(editor).not.toMatch(/EditorWhen/);
    // the editor sends the ticked channels and the format with its approval, as the carousel does
    expect(editor).toMatch(/approve\(plan\.when!, channels, fmt\)/);
  });
  it("the blocks stand in one order: where → how (only if it can choose) → when → channels line → buttons", () => {
    const dlg = src("src/components/content/series/publish-when-dialog.tsx");
    const at = (needle: string) => { const i = dlg.indexOf(needle); expect(i, needle).toBeGreaterThan(-1); return i; };
    expect(at('t("content.pub.where")')).toBeLessThan(at("data?.formatChoice &&"));
    expect(at("data?.formatChoice &&")).toBeLessThan(at("<WhenPicker "));
    expect(at("<WhenPicker ")).toBeLessThan(at('data-testid="when-channels"'));
  });
  it("«Пост в ленте / Сторис» only where it means something (a carousel that is not 9:16)", async () => {
    const { formatChoiceFor } = await import("@/lib/content/publish/targets");
    expect(formatChoiceFor({ format: "carousel", carouselOptions: { format: "4:5" } })).toBe(true);
    expect(formatChoiceFor({ format: "carousel", carouselOptions: { format: "9:16" } })).toBe(false);
    expect(formatChoiceFor({ format: "story" })).toBe(false);
    expect(formatChoiceFor({ format: "post" })).toBe(false);
    expect(formatChoiceFor({ format: "reel" })).toBe(false);
  });
  it("the channels line comes from the ticked accounts (a manual one as a package)", async () => {
    const { pickedChannels } = await import("@/components/content/series/publish-when-dialog");
    const accounts = [
      { network: "instagram" as const, channel: "instagram", auto: true, handle: "@polar", note: null, checked: true },
      { network: "facebook" as const, channel: "manual:facebook", auto: false, handle: null, note: "аккаунт не подключён", checked: false },
    ];
    expect(pickedChannels(accounts, new Set(["instagram", "manual:facebook"]))).toEqual(["instagram", "manual:facebook"]);
    expect(pickedChannels(accounts, new Set(["instagram"]))).toEqual(["instagram"]);
  });
});

describe("3/4 · calendar: waiting posts get a card, network badges by format", () => {
  const brands = new Map([["polar", { slug: "polar", writable: true }]]);
  const from = new Date("2026-12-14T00:00:00Z"), to = new Date("2026-12-21T00:00:00Z");
  it("a post that waits for approval placed on its would-be time is a «Ждёт одобрения» card with a plan time", async () => {
    const { buildCalendarEntries } = await import("@/lib/content/cal/entries");
    const { entries } = buildCalendarEntries({
      posts: [{ id: "p1", business: "polar", format: "carousel", status: "ready", awaiting: true, scheduledAt: new Date("2026-12-15T16:00:00Z"), publishedAt: null, caption: "Зима", brief: "", cover: null, error: null, ideaId: "i1", canApprove: true, planTime: true }],
      ideas: [{ id: "i1", business: "polar", source: "plan", format: "carousel", status: "in_work", plannedAt: new Date("2026-12-15T16:00:00Z"), title: "Зима", hook: "", postId: "p1", details: {}, planRunId: "r1", ie: null }],
      deliveries: [],
    }, { from, to, brands });
    expect(entries).toHaveLength(1); // the idea is the post's card, never a second one
    expect(entries[0]!.status).toBe("review");
    expect(entries[0]!.planTime).toBe(true);
  });
  it("the chip says «план 18:00» for such a post and its time tip says it is a plan", async () => {
    const { planTimeOf } = await import("@/components/content/cal/calendar-chip");
    expect(planTimeOf({ kind: "material", status: "review", planTime: true })).toBe(true);
    expect(planTimeOf({ kind: "scheduled", status: "scheduled" })).toBe(false);
    expect(planTimeOf({ kind: "idea", status: "idea" })).toBe(true);
    expect(t("content.cal.chip.planTip")).toBe("Время из плана: пост ещё не запланирован");
    expect(t("content.cal.chip.atTip")).toBe("Время публикации");
  });
  it("«(всего 3)» is a link to those posts", async () => {
    const { SummaryLine, REVIEW_ALL_HREF } = await import("@/components/content/cal/summary-line");
    const html = renderToStaticMarkup(createElement(SummaryLine, { counts: { ideas: 0, materials: 0, posts: 0, gaps: 0, review: 0, scheduled: 0, published: 0, failed: 0, reviewAll: 3 } }));
    expect(REVIEW_ALL_HREF).toBe("/content/library?status=pending_approval");
    expect(html).toContain(`href="${REVIEW_ALL_HREF}"`);
    expect(html).toContain("всего 3");
  });
  it("4 · a story / Reels idea never shows Threads; a Threads text shows only Threads", async () => {
    const { networksForFormat, buildCalendarEntries } = await import("@/lib/content/cal/entries");
    expect(networksForFormat("story", ["instagram", "facebook", "threads"])).toEqual(["instagram", "facebook"]);
    expect(networksForFormat("reel", ["instagram", "threads"])).toEqual(["instagram"]);
    expect(networksForFormat("threads", ["instagram", "threads"])).toEqual(["threads"]);
    const ie = { channels: [{ network: "instagram" }, { network: "facebook" }, { network: "threads" }] } as never;
    const { entries } = buildCalendarEntries({ posts: [], deliveries: [], ideas: [
      { id: "s1", business: "polar", source: "plan", format: "story", status: "planned", plannedAt: new Date("2026-12-16T09:00:00Z"), title: "Сторис", hook: "", postId: null, details: { timeSet: true }, planRunId: null, ie },
    ] }, { from, to, brands });
    expect(entries[0]!.networks).toEqual(["instagram", "facebook"]);
  });
});

describe("5 · one status word for a post that waits for approval", () => {
  it("a ready post with an open card is «pending_approval» → «Ждёт одобрения» on «Сегодня» too", async () => {
    const { shownPostStatus } = await import("@/lib/content/awaiting-approval");
    expect(shownPostStatus("ready", true)).toBe("pending_approval");
    expect(shownPostStatus("ready", false)).toBe("ready");
    expect(shownPostStatus("scheduled", true)).toBe("scheduled");
    expect(t("content.home.statusReview")).toBe("Ждёт одобрения");
    expect(src("src/lib/content/home-overview.ts")).toMatch(/status: shownPostStatus\(p\.status, cards\.has\(p\.id\)\)/);
    expect(src("src/lib/content/d/library.ts")).toMatch(/const withCard = shownPostStatus;/);
  });
  it("«0 — столько же, сколько на прошлой неделе»", () => {
    expect(t("content.home.sameAsPrev")).toBe("столько же, сколько на прошлой неделе");
  });
});

const postView = (payload: Record<string, unknown>) => ({
  id: "a1", kind: "post.publish", kindLabel: "Пост", group: "content", primary: "", title: "Опубликовать «Зима»", summary: "", why: "",
  business: "polar", risk: "low", status: "pending", reversible: false, amountCents: null, checks: [], preview: { manual: false, networks: ["instagram", "facebook"], text: "Зима" },
  payload, editable: [], entity: { type: "post", id: "11111111-1111-1111-1111-111111111111", label: "Пост", href: "/content/posts/11111111-1111-1111-1111-111111111111" },
  requestedBy: null, requestedByName: null, assigneeName: null, createdAt: "2026-12-14T08:00:00.000Z", expiresAt: null, snoozedUntil: null, undoUntil: null, batchKey: null,
  decidedAt: null, decidedByName: null, decidedVia: null, comment: null, rejectReason: null, closedReason: null, executedAt: null, execError: null,
  stale: false, green: true, notGreenReason: null, canDecide: true, mine: false, effect: "publish", source: { kind: "rule", name: null }, exec: null, shadow: false, proposalId: null,
}) as unknown as ApprovalView;
const caps = { adsWrite: false, messageChannel: false, instagram: { polar: true, homestory: false } };

describe("6/7 · the post card before approval; «Одобрить и запланировать» comes back to the list", () => {
  it("says when the post would go and no «Отменить можно до …» before a time is chosen", async () => {
    const { toCardModel } = await import("@/lib/decisions/card-model");
    const m = toCardModel(postView({ when: "slot" }), { now: new Date("2026-12-14T10:00:00Z"), caps, slotAt: new Date("2026-12-15T16:00:00Z") });
    expect(m.effect).toBe("Выйдет в ближайшее свободное время: вт 15 дек, 18:00 (можно изменить). Куда: Instagram + Facebook.");
    expect(m.undo).toBe("");
    expect(`${m.effect} ${m.undo}`).not.toMatch(/Отменить можно/);
  });
  it("a post with its own time says that time", async () => {
    const { toCardModel } = await import("@/lib/decisions/card-model");
    const m = toCardModel(postView({ when: "2026-12-17T07:00:00.000Z" }), { now: new Date("2026-12-14T10:00:00Z"), caps });
    expect(m.effect).toBe("Выйдет: чт 17 дек, 09:00 (можно изменить). Куда: Instagram + Facebook.");
  });
  it("7 · from /decisions the window returns to /decisions; from «Сегодня» to «/»", async () => {
    const { toCardModel } = await import("@/lib/decisions/card-model");
    const now = new Date("2026-12-14T10:00:00Z");
    expect(toCardModel(postView({ when: "slot" }), { now, caps, returnTo: "/decisions" }).yesHref).toBe("/content/posts/11111111-1111-1111-1111-111111111111?approve=1&returnTo=%2Fdecisions");
    expect(toCardModel(postView({ when: "slot" }), { now, caps }).yesHref).toBe("/content/posts/11111111-1111-1111-1111-111111111111?approve=1&returnTo=%2F");
    expect(toCardModel(postView({ when: "slot" }), { now, caps, returnTo: "//evil.example" }).yesHref).toMatch(/returnTo=%2F$/);
    expect(src("src/app/(app)/decisions/page.tsx")).toMatch(/buildTodayFeed\(session, \{[^}]*returnTo: "\/decisions"/);
  });
});

describe("8 · identical rows folded, an assignment of a listed task not repeated", () => {
  const step = (id: string, title: string, due?: string): import("@/lib/decisions/fold").Foldable => ({ id, kind: "ai_step", title, ...(due ? { dueAt: new Date(due), overdue: new Date(due) < new Date("2026-12-14T10:00:00Z") } : {}) });
  it("«Разобрать рекламу вручную» ×3 is one row with count 3", async () => {
    const { foldFeed } = await import("@/lib/decisions/fold");
    const out = foldFeed([step("a", "Разобрать рекламу вручную"), step("b", "Разобрать рекламу вручную."), step("c", "разобрать рекламу вручную"), step("d", "Сделать слайды карусели без ИИ")]);
    expect(out.map((i) => i.id)).toEqual(["a", "d"]);
    expect(out[0]!.count).toBe(3);
    expect(out[0]!.folded).toEqual(["b", "c"]);
    expect(out[1]!.count).toBeUndefined();
  });
  it("an assignment with the same words as a task is not listed again under «Назначения» (and adds no count)", async () => {
    const { foldFeed } = await import("@/lib/decisions/fold");
    const note: import("@/lib/decisions/fold").Foldable = { id: "n1", kind: "assignment", title: "Сделать слайды карусели без ИИ", dueAt: new Date("2026-12-03T08:00:00Z"), overdue: true };
    const a = foldFeed([step("s1", "Сделать слайды карусели без ИИ"), step("s2", "Сделать слайды карусели без ИИ"), note]);
    expect(a.map((i) => i.id)).toEqual(["s1"]);
    expect(a[0]!.count).toBe(2);
    expect(a[0]!.overdue).toBe(true); // the task is shown as overdue since the assignment's due day
    // the other order (an overdue assignment sorted first) folds the same way
    const b = foldFeed([note, step("s1", "Сделать слайды карусели без ИИ")]);
    expect(b.map((i) => i.id)).toEqual(["s1"]);
  });
  it("approvals and «Отправить вручную» are never folded", async () => {
    const { foldFeed } = await import("@/lib/decisions/fold");
    const out = foldFeed([{ id: "o1", kind: "outbox", title: "Ответить" }, { id: "o2", kind: "outbox", title: "Ответить" }, { id: "x1", kind: "approval", title: "Пост", approval: { kind: "post.publish" } }, { id: "x2", kind: "approval", title: "Пост", approval: { kind: "post.publish" } }]);
    expect(out).toHaveLength(4);
  });
  it("the row shows «×3» and «просрочено с 3 дек»", async () => {
    const { RowMarks } = await import("@/app/(app)/decisions/_components/items");
    const html = renderToStaticMarkup(createElement(RowMarks, { count: 3, overdue: true, dueAt: "2026-12-03T08:00:00.000Z" }));
    expect(html).toContain("×3");
    expect(html).toContain("просрочено с 3 дек");
    expect(renderToStaticMarkup(createElement(RowMarks, { count: 1 }))).toBe("");
  });
});

describe("9 · «Удалить старые данные» is never a dark one-click button", () => {
  it("irreversible in the words; «Да» is secondary and asks first", async () => {
    const { verbsFor } = await import("@/lib/approvals/verbs");
    const v = verbsFor("data.retention");
    expect(v.irreversible).toBe(true);
    expect(v.undo).toBe("Вернуть нельзя.");
    const { cardActions, DecisionCard } = await import("@/components/ui/decision-card");
    const model = { id: "d1", kind: "data.retention", type: "yesno", business: "all", topic: "Данные", source: { kind: "rule" }, title: "К удалению 72 записи", effect: "Старые данные будут удалены.", undo: "Вернуть нельзя.", risk: "bad", yesLabel: "Удалить старые данные" } as never;
    expect(cardActions(model).find((a) => a.id === "yes")!.kind).toBe("ghost");
    const html = renderToStaticMarkup(createElement(DecisionCard, { model }));
    expect(html).not.toMatch(/class="btn-primary[^"]*"[^>]*>Удалить старые данные/);
    expect(html).toContain("Удалить старые данные");
  });
  it("the full card asks in a dialog that says «Вернуть нельзя»", () => {
    const card = src("src/components/approvals/approval-card.tsx");
    expect(card).toMatch(/const destructive = a\.kind\.startsWith\("data\."\)/);
    expect(card).toMatch(/<ConfirmDialog open=\{sureOpen\}[\s\S]*?danger focusCancel/);
    expect(card).toMatch(/decisions\.common\.vernutNelzya/);
  });
});

describe("10 · a past week proposes nothing", () => {
  it("no main «Предложить идеи на неделю» on a week that is over (plan and calendar)", async () => {
    const { calendarPrimary } = await import("@/lib/content/ui/primary");
    const { proposalsPrimary } = await import("@/lib/content/plan-proposals-view");
    const base = { shown: 0, canDecide: true, canWrite: true, building: false, past: false };
    expect(proposalsPrimary(base)).toBe("propose");
    expect(proposalsPrimary({ ...base, past: true })).toBeNull();
    expect(calendarPrimary({ empty: true, canWrite: true, filtered: false })).toBe("propose");
    expect(calendarPrimary({ empty: true, canWrite: true, filtered: false, past: true })).toBeNull();
    // round 8: the calendar says it; the proposals block of a past period with nothing waiting is not drawn at all
    expect(t("content.cal.empty.past")).toBe("Неделя прошла");
    // round 8: the proposals block says the days are over and proposes nothing for them
    expect(src("src/app/(app)/content/plan/proposals-block.tsx")).toMatch(/const past = period\.to < today;/);
  });
});

describe("11 · «Что сделать» in the words of the format", () => {
  it("a carousel speaks of the first slide, a Reels of the first seconds", () => {
    expect(t("content.realise.plain.carousel")).toContain("на первом слайде");
    expect(t("content.realise.plain.carousel")).not.toContain("секунд");
    expect(t("content.realise.plain.reel")).toContain("в первых секундах");
  });
});

describe("12 · photo days: the same date in «Новый пост» and «Фото и видео»", () => {
  it("a photo is listed under its capture date, else its upload date", async () => {
    const { toMaterialPhoto, photoDateOf } = await import("@/lib/pool/business-photos");
    const created = new Date("2026-12-10T12:00:00Z"), captured = new Date("2026-12-02T09:00:00Z");
    expect(photoDateOf({ capturedAt: captured, createdAt: created })).toBe(captured);
    expect(photoDateOf({ capturedAt: null, createdAt: created })).toBe(created);
    const p = toMaterialPhoto({ m: { id: "m1", createdAt: created, capturedAt: captured, description: null, title: null }, a: { id: "a1", description: null, originalName: null } } as never);
    expect(p.at).toBe(captured.toISOString());
    expect(src("src/components/content/material-photo-grid.tsx")).toMatch(/at=\{\(p\) => p\.at \?\? p\.createdAt\}/);
    // the pool's default date is the same rule
    expect(src("src/lib/pool/query.ts")).toMatch(/coalesce\(\$\{M\.capturedAt\}, \$\{M\.createdAt\}\)/);
    expect(src("src/lib/pool/business-photos.ts")).toMatch(/coalesce\(\$\{M\.capturedAt\}, \$\{M\.createdAt\}\)/);
  });
});

describe("16 · «Посты»: the filter counts in the first paint", () => {
  it("the page renders the first answer on the server with the same query the view sends", async () => {
    const { firstLibraryQuery } = await import("@/app/(app)/content/library/first-query");
    expect(firstLibraryQuery({ status: "pending_approval", fav: "1" }, "polar").toString()).toBe("status=pending_approval&business=polar&favorite=1&limit=48");
    expect(firstLibraryQuery({}, "all").toString()).toBe("limit=48");
    const page = src("src/app/(app)/content/library/page.tsx");
    expect(page).toMatch(/libraryResponse\(s, firstLibraryQuery\(/);
    expect(page).toMatch(/initial=\{/);
  });
  it("the view starts with that answer: counts are in the server HTML", async () => {
    const { LibraryView } = await import("@/app/(app)/content/library/library-view");
    const initial = { items: [], total: 4, counts: { pending_approval: 3, published: 1 }, tags: [] };
    const html = renderToStaticMarkup(createElement(LibraryView, { businesses: ["polar"], writable: ["polar"], scope: "polar", initial } as never));
    expect(html).toMatch(/>4</);
    expect(html).toMatch(/>3</);
  });
});

describe("17 · «Открыть в Ленте Threads» in the plan's Threads window and the calendar panel", () => {
  it("one link everywhere", async () => {
    const { threadsHref } = await import("@/lib/content/threads-href");
    expect(threadsHref("2026-12-14")).toBe("/content/threads?w=2026-12-14");
    expect(src("src/app/(app)/content/plan/idea-dialog.tsx")).toMatch(/href=\{threadsHref\(date\)\}/);
    expect(src("src/components/content/cal/entry-card.tsx")).toMatch(/threadsHref\(entry\.threads\?\.week \?\? day\)/);
  });
  it("14 · the «⋯» menu never covers its own row", async () => {
    const { menuPlace } = await import("@/components/content/cal/entry-menu");
    // the button in the middle of a short window, a tall menu: it opens to the larger side and scrolls, it is not pushed over the button
    const anchor = { top: 300, bottom: 340, right: 500 };
    const p = menuPlace(anchor, { width: 240, height: 500 }, { width: 1200, height: 700 });
    expect(p.top).toBeGreaterThanOrEqual(anchor.bottom);
    expect(p.maxHeight).toBeLessThanOrEqual(700 - 8 - (anchor.bottom + 4));
    const up = menuPlace({ top: 500, bottom: 540, right: 500 }, { width: 240, height: 600 }, { width: 1200, height: 700 });
    expect(up.top + (up.maxHeight ?? 600)).toBeLessThanOrEqual(500);
  });
});

export type { CalendarEntry };
