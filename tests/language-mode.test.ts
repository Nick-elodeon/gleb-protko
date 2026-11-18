/** M3-14: «LV обязателен». RU offer with a price and no LV analogue: block (conservative) / warn (standard); an image RU without prices: ok in standard. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";
import { sess } from "./meta-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
let L: typeof import("@/lib/marketing/language"), dbm: typeof import("@/lib/db");
beforeAll(async () => { L = await import("@/lib/marketing/language"); dbm = await import("@/lib/db"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); });

describe("language mode", () => {
  const offerRu = { lang: "ru" as const, text: "Первая сессия всего 25 € до конца ноября", hasLvVersion: false };
  const imageRu = { lang: "ru" as const, text: "Утро, пар над купелью, тишина", hasLvVersion: false };
  it("conservative (default): offer without LV → block; image without LV → warn; LV → ok", async () => {
    expect(await L.getLanguageMode("polar")).toBe("conservative");
    expect(L.checkLanguage({ mode: "conservative", ...offerRu }).level).toBe("block");
    expect(L.checkLanguage({ mode: "conservative", ...imageRu }).level).toBe("warn");
    expect(L.checkLanguage({ mode: "conservative", ...offerRu, hasLvVersion: true }).level).toBe("ok");
    expect(L.checkLanguage({ mode: "conservative", lang: "lv", text: "Pirmā sesija 25 €", hasLvVersion: true }).level).toBe("ok");
    expect(L.checkLanguage({ mode: "conservative", lang: "en", text: "Gift card for two", hasLvVersion: false, offer: "gift" }).level).toBe("block");
  });
  it("standard: offer without LV → warn; image RU without prices → ok; only the owner switches, with a reason", async () => {
    expect(L.checkLanguage({ mode: "standard", ...offerRu }).level).toBe("warn");
    expect(L.checkLanguage({ mode: "standard", ...imageRu }).level).toBe("ok");
    await expect(L.setLanguageMode(sess("manager", ["polar"]), "polar", "standard", "VVC")).rejects.toThrow(/владелец/);
    await expect(L.setLanguageMode(sess("owner"), "polar", "standard", "")).rejects.toThrow(/причину/);
    await L.setLanguageMode(sess("owner"), "polar", "standard", "ответ VVC от 01.12");
    expect(await L.getLanguageMode("polar")).toBe("standard");
    expect(await L.getLanguageMode("homestory")).toBe("conservative");
  });
});
