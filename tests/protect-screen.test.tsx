/**
 * M4-7 screen «Защита» (static render like recommendation-card.test, no browser): a protection silent > 1 h shows the RED line; the alert
 * card shows the evidence with masked IPs and no money buttons without rights; a HomeStory manager sees only HomeStory alerts (scope on the
 * server), unassigned ones only the owner; a small static a11y check (no axe in the repo): every control has a name, every field a label.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { useTestEnv, resetDb } from "./setup-db";
import type { AlertVM } from "@/lib/ads/protect/view";

useTestEnv();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, replace() {}, refresh() {} }), usePathname: () => "/marketing/protect", useSearchParams: () => new URLSearchParams(), redirect: () => { throw new Error("redirect"); } }));
vi.mock("next/link", () => ({ default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => <a href={href} {...r}>{children}</a> }));
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

const { ProtectHealthLine, ProtectStatus } = await import("@/components/marketing/protect/protect-status");
const { AlertCard } = await import("@/components/marketing/protect/alert-card");
const { AlertLog } = await import("@/components/marketing/protect/alert-log");
const { ThresholdForm } = await import("@/components/marketing/protect/threshold-form");
const { EmergencyStop } = await import("@/components/marketing/emergency-stop");
const { judgeProtect } = await import("@/lib/ads/protect/health");
const { DEFAULT_THRESHOLDS, THRESHOLD_TEXT } = await import("@/lib/ads/protect/thresholds");
const html = (el: React.ReactElement) => renderToStaticMarkup(el);

/** Minimal static a11y check: buttons have text / aria-label; inputs and selects have a <label for> or aria-label; images have a label. */
function a11y(h: string): string[] {
  const bad: string[] = [];
  for (const m of h.matchAll(/<button([^>]*)>(.*?)<\/button>/gs)) if (!/aria-label=/.test(m[1]) && !m[2].replace(/<[^>]+>/g, "").trim()) bad.push(`button without a name: ${m[0].slice(0, 80)}`);
  const labels = new Set([...h.matchAll(/<label[^>]*for="([^"]+)"/g)].map((m) => m[1]));
  for (const m of h.matchAll(/<(input|select)([^>]*)>/g)) {
    const attrs = m[2];
    if (/type="(hidden|checkbox)"/.test(attrs)) continue; // checkboxes sit inside their <label>
    const id = /id="([^"]+)"/.exec(attrs)?.[1];
    if (!/aria-label=/.test(attrs) && !(id && labels.has(id))) bad.push(`${m[1]} without a label: ${m[0].slice(0, 80)}`);
  }
  for (const m of h.matchAll(/role="img"([^>]*)/g)) if (!/aria-label=/.test(m[1])) bad.push("img without a label");
  return bad;
}

const vm = (o: Partial<AlertVM> = {}): AlertVM => ({
  id: "00000000-0000-4000-8000-000000000001", business: "polar", platform: "google", campaign: "Сауна Рига", level: "alarm", levelText: "Тревога", kind: "fraud", status: "open",
  headline: "За 6 часов 42 € (46 % дня), заявок 0", signs: ["9 кликов с одной сети", "Ночью 70 % кликов"], hours: [{ label: "00:00", clicks: 9 }, { label: "01:00", clicks: 2 }], leads: 0, leadsScope: "business",
  spend6h: 4200, spendDay: 5000, loss: 4800, dataUntil: "2026-11-17T12:00:00Z", outcome: "notify", mode: "alert", note: null, reasons: ["Исключить IP с повторными кликами"], ips: [{ masked: "85.254.10.x", clicks: 9 }],
  approvalId: null, autopausedUntil: null, label: null, createdAt: "2026-11-17T12:05:00Z", calibrating: false, canAct: true, ...o,
});

describe("components", () => {
  it("a protection silent > 1 h shows the red line with «Запустить сейчас»", () => {
    const now = new Date("2026-11-17T14:00:00Z");
    const silent = judgeProtect(true, { at: "2026-11-17T12:30:00Z", ok: true, businesses: {} }, now);
    const h = html(<ProtectHealthLine health={silent} canRun />);
    expect(h).toContain('role="alert"');
    expect(h).toContain("protect-silent");
    expect(h).toContain("Сбой самой защиты");
    expect(h).toContain("Запустить сейчас");
    const ok = judgeProtect(true, { at: "2026-11-17T13:50:00Z", ok: true, businesses: {} }, now);
    expect(html(<ProtectHealthLine health={ok} canRun />)).not.toContain("protect-silent");
    expect(html(<ProtectHealthLine health={judgeProtect(true, null, now)} canRun={false} />)).toContain("ещё не выполнялась");
  });
  it("the alert card: evidence, «сколько могли потерять», masked IPs, buttons", () => {
    const h = html(<AlertCard a={vm()} owner />);
    expect(h).toContain("ТРЕВОГА");
    expect(h).toContain("≈ 48 €");
    expect(h).toContain("85.254.10.x");
    expect(h).not.toMatch(/85\.254\.10\.\d/);
    for (const b of ["Пауза на 4 ч", "Пауза до утра", "Это нормально", "Игнорировать 24 ч", "Подготовить исключение IP", "Пакет доказательств"]) expect(h).toContain(b);
    expect(a11y(h)).toEqual([]);
  });
  it("no rights → no buttons; autopaused → «Оставить на паузе» and «Вернуть сейчас»", () => {
    const none = html(<AlertCard a={vm({ canAct: false })} />);
    expect(none).not.toContain("Пауза на 4 ч");
    expect(none).not.toContain("Пакет доказательств");
    const ap = html(<AlertCard a={vm({ outcome: "autopause", autopausedUntil: "2026-11-17T16:07:00Z" })} />);
    expect(ap).toContain("Оставить на паузе");
    expect(ap).toContain("Вернуть сейчас");
    expect(ap).toContain("вернётся в 18:07");
    expect(ap).not.toContain("Пауза на 4 ч");
  });
  it("status, journal, thresholds, emergency stop pass the static a11y check", () => {
    const st = html(<ProtectStatus items={[{ business: "polar", mode: "alert", modeText: "Только уведомлять", calibrating: true, calibrationDaysLeft: 12, campaigns: 4, lastSignal: null, autoCampaigns: 0, proposeCampaigns: 0 }]} showBiz={false} />);
    expect(st).toContain("ещё 12 дн.");
    const log = html(<AlertLog rows={[{ at: "2026-11-12T12:07:00Z", what: "Пауза Google «Сауна»", why: "4 ч", who: "Глеб", kind: "autopause" }]} filter={null} hrefOf={() => "?v=log"} />);
    const form = html(<ThresholdForm r={{ business: "polar", mode: "alert", thresholds: DEFAULT_THRESHOLDS, texts: THRESHOLD_TEXT, autopauseHours: 4, calibrationUntil: null, campaigns: [{ platform: "google", id: "1", name: "Сауна", mode: null, effective: "alert" }], whitelist: [], bypass: { mkt_alarm: true, mkt_autopause: true }, lia: { signed: false, version: "", signedAt: null, by: null }, processLevel: 1 }} />);
    expect(form).toContain("без IP");
    const stop = html(<EmergencyStop rows={[{ scope: "polar", name: "Polar", meta: 3, google: 2, dailyCents: 3000, on: false }]} />);
    expect(stop).toContain("Остановить рекламу");
    expect(stop).toContain("Код не нужен");
    for (const h of [st, log, form, stop]) expect(a11y(h)).toEqual([]);
  });
});

describe("scope on the server", () => {
  let dbm: typeof import("@/lib/db"), V: typeof import("@/lib/ads/protect/view");
  beforeAll(async () => { dbm = await import("@/lib/db"); V = await import("@/lib/ads/protect/view"); });
  afterAll(async () => { await dbm.closeDb(); });
  beforeEach(async () => { await resetDb(); });
  it("a HomeStory manager sees only HomeStory alerts; the owner also sees unassigned", async () => {
    const A = dbm.schema.adsAlerts;
    const t = new Date();
    await dbm.db().insert(A).values([
      { business: "polar", platform: "meta", objectExternalId: "p1", objectName: "Polar лёд", level: "alarm", windowFrom: t, windowTo: t, dedupeKey: "1" },
      { business: "homestory", platform: "google", objectExternalId: "h1", objectName: "HS шторы", level: "attention", windowFrom: t, windowTo: t, dedupeKey: "2" },
      { business: null, platform: "meta", objectExternalId: "u1", objectName: "Без бизнеса", level: "alarm", windowFrom: t, windowTo: t, dedupeKey: "3" },
    ]);
    const { hsManager, owner } = await import("./ads-actions-setup");
    const hs = await V.listAlerts(hsManager() as never, ["homestory", "polar"], { open: true });
    expect(hs.map((a) => a.campaign)).toEqual(["HS шторы"]);
    const ow = await V.listAlerts({ ...owner(), features: {} } as never, ["polar", "homestory"], { open: true });
    expect(ow.map((a) => a.campaign).sort()).toEqual(["Polar лёд", "HS шторы", "Без бизнеса"].sort());
  });
});
