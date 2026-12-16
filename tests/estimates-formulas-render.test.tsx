/** «Правила расчёта» on screen: the assistant's method card (было → стало, this estimate, the impact with «эталон изменится», the three buttons) and the page. */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }), usePathname: () => "/orders/estimates/rules", useSearchParams: () => new URLSearchParams() }));

import { ProposalCard } from "@/components/estimates/assistant";
import { RulesScreen, checkTyped } from "@/components/estimates/rules";
import { SLOTS } from "@/lib/estimates/formulas/registry";
import { wordsFormula } from "@/lib/estimates/formulas/display";
import type { AssistantProposal } from "@/lib/estimates/assistant-types";

const method: AssistantProposal = {
  id: "p1", summary: "Крючков на полотно на 2 больше", changes: [], totalBefore: 100000, totalAfter: 100024, rule: null, questions: [], rev: 1, status: "proposed", at: "", note: null, kind: "method",
  method: {
    key: "curtain.hooks", text: "x", formulaBefore: "полотна × округлить_вверх(ширина ÷ полотна × крючков на метр)", formulaAfter: "полотна × (округлить_вверх(ширина ÷ полотна × крючков на метр) + 2)",
    was: "15 на метр", now: "плюс 2 на полотно", why: "не хватает", here: { before: 100000, after: 100024, changes: [{ where: "Logs 1 · Virtuve", field: "Furnitūra", before: "52", after: "56" }] },
    impact: { checked: 22, golden: 18, goldenChanged: 1, failed: 0, changed: [
      { id: "a", number: 431, title: "Ramona", golden: true, before: 200000, after: 200024, handTotal: 199000 },
      { id: "b", number: 440, title: "Jānis", golden: false, before: 50000, after: 50012, handTotal: 50000 },
    ] },
  },
};

describe("method card and the rules page", () => {
  it("method: formula before → after, this estimate, impact (golden amber «эталон изменится»), «Отмена» / «Только эта смета» / «Применить для всех новых смет»", () => {
    const html = renderToStaticMarkup(<ProposalCard p={method} busy={false} remember={false} onRemember={() => {}} onApply={() => {}} onDismiss={() => {}} canRules />);
    for (const s of ["Способ расчёта", "Крючки (шт., на одно окно)", "Было:", "Станет:", "+ 2)", "На этой смете:", "Проверено смет: 22 (эталонов 18). Изменится итог: 2.", "эталонов изменится: 1", "эталон изменится", "№431", "Отмена", "Только эта смета", "Применить для всех новых смет"]) expect(html, s).toContain(s);
    expect(html).toContain('data-golden="1"');
    expect(html).not.toContain(">Применить<");
    const reader = renderToStaticMarkup(<ProposalCard p={method} busy={false} remember={false} onRemember={() => {}} onApply={() => {}} onDismiss={() => {}} />);
    expect(reader).not.toContain("Применить для всех новых смет");
    expect(reader).toContain("Только эта смета");
  });
  it("cannot: «Ждёт доработки», the owner is told", () => {
    const html = renderToStaticMarkup(<ProposalCard p={{ ...method, kind: "cannot", method: null, queued: { id: "q", text: "раппорт" } }} busy={false} remember={false} onRemember={() => {}} onApply={() => {}} onDismiss={() => {}} />);
    expect(html).toContain("Ждёт доработки");
    expect(html).toContain("раппорт");
  });
  it("the page: groups, every formula in words, version 1 «как считала программа», «Изменить» only for owner / estimator; tabs", () => {
    const slots = SLOTS.map((s) => ({ key: s.key, group: s.group, unit: s.unit, words: s.words.map((w) => ({ key: w, ru: w, lv: w })), seed: s.seed,
      current: { version: 1, text: s.seed, words: wordsFormula(s.seed), note: "", source: "seed" as const, fromVersion: null, who: "", at: null, estimateNumber: null }, history: [] }));
    const html = renderToStaticMarkup(<RulesScreen initialSlots={slots} initialRequests={[]} golden={[]} canEdit />);
    for (const s of ["Шторы, тюль, бархат", "Римские шторы", "Цена поставщика", "Число отрезов при крое по высоте", "ширина рулона", "версия 1 — как считала программа", "Изменить", "Ждёт доработки", "Эталоны (0)"]) expect(html, s).toContain(s);
    expect(renderToStaticMarkup(<RulesScreen initialSlots={slots} initialRequests={[]} golden={[]} canEdit={false} />)).not.toContain(">Изменить<");
  });
  it("the editor's live check: the value on the example, a word this rule has no value for, a typo", () => {
    expect(checkTyped("curtain.hooks", "=полотна × (округлить_вверх(ширина ÷ полотна × крючков на метр) + 2)")).toEqual({ ok: true, value: 40 });
    expect(checkTyped("curtain.hooks", "отрезы × 2")).toMatchObject({ ok: false, error: "Здесь нет значения для: отрезы." });
    expect(checkTyped("curtain.hooks", "полотна × крючкков")).toMatchObject({ ok: false });
  });
});
