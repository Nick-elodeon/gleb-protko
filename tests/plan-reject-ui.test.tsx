/**
 * Incident 14.12 (UI): the plan banner is in the first paint (server data, or a placeholder of fixed height), «Отклонить» only opens a
 * confirmation (focus on «Отмена»), it sits away from «Одобрить план», and the rejected plan offers «Вернуть план».
 */
import { describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }), usePathname: () => "/content/plan", useSearchParams: () => new URLSearchParams("pl=list") }));

import { withLocale } from "@/i18n/server";
import { PlanWaitingCard, PlanRejectedBanner, planRejectText } from "@/app/(app)/content/plan/plan-waiting";
import { PlanBoard, type Run } from "@/app/(app)/content/plan/plan-board";
import { ConfirmDialog } from "@/components/ui/confirm";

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

const run = (status = "done", approval: string | null = "pending"): Run => ({
  run: { id: "11111111-1111-4111-8111-111111111111", status, businesses: ["homestory"], params: { from: "2026-12-14", days: 7, weeks: 1, trial: false, remainingWeeks: 0 }, result: { perBusiness: { homestory: { mode: "ai", ideaIds: [] } } }, error: null },
  ideas: [], approvalId: "22222222-2222-4222-8222-222222222222", approvalStatus: approval,
});
const board = (p: Partial<Parameters<typeof PlanBoard>[0]>) => withLocale("ru", () => renderToStaticMarkup(
  <PlanBoard initialIdeas={[]} businesses={["homestory"]} scope="homestory" today="2026-12-14" aiReady canWrite canApprove {...p} />,
));

describe("plan banner in the first paint", () => {
  it("a waiting plan read with the page is in the server HTML (no late banner)", () => {
    const html = board({ initialRun: run(), initialReadiness: {} });
    expect(html).toContain('data-testid="plan-waiting"');
    expect(html).toContain("План ждёт одобрения");
    expect(html).toContain('data-testid="plan-reject"');
    expect(html).not.toContain("plan-banner-placeholder");
  });
  it("an unknown run keeps the banner's place (fixed-height placeholder); no run — nothing", () => {
    expect(board({ initialRun: undefined })).toContain('data-testid="plan-banner-placeholder"');
    const none = board({ initialRun: null });
    expect(none).not.toContain("plan-banner-placeholder");
    expect(none).not.toContain('data-testid="plan-waiting"');
  });
  it("a rejected plan shows «План на … отклонён · Вернуть план» with the page", () => {
    const html = board({ initialRun: null, initialRejected: { runId: "r1", businesses: ["homestory"], from: "2026-12-14", to: "2026-12-20", ideas: 13 } });
    expect(html).toContain('data-testid="plan-rejected"');
    expect(html).toContain("отклонён");
    expect(html).toContain("Вернуть план");
    expect(html).toContain("13 идей");
  });
});

describe("«Отклонить» asks first", () => {
  const calls: string[] = [];
  const card = PlanWaitingCard({ title: "План ждёт одобрения", canApprove: true, approvePrimary: true, busy: false, decisionsHref: "/decisions", note: "после", onApprove: () => calls.push("approve"), onAskReject: () => calls.push("ask") });
  const els = walk(card);
  it("the reject button only opens the confirmation, it never decides", () => {
    const btn = byTestId(els, "plan-reject")!;
    expect(btn).toBeDefined();
    (btn.props.onClick as () => void)();
    expect(calls).toEqual(["ask"]);
  });
  it("it is quiet and in another row than «Одобрить план»", () => {
    const reject = byTestId(els, "plan-reject")!, approve = byTestId(els, "plan-approve")!;
    expect(String(reject.props.className)).toContain("btn-quiet");
    expect(String(approve.props.className)).toContain("btn-primary");
    const rowOf = (target: El) => els.find((e) => Array.isArray(e.props.children) ? (e.props.children as unknown[]).includes(target) : e.props.children === target);
    expect(rowOf(reject)).not.toBe(rowOf(approve));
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
