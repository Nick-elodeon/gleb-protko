/** П3: ranking, dedupe, limit and the filter of the feed (03-spec §4.3). Pure. */
import { describe, it, expect } from "vitest";
import { rankFeed, rankScore, dedupeByEntity, unmetRequirement, unmetReason, hoursLeft, chipOf, KIND_WEIGHT, VISIBLE_DESKTOP, VISIBLE_PHONE } from "@/lib/decisions/rank";
import { partitionReady } from "@/lib/decisions/feed";
import type { ApprovalView } from "@/lib/approvals/views";

const NOW = new Date("2026-11-20T08:00:00Z");
const inH = (h: number) => new Date(NOW.getTime() + h * 3_600_000).toISOString();
type V = Pick<ApprovalView, "amountCents" | "risk" | "expiresAt" | "createdAt"> & { id: string };
const v = (id: string, o: Partial<V> = {}): V => ({ id, amountCents: null, risk: "low", expiresAt: inH(48), createdAt: "2026-11-19T08:00:00Z", ...o });

describe("rank: amount × risk weight × urgency", () => {
  it("a nearer deadline goes first among equals", () => {
    expect(rankFeed([v("late", { expiresAt: inH(72) }), v("soon", { expiresAt: inH(2) })], NOW).map((x) => x.id)).toEqual(["soon", "late"]);
  });
  it("higher risk goes first; amount multiplies", () => {
    expect(rankFeed([v("low"), v("high", { risk: "high" })], NOW)[0].id).toBe("high");
    expect(rankFeed([v("small", { amountCents: 10_000 }), v("big", { amountCents: 230_000 })], NOW)[0].id).toBe("big");
  });
  it("score matches the formula (1 € floor when there is no amount)", () => {
    expect(rankScore(v("a", { amountCents: 230_000, risk: "high", expiresAt: inH(10) }), NOW)).toBeCloseTo(230_000 * 4 / 10, 5);
    expect(rankScore(v("b", { risk: "low", expiresAt: inH(50) }), NOW)).toBeCloseTo(100 * 1 / 50, 5);
    expect(hoursLeft(null, NOW)).toBe(168);
    expect(hoursLeft(inH(-5), NOW)).toBe(0.25); // overdue: most urgent, not negative
  });
  it("tie: the one with money first", () => {
    // amount floor makes a 1 € card equal to an amountless one: money wins the tie
    const r = rankFeed([v("none"), v("one-euro", { amountCents: 100 })], NOW);
    expect(r[0].id).toBe("one-euro");
  });
  it("is stable for the same input and does not mutate it", () => {
    const input = [v("a"), v("b", { risk: "medium" }), v("c", { expiresAt: inH(1) })];
    const copy = [...input];
    expect(rankFeed(input, NOW)).toEqual(rankFeed(input, NOW));
    expect(input).toEqual(copy);
  });
});

describe("limit", () => {
  it("5 on the desktop, 3 on the phone", () => { expect([VISIBLE_DESKTOP, VISIBLE_PHONE]).toEqual([5, 3]); });
});

describe("dedupe by entity", () => {
  it("one post twice → one card, the first in rank wins", () => {
    const a = { id: "1", kind: "post.publish", entity: { type: "post", id: "p7" } }, b = { id: "2", kind: "post.publish", entity: { type: "post", id: "p7" } };
    const c = { id: "3", kind: "post.publish", entity: { type: "post", id: "p8" } }, d = { id: "4", kind: "x.y", entity: null }, e = { id: "5", kind: "x.y", entity: null };
    const r = dedupeByEntity([a, b, c, d, e]);
    expect(r.kept.map((x) => x.id)).toEqual(["1", "3", "4", "5"]);
    expect(r.dropped).toBe(1);
  });
});

const view = (checks: { label: string; ok: boolean }[], over: Record<string, unknown> = {}) => ({ id: "x", title: "Пост", entity: null, stale: false, checks, ...over }) as unknown as ApprovalView;

describe("filter: unmet condition keeps the card out of the feed", () => {
  it("«✗ Файлы готовы (0)» is unmet; quality warnings are not", () => {
    expect(unmetRequirement({ checks: [{ label: "Файлы готовы (0)", ok: false }] })).toBe("Файлы готовы (0)");
    expect(unmetRequirement({ checks: [{ label: "Файлы готовы (3)", ok: true }, { label: "Слишком длинный заголовок", ok: false }] })).toBeNull();
    expect(unmetReason("Файлы готовы (0)")).toBe("нет файлов");
  });
  it("partitionReady: no card with an unmet condition or a stale one reaches the feed", () => {
    const ok = view([{ label: "Файлы готовы (3)", ok: true }], { id: "ok" });
    const noFiles = view([{ label: "Файлы готовы (0)", ok: false }], { id: "nf" });
    const stale = view([], { id: "st", stale: true });
    const { ready, blocked } = partitionReady([ok, noFiles, stale]);
    expect(ready.map((x) => x.id)).toEqual(["ok"]);
    expect(blocked.map((b) => [b.id, b.reason])).toEqual([["nf", "нет файлов"], ["st", "объект изменили после предложения"]]);
    expect(blocked.some((b) => /Файлы готовы/.test(b.reason))).toBe(false);
  });
});

describe("rank W2: деньги и клиенты выше остального", () => {
  type W = V & { effect: ApprovalView["effect"] };
  const w = (id: string, effect: ApprovalView["effect"], o: Partial<V> = {}): W => ({ ...v(id, o), effect });
  it("при равных сумме, риске и сроке: деньги, затем клиенты, затем остальное", () => {
    const r = rankFeed([w("content", "publish"), w("client", "client_message"), w("money", "money"), w("ads", "ads")], NOW).map((x) => x.id);
    expect(r.slice(0, 2)).toEqual(["money", "client"]);
    expect(KIND_WEIGHT).toMatchObject({ money: 2, client_message: 1.5 });
  });
  it("формула: сумма × риск × вес вида × срочность", () => {
    expect(rankScore(w("a", "money", { amountCents: 100_000, risk: "medium", expiresAt: inH(10) }), NOW)).toBeCloseTo(100_000 * 2 * 2 / 10, 5);
    expect(rankScore(w("b", "client_message", { risk: "high", expiresAt: inH(10) }), NOW)).toBeCloseTo(100 * 4 * 1.5 / 10, 5);
  });
  it("большая сумма и близкий срок всё ещё сильнее веса вида", () => {
    expect(rankFeed([w("money-far", "money", { expiresAt: inH(100) }), w("post-soon", "publish", { risk: "high", amountCents: 50_000, expiresAt: inH(2) })], NOW)[0].id).toBe("post-soon");
  });
  it("на виду 5 (3 на телефоне): остальное «Ещё N»", () => {
    const list = Array.from({ length: 8 }, (_, i) => v(`c${i}`));
    expect(rankFeed(list, NOW).slice(0, VISIBLE_DESKTOP)).toHaveLength(5);
    expect(list.length - VISIBLE_PHONE).toBe(5);
  });
  it("«тень» ИИ в ленту владельца не попадает и не считается «не готово»", () => {
    const sh = view([], { id: "sh", shadow: true });
    const ok = view([], { id: "ok" });
    const { ready, blocked } = partitionReady([sh, ok]);
    expect(ready.map((x) => x.id)).toEqual(["ok"]);
    expect(blocked).toHaveLength(0);
  });
});

describe("chips", () => {
  it("kind → chip", () => {
    expect(chipOf({ kind: "post.publish", effect: "publish" })).toBe("content");
    expect(chipOf({ kind: "message.send", effect: "client_message" })).toBe("clients");
    expect(chipOf({ kind: "expense", effect: "money" })).toBe("money");
    expect(chipOf({ kind: "ads.pause", effect: "ads" })).toBe("ads");
    expect(chipOf({ kind: "quote.draft", effect: "internal" })).toBe("clients");
  });
});
