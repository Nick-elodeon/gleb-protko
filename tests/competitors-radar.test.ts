/** Радар рекламы конкурентов (перенос из Social Assist): чистые правила над данными библиотеки рекламы Meta. Без сети и без базы. */
import { describe, it, expect } from "vitest";
import { buildRadar, detectOffers, detectDomains, languageOf, offerLabel, parsePageInput, type RadarItem } from "@/lib/competitors/adlibrary/radar";

const item = (p: Partial<RadarItem>): RadarItem => ({
  id: Math.random().toString(36), competitorId: "c1", competitor: "Ледяной клуб", externalId: "1", title: "", text: "", url: "", firstSeen: "2026-10-01", lastSeen: "2026-12-01",
  deliveryStart: "2026-10-01", deliveryStop: null, languages: [], platforms: ["facebook", "instagram"], captions: [], createdOn: null, euReach: null, ...p,
});

describe("радар: ввод страницы", () => {
  it("ссылки и номера страниц Facebook → номер; имя без номера — отдельно; не Facebook — нет", () => {
    expect(parsePageInput("123456789")).toEqual({ kind: "page", pageId: "123456789" });
    expect(parsePageInput("https://www.facebook.com/profile.php?id=100064")).toEqual({ kind: "page", pageId: "100064" });
    expect(parsePageInput("facebook.com/pages/Ledus/987654321")).toEqual({ kind: "page", pageId: "987654321" });
    expect(parsePageInput("https://facebook.com/ledusklubs-123456789012")).toEqual({ kind: "page", pageId: "123456789012" });
    expect(parsePageInput("https://www.facebook.com/ledusklubs")).toEqual({ kind: "vanity", vanity: "ledusklubs" });
    expect(parsePageInput("https://example.com/x")).toBeNull();
    expect(parsePageInput("https://facebook.com/groups/abc")).toBeNull();
  });
});

describe("радар: детекторы", () => {
  it("предложения, домены, язык", () => {
    expect(detectOffers("Atlaide -20% tikai šodien! Cena 29,99 €")).toEqual(expect.arrayContaining(["pct:20", "eur:29.99", "kw:sale", "kw:deadline"]));
    expect(detectOffers("Скидка 2 за 1, бесплатно первое посещение")).toEqual(expect.arrayContaining(["kw:sale", "kw:free", "kw:bundle"]));
    expect(offerLabel("pct:20")).toBe("−20 %");
    expect(offerLabel("eur:29.99")).toBe("29,99 €");
    expect(detectDomains(["Pieraksties: www.ledus.lv/akcija un facebook.com/x"])).toEqual(["ledus.lv"]);
    expect(languageOf({ languages: [], text: "Приходите на утреннее погружение в купель" })).toBe("ru");
    expect(languageOf({ languages: [], text: "Ledus vanna Rīgā, pieraksties tagad un saņem dāvanu" })).toBe("lv");
    expect(languageOf({ languages: ["lv"], text: "anything" })).toBe("lv");
  });
});

describe("радар: картина бизнеса", () => {
  it("активные и остановленные, дни показа, «наверное, работает», всплеск вариантов, новое предложение", () => {
    const today = "2026-12-02";
    const r = buildRadar([
      item({ externalId: "long", text: "Ledus vanna -10%", deliveryStart: "2026-10-01" }),
      item({ externalId: "stopped", text: "Vecā akcija", deliveryStart: "2026-11-01", deliveryStop: "2026-11-28", lastSeen: "2026-11-28" }),
      ...[1, 2, 3, 4].map((i) => item({ externalId: `b${i}`, text: `Jauns variants ${i} -30%`, firstSeen: "2026-11-30", deliveryStart: "2026-11-29", createdOn: "2026-11-29" })),
    ], today);
    const long = r.ads.find((a) => a.externalId === "long")!;
    expect(long.active).toBe(true);
    expect(long.days).toBe(62);
    expect(long.longRunner).toBe(true);
    expect(r.ads.find((a) => a.externalId === "stopped")!.active).toBe(false);
    expect(r.competitors[0]).toMatchObject({ name: "Ледяной клуб", active: 5, total: 6, longest: 62 });
    const kinds = r.signals.map((s) => s.kind);
    expect(kinds).toEqual(expect.arrayContaining(["long_runner", "variant_burst", "new_offer", "stopped"]));
    expect(r.signals.find((s) => s.kind === "new_offer")!.text).toMatch(/−30 %/);
    // no budgets, no results: the radar never invents them
    expect(JSON.stringify(r)).not.toMatch(/budget|spend|roas/i);
  });
});
