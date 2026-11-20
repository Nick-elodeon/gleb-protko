import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement, ReactNode } from "react";

// Состояние хуков не нужно: проверяем разметку и то, что кнопки зовут обработчики.
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), useState: (v: unknown) => [v, () => undefined] }));

import { DecisionCard, cardActions } from "@/components/ui/decision-card";
import type { DecisionCardModel } from "@/lib/contracts";

const base: DecisionCardModel = {
  id: "a1", kind: "post.publish", type: "yesno", business: "polar", topic: "Контент", source: { kind: "ai" },
  title: "Опубликовать «Лето» в Instagram завтра 12:00", effect: "Пост выйдет завтра в 12:00.", undo: "Отменить можно до выхода.", risk: "warn", yesLabel: "Опубликовать",
};
const rev = { n: 2, was: { title: "Старый", text: "Холодная вода — это страшно" }, now: { title: "Новый", text: "Холод бодрит" }, comment: "Без страшилок", changes: "Убрали «страшно»" };

type Node = ReactElement<{ children?: ReactNode; onClick?: () => void; href?: string }>;
/** Раскрывает функциональные компоненты и собирает все элементы дерева. */
function walk(n: ReactNode, out: Node[] = []): Node[] {
  if (Array.isArray(n)) { n.forEach((c) => walk(c, out)); return out; }
  if (!n || typeof n !== "object" || !("props" in n)) return out;
  const el = n as Node;
  out.push(el);
  if (typeof el.type === "function") walk((el.type as (p: unknown) => ReactNode)(el.props), out);
  else walk(el.props.children, out);
  return out;
}
const text = (n: ReactNode): string => Array.isArray(n) ? n.map(text).join("") : typeof n === "string" || typeof n === "number" ? String(n) : n && typeof n === "object" && "props" in n ? text((n as Node).props.children) : "";
const root = (m: DecisionCardModel, extra: Record<string, unknown> = {}) => (DecisionCard as unknown as (p: unknown) => ReactNode)({ model: m, ...extra });

describe("общая карточка решения показывает версию, правило и «Другой формат»", () => {
  it("версия 2: «Было / Стало», номер версии из 5 и комментарий владельца", () => {
    const html = renderToStaticMarkup(<DecisionCard model={{ ...base, revision: rev }} />);
    expect(html).toContain("Версия 2 из 5");
    expect(html).toContain("Было");
    expect(html).toContain("Холодная вода — это страшно");
    expect(html).toContain("Стало");
    expect(html).toContain("Холод бодрит");
    expect(html).toContain("Без страшилок");
  });

  it("после решения версия не показывается (карточка уже в состоянии выполнения)", () => {
    const html = renderToStaticMarkup(<DecisionCard model={{ ...base, revision: rev, exec: { state: "done" } }} />);
    expect(html).not.toContain("Было");
  });

  it("правило: вопрос с кавычками, «Да» включает, «Нет» убирает", () => {
    const onRule = vi.fn();
    const m = { ...base, ruleOffer: { lessonId: "l-1", text: "Не называть цены в постах" } };
    expect(renderToStaticMarkup(<DecisionCard model={m} onRule={onRule} />)).toContain("Запомнить как правило: «Не называть цены в постах»?");
    const rule = walk(root(m, { onRule })).find((e) => (e.props as Record<string, unknown>)["data-rule-offer"] !== undefined)!;
    const inside = walk(rule).filter((e) => e.type === "button");
    inside.find((b) => text(b.props.children) === "Да")!.props.onClick!();
    inside.find((b) => text(b.props.children) === "Нет")!.props.onClick!();
    expect(onRule.mock.calls).toEqual([["l-1", true], ["l-1", false]]);
  });

  it("без обработчика или после решения вопроса о правиле нет", () => {
    const m = { ...base, ruleOffer: { lessonId: "l-1", text: "Не называть цены" } };
    expect(renderToStaticMarkup(<DecisionCard model={m} />)).not.toContain("Запомнить как правило");
    expect(renderToStaticMarkup(<DecisionCard model={{ ...m, exec: { state: "done" } }} onRule={vi.fn()} />)).not.toContain("Запомнить как правило");
  });

  it("«Другой формат» ведёт в студию с теми же фото (ссылка, не пустая кнопка)", () => {
    const m = { ...base, altLabel: "Другой формат", altHref: "/content/studio?proposal=p-1" };
    expect(cardActions(m).find((a) => a.id === "other_format")).toMatchObject({ label: "Другой формат", href: "/content/studio?proposal=p-1" });
    expect(renderToStaticMarkup(<DecisionCard model={m} />)).toContain('href="/content/studio?proposal=p-1"');
  });
});
