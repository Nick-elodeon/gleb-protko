/**
 * M3-7 components (static render, like meta-screen.test): «мало данных» → no «Подготовить решение» in the DOM; a stale card blocks with
 * the reason; the feed shows at most 5 active cards; RevertBar shows the reason when the object changed; BeforeAfter blocks > ±20 %.
 */
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { CardVM } from "@/lib/ads/actions/view";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, replace() {}, refresh() {} }), usePathname: () => "/marketing/assistant", useSearchParams: () => new URLSearchParams() }));
vi.mock("next/link", () => ({ default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => <a href={href} {...r}>{children}</a> }));

const { RecommendationCard } = await import("@/components/marketing/recommendation-card");
const { AssistantFeed, FEED_ACTIVE_MAX } = await import("@/components/marketing/assistant-feed");
const { RevertBar } = await import("@/components/marketing/revert-bar");
const { BeforeAfter } = await import("@/components/marketing/before-after");
const { checkBudgetEdit } = await import("@/lib/ads/actions/model");

const vm = (o: Partial<CardVM> = {}): CardVM => ({
  id: "c1", business: "polar", title: "Тратит без заявок", observation: "Потрачено 42 €, заявок 0.", explain: null, explainMode: null, ruleKey: "G2",
  facts: [{ label: "Потрачено", value: "42 €" }], action: "Выключить", risk: null, urgent: false, status: "active", sufficiency: "enough",
  blocker: null, kind: "pause", budget: null, approvalId: null, applied: null, verify: null, ...o,
});
const html = (el: React.ReactElement) => renderToStaticMarkup(el);

describe("RecommendationCard", () => {
  it("enough data, fresh, rights → «Подготовить решение» is there", () => {
    expect(html(<RecommendationCard c={vm()} canAct href="?open=c1" />)).toContain("Подготовить решение");
  });
  it("«мало данных» → the button is NOT in the DOM, the reason is shown", () => {
    const h = html(<RecommendationCard c={vm({ sufficiency: "preliminary", blocker: "Данных мало: применять рано." })} canAct href="?open=c1" />);
    expect(h).not.toContain("Подготовить решение");
    expect(h).toContain("Данных мало");
    expect(h).toContain("Мало данных");
  });
  it("a stale card blocks applying with its reason", () => {
    const h = html(<RecommendationCard c={vm({ blocker: "Карточка устарела: правила пересчитают её утром." })} canAct href="?open=c1" />);
    expect(h).not.toContain("Подготовить решение");
    expect(h).toContain("устарела");
  });
  it("no rights → no button", () => {
    expect(html(<RecommendationCard c={vm()} canAct={false} href="?open=c1" />)).not.toContain("Подготовить решение");
  });
  it("applied card: RevertBar + verdicts", () => {
    const h = html(<RecommendationCard c={vm({ status: "applied", applied: { actionId: "a1", at: "2026-11-12T12:07:00Z", by: "Глеб", revertBlocker: null }, verify: { d3: { verdict: "better", note: "" } } })} canAct href="?open=c1" />);
    expect(h).toContain("Вернуть как было");
    expect(h).toContain("Глеб");
    expect(h).toContain("Через 3 дн.:</span> Стало лучше");
  });
});

describe("RevertBar", () => {
  it("after a manual change in the cabinet the revert is blocked with an explanation", () => {
    const h = html(<RevertBar actionId="a1" at={null} by="Глеб" blocker="С тех пор объект менялся (в кабинете или другим решением). Откатить автоматически нельзя — откройте в кабинете." canAct />);
    expect(h).not.toContain("Вернуть как было</button>");
    expect(h).toContain("Откатить автоматически нельзя");
  });
});

describe("AssistantFeed", () => {
  it("at most 5 active cards, the rest is counted; «Отложенные» and «Архив» folded; ?open= shows one card in full", () => {
    const many = Array.from({ length: 7 }, (_, i) => vm({ id: `c${i}`, title: `Карточка ${i}` }));
    const h = html(<AssistantFeed active={many} snoozed={[vm({ id: "s", title: "Отложенная" })]} archive={[vm({ id: "z", title: "Старая", status: "applied" })]} canAct={() => true} hrefOf={(id) => `?open=${id}`} />);
    expect((h.match(/data-card=/g) ?? []).length).toBe(FEED_ACTIVE_MAX + 2);
    expect(h).toContain("Ещё 2 в очереди");
    expect(h).toContain("Отложенные (1)");
    const one = html(<AssistantFeed active={many} snoozed={[]} archive={[]} open="c6" canAct={() => true} hrefOf={(id) => `?open=${id}`} />);
    expect((one.match(/data-card=/g) ?? []).length).toBe(1);
    expect(one).toContain("Карточка 6");
  });
});

describe("BeforeAfter", () => {
  it("budget > ±20 % → hint and block; within → € a day and ≈ € a month", () => {
    expect(checkBudgetEdit(2000, 2600)).toMatchObject({ ok: false, min: 1600, max: 2400 });
    expect(checkBudgetEdit(2000, 2400).ok).toBe(true);
    const bad = html(<BeforeAfter rows={[["Бюджет в день", "20 € → 26 €"]]} budget={{ currentCents: 2000, valueCents: 2600 }} />);
    expect(bad).toContain('role="alert"');
    expect(bad).toContain("Не больше ±20 % за раз: от 16 € до 24 € в день.");
    const good = html(<BeforeAfter rows={[["Бюджет в день", "20 € → 24 €"]]} budget={{ currentCents: 2000, valueCents: 2400 }} />);
    expect(good).toContain("24 € в день, ≈ 720 € в месяц");
    expect(good).toContain("<strong>24 €</strong>");
  });
});
