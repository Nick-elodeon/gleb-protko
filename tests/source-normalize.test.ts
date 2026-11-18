/** M1-8: normalization of sources: web without UTM is unknown, meta_lead is meta, the client's answer fills only the gaps. Pure. */
import { describe, it, expect } from "vitest";
import { normalizeSource, HOW_FOUND_CHIPS, allChips, chipByKey, SOURCE_KEYS, SOURCE_LABEL } from "@/lib/marketing/attribution-normalize";

describe("tracked sources", () => {
  it("meta_lead → meta, tracked", () => { expect(normalizeSource({ channel: "meta_lead" })).toMatchObject({ key: "meta", via: "tracked" }); });
  it("web without UTM is NOT «сайт»: unknown", () => {
    expect(normalizeSource({ channel: "web" })).toMatchObject({ key: "unknown", via: "none", label: "Не определён" });
    expect(normalizeSource({ channel: "web", utmSource: "  " }).key).toBe("unknown");
  });
  it("utm_source variants of Meta", () => { for (const u of ["facebook", "FB", "ig", "Instagram", "meta", "fbig", "facebook_ads", "instagram-ads", "an"]) expect(normalizeSource({ channel: "web", utmSource: u }).key, u).toBe("meta"); });
  it("utm_source variants of Google; organic google medium is «сайт и поиск»", () => {
    for (const u of ["google", "adwords", "google_ads", "gads"]) expect(normalizeSource({ utmSource: u, utmMedium: "cpc" }).key, u).toBe("google");
    expect(normalizeSource({ utmSource: "google", utmMedium: "organic" }).key).toBe("site");
    expect(normalizeSource({ utmSource: "google" }).key).toBe("google");
  });
  it("an unknown utm_source is «другое», tracked; a deal with a campaign is Meta", () => {
    expect(normalizeSource({ utmSource: "newsletter" })).toMatchObject({ key: "other", via: "tracked" });
    expect(normalizeSource({ utmSource: "partner-x" })).toMatchObject({ key: "other", via: "tracked" });
    expect(normalizeSource({ channel: "web", campaign: "Polar | Запись" })).toMatchObject({ key: "meta", via: "tracked" });
  });
  it("chat channels say where the talk happened, not where the person came from", () => {
    for (const ch of ["instagram", "whatsapp", "telegram", "email", "sms", "phone", "altegio"]) expect(normalizeSource({ channel: ch }).key, ch).toBe("unknown");
  });
  it("no input at all is unknown", () => { expect(normalizeSource({})).toMatchObject({ key: "unknown", via: "none" }); });
});

describe("declared source (the client's answer)", () => {
  it("fills the gap where tracking is silent", () => {
    expect(normalizeSource({ channel: "web", howFound: "friends" })).toMatchObject({ key: "referral", via: "declared" });
    expect(normalizeSource({ channel: "phone", howFound: "google" })).toMatchObject({ key: "google", via: "declared" });
    expect(normalizeSource({ howFound: "instagram" })).toMatchObject({ key: "social", via: "declared" });
  });
  it("never overrides a tracked source", () => {
    expect(normalizeSource({ channel: "meta_lead", howFound: "friends" })).toMatchObject({ key: "meta", via: "tracked" });
    expect(normalizeSource({ utmSource: "google", utmMedium: "cpc", howFound: "passing" })).toMatchObject({ key: "google", via: "tracked" });
  });
  it("«не помню» and an unknown key stay unknown", () => {
    expect(normalizeSource({ channel: "web", howFound: "dont_remember" })).toMatchObject({ key: "unknown", via: "none" });
    expect(normalizeSource({ channel: "web", howFound: "nonsense" }).key).toBe("unknown");
  });
});

describe("chips", () => {
  it("both businesses have the common chips plus one own; every chip maps to a source; keys are unique per business", () => {
    for (const b of ["polar", "homestory"] as const) {
      const keys = HOW_FOUND_CHIPS[b].map((c) => c.key);
      expect(new Set(keys).size).toBe(keys.length);
      expect(keys).toEqual(expect.arrayContaining(["instagram", "google", "friends", "other", "dont_remember"]));
      for (const c of HOW_FOUND_CHIPS[b]) expect(SOURCE_KEYS).toContain(c.source);
    }
    expect(HOW_FOUND_CHIPS.polar.some((c) => c.key === "club_member")).toBe(true);
    expect(HOW_FOUND_CHIPS.homestory.some((c) => c.key === "designer")).toBe(true);
    expect(HOW_FOUND_CHIPS.polar.some((c) => c.key === "designer")).toBe(false);
    expect(chipByKey("designer")?.source).toBe("referral"); expect(allChips().length).toBeGreaterThan(9);
  });
  it("labels exist for every source key", () => { for (const k of SOURCE_KEYS) expect(SOURCE_LABEL[k]).toBeTruthy(); });
});
