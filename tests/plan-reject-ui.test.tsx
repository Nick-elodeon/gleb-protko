/**
 * Incident 14.12 (UI): «Отклонить» only opens a confirmation (focus on «Отмена»), it sits away from the main button, and the rejected
 * plan offers «Вернуть план». Round 8: the waiting plan is the block «Предложения ИИ» under the calendar (server data in the first paint).
 */
import { describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }), usePathname: () => "/content/plan", useSearchParams: () => new URLSearchParams("pl=list") }));

import { withLocale } from "@/i18n/server";
import { PlanRejectedBanner, planRejectText } from "@/app/(app)/content/plan/plan-waiting";
import { ProposalsBlock, type ProposalsData } from "@/app/(app)/content/plan/proposals-block";
import { ConfirmDialog } from "@/components/ui/confirm";
import type { IdeaView } from "@/lib/content/d/ideas";

type El = ReactElement<Record<string, unknown> & { children?: ReactNode }>;
/** Every element of a tree (host and component elements; component bodies are not run). */
function walk(node: ReactNode, out: El[] = [], parents: El[] = [], par = new Map<El, El | null>()): El[] {
  if (Array.isArray(node)) { for (const n of node) walk(n, out, parents, par); return out; }
  if (!isValidElement(node)) return out;
  const el = node as El;
  out.push(el); par.set(el, parents[parents.length - 1] ?? null);
  for (const v of Object.values(el.props)) if (isValidElement(v) || Array.isArray(v)) walk(v as ReactNode, out, [...parents, el], par);
  return out;
}
const byTestId = (els: El[], id: string) => els.find((e) => e.props["data-testid"] === id);

const RUN = "11111111-1111-4111-8111-111111111111";
const idea = (n: number, date = "2026-12-15"): IdeaView => ({ id: `0000000${n}-1111-4111-8111-111111111111`, title: `Идея ${n}`, format: "carousel", pillar: "education", rubric: null, status: "new", business: "homestory", date, time: "10:00", hook: "Первая фраза", cta: "", postId: null, planRunId: RUN, source: "plan", labItemId: null, reason: null } as IdeaView);
const data = (p: Partial<ProposalsData> = {}): ProposalsData => ({ runs: [{ runId: RUN, businesses: ["homestory"], from: "2026-12-14", days: 7, trial: false, remainingWeeks: 0, approvalId: "22222222-2222-4222-8222-222222222222", approvalStatus: "pending", perBusiness: [{ business: "homestory", mode: "ai" }] }], ideas: [idea(1), idea(2)], open: null, rejected: null, ...p });
const calls: string[] = [];
const props = (d: ProposalsData) => ({
  data: d, period: { from: "2026-12-14", to: "2026-12-20", brand: "all" }, brands: ["homestory"], today: "2026-12-14", canWrite: true, canDecide: true, busy: null,
  onOpen: () => calls.push("open"), onTake: () => calls.push("take"), onDrop: () => calls.push("drop"), onTakeAll: () => calls.push("all"), onAskReject: () => calls.push("ask"), onRestore: () => calls.push("restore"), onShowWeek: () => calls.push("show"),
});
const block = (d: ProposalsData) => withLocale("ru", () => renderToStaticMarkup(<ProposalsBlock {...props(d)} />));

describe("the waiting plan is in the first paint (the block under the calendar)", () => {
  it("proposals read with the page are in the server HTML", () => {
    const html = block(data());
    expect(html).toContain('data-testid="plan-proposals"');
    expect(html).toContain("Предложения ИИ на неделю");
    expect(html).toContain("2 предложения");
    expect(html).toContain('data-testid="plan-reject"');
  });
  it("a rejected plan shows «План на … отклонён · Вернуть план» in the block", () => {
    const html = block(data({ ideas: [], runs: [], rejected: { runId: "r1", businesses: ["homestory"], from: "2026-12-14", to: "2026-12-20", ideas: 13 } }));
    expect(html).toContain('data-testid="plan-rejected"');
    expect(html).toContain("отклонён");
    expect(html).toContain("Вернуть план");
    expect(html).toContain("13 идей");
  });
});

describe("«Отклонить все…» asks first", () => {
  const els = walk(withLocale("ru", () => ProposalsBlock(props(data()))));
  it("the reject button only opens the confirmation, it never decides", () => {
    const btn = byTestId(els, "plan-reject")!;
    expect(btn).toBeDefined();
    calls.length = 0;
    (btn.props.onClick as () => void)();
    expect(calls).toEqual(["ask"]);
  });
  it("it is quiet and in another row than «Взять все»", () => {
    const reject = byTestId(els, "plan-reject")!, all = byTestId(els, "plan-take-all")!;
    expect(String(reject.props.className)).toContain("btn-quiet");
    expect(String(all.props.className)).toContain("btn-primary");
    const rowOf = (target: El) => els.find((e) => Array.isArray(e.props.children) ? (e.props.children as unknown[]).includes(target) : e.props.children === target);
    expect(rowOf(reject)).not.toBe(rowOf(all));
  });
  it("the confirmation text names the week and the number of ideas", () => {
    const x = withLocale("ru", () => planRejectText({ from: "14 дек", to: "20 дек", n: 13 }));
    expect(x.title).toBe("Отклонить план на 14 дек — 20 дек?");
    expect(x.description).toBe("Уберём 13 идей недели. Вернуть можно кнопкой «Вернуть план».");
    expect(withLocale("lv", () => planRejectText({ from: "14.12", to: "20.12", n: 13 })).description).not.toMatch(/[А-Яа-яЁё]/);
  });
  it("the dialog: «Отмена» has the focus, «Отклонить» is the danger button and only it confirms", () => {
    const done: string[] = [];
    const dlg = ConfirmDialog({ open: true, danger: true, focusCancel: true, title: "t", confirmLabel: "Отклонить", cancelLabel: "Отмена", onClose: () => done.push("close"), onConfirm: () => { done.push("reject"); } }) as El;
    const footer = walk(dlg.props.footer as ReactNode);
    const cancel = byTestId(footer, "confirm-cancel")!, ok = byTestId(footer, "confirm-ok")!;
    expect(cancel.props["data-autofocus"]).toBe("");
    expect(String(ok.props.className)).toContain("bg-bad");
    (cancel.props.onClick as () => void)();
    expect(done).toEqual(["close"]);
    (ok.props.onClick as () => void)();
    expect(done).toEqual(["close", "reject"]);
  });
  it("the rejected banner's «Вернуть план» restores", () => {
    const got: string[] = [];
    const els2 = walk(PlanRejectedBanner({ from: "14 дек", to: "20 дек", n: 13, canRestore: true, busy: false, onRestore: () => got.push("restore") }));
    (byTestId(els2, "plan-restore")!.props.onClick as () => void)();
    expect(got).toEqual(["restore"]);
    expect(byTestId(walk(PlanRejectedBanner({ from: "a", to: "b", n: 1, canRestore: false, busy: false, onRestore: () => {} })), "plan-restore")).toBeUndefined();
  });
});
