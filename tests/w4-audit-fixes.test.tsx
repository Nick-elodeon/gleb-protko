/**
 * W4-audit: six defects found on the live panel (21.11).
 *   A — money without a revenue source: «Получено» = «нет данных», «Прибыль» not computed (no «−913 €» that is only the ads); a source with 0 → «0 €».
 *   B — manual steps «Разобрать рекламу вручную»: a new run cancels the old ones of the same area; a stale «ИИ не подключён» reads by the current state.
 *   C — marketing_insights: a number in words passes when a count fact has it; invented numbers are still rejected; the prompt says «только цифрами из фактов».
 *   D — «Расход ИИ»: a human sentence instead of «hypotheses: Invalid input…», the raw text only under «Для настройщика».
 *   E — the journal shows the agent's name, never its key («ИИ: daily_brief»).
 *   F — «Такой страницы нет» with a labelled button, inside the panel; /clients → /inbox.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { useTestEnv, resetDb } from "./setup-db";
import { apiRow, seedUsers } from "./helpers/seed";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { adsAnalysis: "ads-analysis" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), notFound: () => { throw new Error("NEXT_NOT_FOUND"); }, redirect: vi.fn() }));

let dbm: typeof import("@/lib/db");
let N: typeof import("@/lib/numbers");
let line: typeof import("@/lib/today/line");
const D = () => dbm.db();
const NOW = new Date("2026-11-20T10:00:00+02:00");
const TODAY = "2026-11-20";
const ROOT = path.resolve(__dirname, "..");

beforeAll(async () => { dbm = await import("@/lib/db"); N = await import("@/lib/numbers"); line = await import("@/lib/today/line"); });
afterAll(async () => { await dbm.closeDb(); });

let contactId = "";
async function pay(business: "polar" | "homestory", euro: number, day: string) {
  if (!contactId) { const [c] = await D().insert(dbm.schema.contacts).values({ name: "Клиент", businesses: ["polar", "homestory"] }).returning(); contactId = c.id; }
  await D().insert(dbm.schema.payments).values({ business, contactId, amount: String(euro), kind: "payment", paidAt: new Date(`${day}T10:00:00+02:00`) } as never);
}

describe("A: money without a revenue source", () => {
  beforeEach(async () => { await resetDb(); contactId = ""; });

  it("no payments, no paid invoices, no Altegio: «Получено» = нет данных with what to do, «Прибыль» = dash, never the minus of the ads", async () => {
    const u = await seedUsers();
    await apiRow("2026-11-12", "homestory", "h1", { spend: 755.15 });
    const d = await N.ownerLine(u.owner, TODAY);
    expect(d.received?.value).toBeNull();
    expect(d.received?.noSource).toBe(true);
    expect(d.profit?.value).toBeNull();
    expect(d.profit?.noRevenue).toBe(true);
    expect(d.profit?.pnl.resultCents).toBeLessThan(0); // the P&L knows the ads; the owner just does not get «−913 €» as a profit
    const items = line.lineItems(d, NOW);
    const rec = items.find((i) => i.label === "Получено")!;
    expect(rec.value).toBe("нет данных");
    expect(rec.hint).toBe("оплаты не подключены: внесите платежи или подключите Altegio");
    expect(rec.link).toEqual({ href: "/settings", label: "Подключить оплаты" });
    const pr = items.find((i) => i.label === "Прибыль ≈")!;
    expect(pr.value).toBe("—");
    expect(pr.hint).toBe("нет данных о выручке");
    expect(items.map((i) => i.value).join(" ")).not.toMatch(/[−-]\s?\d/);
    // the same on the screen: the tile prints the hint and a link with a label
    const { Num } = await import("@/components/ui/num");
    const html = renderToStaticMarkup(<Num n={rec} />);
    expect(html).toContain("нет данных"); expect(html).toContain('href="/settings"'); expect(html).toContain("Подключить оплаты");
    // HomeStory alone: no Altegio in the words, the link goes to the invoices
    const hs = line.lineItems(await N.ownerLine(u.owner, TODAY, { business: "homestory" }), NOW).find((i) => i.label === "Получено")!;
    expect(hs.hint).not.toContain("Altegio"); expect(hs.link?.href).toBe("/finance/invoices");
  });

  it("a source exists and the money is really 0 this month: «0 €» and the profit as before", async () => {
    const u = await seedUsers();
    await pay("homestory", 100, "2026-10-10"); // the journal is used: a payment in October
    await apiRow("2026-11-12", "homestory", "h1", { spend: 100 });
    const d = await N.ownerLine(u.owner, TODAY, { business: "homestory" });
    expect(d.received?.value).toBe(0);
    expect(d.received?.noSource).toBeFalsy();
    expect(d.profit?.value).toBe(-12_100);
    const items = line.lineItems(d, NOW);
    expect(items.find((i) => i.label === "Получено")!.value.replace(/\s/g, " ")).toBe("0 €");
    expect(items.find((i) => i.label === "Прибыль ≈")!.hint).toBeUndefined();
  });

  it("a paid invoice is a source too; the sources are per business", async () => {
    await pay("polar", 50, "2026-11-03");
    const s = await N.revenueSources(["homestory"]);
    expect(s.any).toBe(false);
    expect((await N.revenueSources(["polar"])).payments).toBe(true);
    expect((await N.revenueSources(["polar", "homestory"])).any).toBe(true);
  });

  it("«Деньги → Отчёт»: no source → the note above the result and a dash, no result with a minus; a source → the result as before", async () => {
    const { ReportBody, noRevenueData } = await import("@/components/money/report-view");
    const pnl = await import("@/lib/reports/pnl");
    await apiRow("2026-11-12", "homestory", "h1", { spend: 100 });
    const cmp = await pnl.loadComparison("2026-11", "cash", "homestory", NOW);
    expect(cmp.current.resultCents).toBeLessThan(0);
    const none = { period: "01.11–20.11", adSpend: null, altegio: null, revenueSource: await N.revenueSources(["homestory"]), noSourceBiz: ["homestory" as const] };
    expect(noRevenueData(cmp.current, none)).toBe(true);
    const html = renderToStaticMarkup(<ReportBody cmp={cmp} notes={none} />);
    const result = html.slice(html.indexOf('data-section="result"'), html.indexOf('data-section="vat"'));
    expect(result).toContain("data-no-revenue");
    expect(result).toContain("Прибыль не считаем, пока нет данных о выручке");
    expect(result).toContain("Результат: нет данных о выручке");
    expect(result.replace(/<[^>]+>/g, " ")).not.toMatch(/[−-]\s?\d/); // text only (class names have dashes)
    await pay("homestory", 10, "2026-09-01");
    const some = { ...none, revenueSource: await N.revenueSources(["homestory"]) };
    expect(noRevenueData(cmp.current, some)).toBe(false);
    expect(renderToStaticMarkup(<ReportBody cmp={cmp} notes={some} />)).toContain("Результат (выручка − расходы)");
  });
});

describe("B: manual steps of the ads analysis", () => {
  beforeEach(async () => { await resetDb(); });

  async function oldManualRun(business: "polar" | "homestory" | null, createdBy: string) {
    const R = dbm.schema.adsAnalysisRuns;
    const [run] = await D().insert(R).values({ business, periodFrom: "2026-10-20", periodTo: "2026-11-18", status: "manual", progress: 90, createdBy } as never).returning();
    const [ai] = await D().insert(dbm.schema.aiRuns).values({ agentKey: "ads_analyst", mode: "human", status: "manual_pending", reason: "no_key", entityType: "ads_analysis_run", entityId: run.id } as never).returning();
    const [task] = await D().insert(dbm.schema.tasks).values({
      title: "Разобрать рекламу вручную", kind: "ai_step", status: "todo", business, description: "ИИ не подключён — шаг делает человек.",
      data: { aiStep: { agentKey: "ads_analyst", aiRunId: ai.id, title: "Разобрать рекламу вручную", reason: "no_key", reasonText: "ИИ не подключён — шаг делает человек.", entity: { type: "ads_analysis_run", id: run.id } } },
    } as never).returning();
    return { run, ai, task };
  }

  it("a new run for the same business cancels the old open manual steps with the note; another business is left alone; «оба» replaces all", async () => {
    const u = await seedUsers();
    const ads = await import("@/lib/ads/analysis");
    const hs1 = await oldManualRun("homestory", u.owner.userId), hs2 = await oldManualRun("homestory", u.owner.userId), pl = await oldManualRun("polar", u.owner.userId);
    const noDispatch = async () => undefined;
    const { run } = await ads.startAnalysis(u.owner, { business: "homestory", days: 30, today: "2026-11-21", dispatch: noDispatch });
    const T = dbm.schema.tasks;
    const rows = await D().select().from(T);
    const by = (id: string) => rows.find((r) => r.id === id)!;
    for (const x of [hs1, hs2]) {
      expect(by(x.task.id).status).toBe("cancelled");
      expect(by(x.task.id).description).toBe("Заменена новым разбором рекламы.");
      expect((by(x.task.id).data as { supersededBy?: string }).supersededBy).toBe(run.id);
    }
    expect(by(pl.task.id).status).toBe("todo");
    const runs = await D().select().from(dbm.schema.adsAnalysisRuns);
    expect(runs.find((r) => r.id === hs1.run.id)!.status).toBe("cancelled");
    expect(runs.find((r) => r.id === pl.run.id)!.status).toBe("manual");
    const ai = await D().select().from(dbm.schema.aiRuns);
    expect(ai.find((r) => r.id === hs1.ai.id)!.status).toBe("cancelled");
    // a run for both businesses replaces the Polar step too
    await ads.startAnalysis(u.owner, { business: "all", days: 30, today: "2026-11-21", dispatch: noDispatch });
    expect((await D().select().from(T)).find((r) => r.id === pl.task.id)!.status).toBe("cancelled");
  });

  it("the reason line follows the current state: «ИИ не подключён» becomes «ИИ уже подключён — нажмите «Пусть сделает ИИ»» once the AI is there", async () => {
    const { stepReasonText, isStaleReason } = await import("@/lib/ai/step-reason");
    const stored = "ИИ не подключён — шаг делает человек.";
    expect(stepReasonText("no_key", stored, true)).toBe("ИИ уже подключён — нажмите «Пусть сделает ИИ».");
    expect(stepReasonText("paused", "ИИ на паузе — шаг делает человек.", true)).toBe("ИИ уже подключён — нажмите «Пусть сделает ИИ».");
    expect(stepReasonText("budget", "лимит", true)).toBe("ИИ уже подключён — нажмите «Пусть сделает ИИ».");
    expect(stepReasonText("no_key", stored, false)).toBe(stored);
    expect(stepReasonText("special_category", "здоровье", true)).toBe("здоровье"); // still true: health data never goes to AI
    expect(isStaleReason("polar_client", true)).toBe(false);
    const { HumanStep } = await import("@/components/ai/human-step");
    const { ToastProvider } = await import("@/components/ui/toast");
    const step = { title: "Разобрать рекламу вручную", form: { type: "object", properties: {} }, prefill: {}, hint: null, reason: "no_key" as const, reasonText: stored, step: null };
    const on = renderToStaticMarkup(<ToastProvider><HumanStep taskId="t1" step={step} aiAvailable /></ToastProvider>);
    expect(on).toContain("ИИ уже подключён"); expect(on).not.toContain("ИИ не подключён");
    expect(on).toContain("Пусть сделает ИИ");
    const off = renderToStaticMarkup(<ToastProvider><HumanStep taskId="t1" step={step} aiAvailable={false} /></ToastProvider>);
    expect(off).toContain("ИИ не подключён");
  });

  it("the task card replaces the stale description by the current one", async () => {
    const u = await seedUsers();
    const { task } = await oldManualRun("homestory", u.owner.userId);
    const cfg = await import("@/lib/ai/config");
    const { SYSTEM } = await import("@/lib/mutate");
    const { taskCard } = await import("@/app/api/tasks/_lib");
    expect(await cfg.aiReady()).toBe(true); // the test key is set
    expect((await taskCard(u.owner, task.id)).task.description).toBe("ИИ уже подключён — нажмите «Пусть сделает ИИ».");
    await cfg.updateAiConfig({ paused: true }, SYSTEM);
    expect((await taskCard(u.owner, task.id)).task.description).toBe("ИИ не подключён — шаг делает человек.");
  });
});

describe("C: marketing_insights — numbers in words from the facts", () => {
  const fact = (id: string, value: number, unit: "count" | "cents" | "pct" = "count") => ({ id, label: id, value, unit });
  const facts = [fact("hs.campaigns", 2), fact("hs.leads", 0), fact("hs.clicks", 37), fact("hs.ctr", 1.3, "pct"), fact("hs.spend", 75_515, "cents"), fact("hs.cpl", 3_000, "cents")];
  const out = (o: { summary?: string; campaigns?: string; ctr?: string; why?: string }) => ({
    summary: o.summary ?? "Расход {f:hs.spend}, заявок {f:hs.leads}.",
    params: [{ key: "campaigns", verdict: "watch", comment: o.campaigns ?? "Кампаний {f:hs.campaigns}." }, { key: "ctr", verdict: "watch", comment: o.ctr ?? "CTR {f:hs.ctr}." }],
    ideas: [{ title: "Проверить кампании", why: o.why ?? "Кампаний {f:hs.campaigns}, заявок {f:hs.leads}.", what: "Сравните объявления.", channel: "meta", impact: "high", effort: "low" }],
    hypotheses: [],
  });
  let validateOutput: typeof import("@/lib/marketing/insights/validate").validateOutput;
  beforeAll(async () => { ({ validateOutput } = await import("@/lib/marketing/insights/validate")); });

  it("the live answers of 21.11 pass when the facts have the value: «две кампании» at 2 campaigns, «две, ноль» in ideas.why, CTR in digits", () => {
    expect(validateOutput(out({ campaigns: "Работают две кампании, обе с расходом." }), facts)).toMatchObject({ ok: true });
    expect(validateOutput(out({ why: "Две кампании и ноль заявок за период." }), facts)).toMatchObject({ ok: true });
    expect(validateOutput(out({ ctr: "CTR 1,3 % — ниже обычного." }), facts)).toMatchObject({ ok: true });
    expect(validateOutput(out({ summary: "Кликов тридцать семь, расход {f:hs.spend}." }), facts)).toMatchObject({ ok: true });
  });
  it("an invented number is still rejected, in words and in digits", () => {
    const r = validateOutput(out({ campaigns: "Работают три кампании." }), facts);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.issues.join(" ")).toContain("params.campaigns: число словами (три)");
    expect(validateOutput(out({ ctr: "CTR 4,5 % — ниже обычного." }), facts)).toMatchObject({ ok: false });
    expect(validateOutput(out({ why: "Заявок вдвое меньше." }), facts)).toMatchObject({ ok: false }); // a word without one value
    expect(validateOutput(out({ summary: "Расход вырос на 20 процентов." }), facts)).toMatchObject({ ok: false });
    // a number in words must be a COUNT: the price of a lead is 30 €, «тридцать заявок» is not a fact
    expect(validateOutput(out({ summary: "Заявок тридцать, расход {f:hs.spend}." }), facts)).toMatchObject({ ok: false });
  });
  it("the facts carry the number of campaigns; the prompt has the rule «числа только цифрами из фактов»", async () => {
    const { bizFactList } = await import("@/lib/marketing/insights/facts");
    const { INSIGHTS_INSTRUCTIONS } = await import("@/lib/marketing/insights/agent");
    const b = { business: "homestory", from: "2026-11-05", to: "2026-11-18", days: 14, prevFrom: "2026-10-22", prevTo: "2026-11-04", cur: { spendCents: 1, impressions: 1, clicks: 1, leads: 0 }, prev: null,
      byPlatform: { meta: { spendCents: 0, impressions: 0, clicks: 0, leads: 0 }, google: { spendCents: 0, impressions: 0, clicks: 0, leads: 0 } }, targetCplCents: null, budget: null,
      campaigns: [{ name: "A", spendCents: 1, clicks: 1, impressions: 1, leads: 0, prevSpendCents: null, prevLeads: null }, { name: "B", spendCents: 1, clicks: 1, impressions: 1, leads: 0, prevSpendCents: null, prevLeads: null }],
      ads: [], terms: null, content: null, funnel: null, dataDays: 14, lastDay: "2026-11-18" };
    expect(bizFactList(b as never).find((f) => f.id === "hs.campaigns")?.value).toBe(2);
    expect(INSIGHTS_INSTRUCTIONS).toContain("числа только цифрами из фактов");
    expect(INSIGHTS_INSTRUCTIONS).toContain("Никогда не пиши числа словами");
  });
});

describe("D: «Расход ИИ» — a human sentence, the raw text folded", () => {
  it("validation issues and provider errors read as owner words; the raw text is only the detail", async () => {
    const { runErrorText } = await import("@/lib/ai/run-error");
    const bad = runErrorText({ status: "failed", error: "Ответ ИИ не прошёл проверку", issues: ["hypotheses: Invalid input: expected array, received undefined"] }, true);
    expect(bad.text).toBe("ИИ ответил не по форме — шаг передан человеку.");
    expect(bad.text).not.toMatch(/Invalid|hypotheses|undefined/);
    expect(bad.detail).toContain("hypotheses: Invalid input");
    expect(runErrorText({ status: "failed", error: "Ответ ИИ не прошёл проверку", issues: ["x"] }, false).text).toBe("ИИ ответил не по форме — показан расчёт без ИИ.");
    expect(runErrorText({ status: "failed", error: "529 overloaded_error", issues: null }, true).text).toBe("ИИ не ответил — шаг передан человеку.");
    expect(runErrorText({ status: "succeeded", error: null, issues: null }, true)).toEqual({ text: null, detail: null });
  });
  it("the board prints the sentence; the raw text only inside «Для настройщика» (folded), and only to who can change settings", async () => {
    const { AiBudgetBoard } = await import("@/components/ai/budget-board");
    const { ToastProvider } = await import("@/components/ui/toast");
    const recent = [{ id: "r1", at: "2026-11-21T06:00:00Z", agentKey: "ads_analyst", agentTitle: "Анализ рекламы", mode: "ai" as const, status: "failed", costCents: 3, reason: null,
      error: "ИИ ответил не по форме — шаг передан человеку.", errorDetail: "Ответ ИИ не прошёл проверку: hypotheses: Invalid input: expected array, received undefined", taskId: null }];
    const status = { state: "on" } as never;
    const html = renderToStaticMarkup(<ToastProvider><AiBudgetBoard canEdit status={status} keySetAt={null} agents={[]} recent={recent} /></ToastProvider>);
    expect(html).toContain("ИИ ответил не по форме — шаг передан человеку.");
    const outside = html.replace(/<details[\s\S]*?<\/details>/g, "");
    expect(outside).not.toContain("Invalid input");
    expect(html).toMatch(/<details[^>]*data-tech-detail[^>]*><summary[^>]*>Для настройщика<\/summary>[\s\S]*Invalid input/);
    const viewer = renderToStaticMarkup(<ToastProvider><AiBudgetBoard canEdit={false} status={status} keySetAt={null} agents={[]} recent={recent} /></ToastProvider>);
    expect(viewer).not.toContain("Invalid input");
  });
});

describe("E: the agent's name, never its key", () => {
  it("journal row of an AI run: «ИИ: Утренняя сводка», not «ИИ: daily_brief»; the reason in words", async () => {
    const { fromAiRun } = await import("@/lib/autopilot/journal-union");
    const { getAgent } = await import("@/lib/ai/define-agent");
    await import("@/lib/ai/agents");
    const title = getAgent("daily_brief")!.title;
    const row = { id: "x", agentKey: "daily_brief", mode: "ai", status: "failed", error: "Ответ ИИ не прошёл проверку", issues: ["summary: Invalid input"], reason: null, createdAt: NOW, finishedAt: NOW } as never;
    const e = fromAiRun(row);
    expect(e.title).toBe(`ИИ: ${title}`);
    expect(e.title).not.toContain("daily_brief");
    expect(e.exec?.text).not.toMatch(/Invalid|summary:/);
    const m = fromAiRun({ ...(row as object), status: "manual_pending", mode: "human", reason: "no_key", error: null, issues: null } as never);
    expect(m.note).toBe("ИИ не подключён — шаг делает человек.");
    const { agentTitle } = await import("@/lib/ai/agent-titles");
    expect(agentTitle("weekly_report")).toBe("Недельный отчёт");
    expect(agentTitle("gone_agent")).toBe("Другой помощник");
  });
});

describe("F: «Такой страницы нет» and /clients", () => {
  it("the page has the text and a labelled button home, in RU and LV", async () => {
    const { NotFoundView } = await import("@/components/shell/not-found-view");
    const html = renderToStaticMarkup(<NotFoundView />);
    expect(html).toContain("Такой страницы нет");
    expect(html).toMatch(/<a[^>]*href="\/"[^>]*>На главную<\/a>/);
    expect(html).not.toContain("Пока пусто");
    const { withLocale } = await import("@/i18n/server");
    const lv = withLocale("lv", () => renderToStaticMarkup(<NotFoundView />));
    expect(lv).toContain("Tādas lapas nav"); expect(lv).toMatch(/>Uz sākumu<\/a>/);
    const Root = (await import("@/app/not-found")).default, InApp = (await import("@/app/(app)/not-found")).default;
    for (const C of [Root, InApp]) { const h = renderToStaticMarkup(<C />); expect(h).toContain("Такой страницы нет"); expect(h).toContain(">На главную</a>"); }
  });
  it("the copy does not come from a client module (a server component reading it gets no strings: the live «Пока пусто» bug)", () => {
    for (const f of ["src/app/not-found.tsx", "src/app/(app)/not-found.tsx", "src/components/shell/not-found-view.tsx"]) {
      const src = fs.readFileSync(path.join(ROOT, f), "utf8");
      expect(src.startsWith('"use client"')).toBe(false);
      expect(src).not.toContain("shell/error-view");
    }
  });
  it("an unknown address inside the panel renders the panel's not-found (catch-all → notFound), and /clients goes to /inbox", async () => {
    const Missing = (await import("@/app/(shell404)/[...missing]/page")).default;
    expect(() => Missing()).toThrow("NEXT_NOT_FOUND");
    const { LEGACY_REDIRECTS } = await import("../next.config");
    expect(LEGACY_REDIRECTS).toContainEqual({ source: "/clients", destination: "/inbox" });
  });
});
