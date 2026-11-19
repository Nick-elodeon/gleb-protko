/**
 * M0-3: business scope of «Маркетинг» (MARKETING-PLAN §1.1, §2.3). A manager of one business never gets the other one — by `?biz=` or by the
 * `gp_scope` cookie; «Оба» only for the owner; one-business users get no switch. Also: flags default OFF for new screens, tabs follow flags,
 * the menu item points at /marketing, existing URLs stay.
 */
import { describe, it, expect, vi } from "vitest";
import type { Session } from "@/lib/auth";
import type { Business, Job } from "@/lib/db/schema";

let cookieValue: string | undefined;
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (n: string) => (n === "gp_scope" && cookieValue ? { value: cookieValue } : undefined), set() {}, delete() {} }) }));

import { resolveMarketingScope, marketingScope, marketingOptions } from "@/lib/marketing/scope";
import { FEATURE_DEFAULTS, MARKETING_FLAGS, ADS_FLAGS } from "@/lib/auth/flags";
import { NAV_GROUPS, SECTIONS, sectionFor, ADS_TABS, visibleTabs } from "@/components/nav-config";

function sess(role: Session["role"], businesses: Business[] = ["polar", "homestory"], job: Job = role === "owner" ? "owner" : "manager"): Session {
  return { userId: "u1", role, name: role, job, businesses, flags: { finance: role === "owner", health: false, export: false, approve: false }, approveLimitCents: null, features: {} };
}
const owner = sess("owner"), mgrBoth = sess("manager"), mgrHs = sess("manager", ["homestory"]), mgrPolar = sess("manager", ["polar"]), smmPolar = sess("staff", ["polar"], "smm");

describe("resolveMarketingScope", () => {
  it("owner: URL wins, then cookie, default «Оба»; «all» is allowed", () => {
    expect(resolveMarketingScope(owner, "polar", "homestory").scope).toBe("polar");
    expect(resolveMarketingScope(owner, undefined, "homestory").scope).toBe("homestory");
    expect(resolveMarketingScope(owner, undefined, undefined).scope).toBe("all");
    const all = resolveMarketingScope(owner, "all", "polar");
    expect(all).toMatchObject({ scope: "all", biz: ["polar", "homestory"], isAll: true, options: ["polar", "homestory", "all"] });
  });

  it("manager of HomeStory never gets Polar: not by parameter, not by cookie, not by «all»", () => {
    for (const [param, cookie] of [["polar", undefined], [undefined, "polar"], ["polar", "polar"], ["all", "all"], ["all", "polar"], ["POLAR", "polar"], ["", "all"], ["polar,homestory", undefined]] as const) {
      const r = resolveMarketingScope(mgrHs, param, cookie);
      expect(r.scope, `${param}/${cookie}`).toBe("homestory");
      expect(r.biz, `${param}/${cookie}`).toEqual(["homestory"]);
      expect(r.options).toEqual([]); // one business: no switch, a static chip
      expect(r.isAll).toBe(false);
    }
    expect(resolveMarketingScope(mgrHs, "polar", undefined).replaced).toBe(true);
    expect(resolveMarketingScope(mgrHs, "homestory", undefined).replaced).toBe(false);
  });

  it("manager of Polar and SMM of Polar mirror it", () => {
    for (const s of [mgrPolar, smmPolar]) {
      expect(resolveMarketingScope(s, "homestory", "homestory")).toMatchObject({ scope: "polar", biz: ["polar"] });
      expect(resolveMarketingScope(s, "all", "all")).toMatchObject({ scope: "polar", biz: ["polar"] });
    }
  });

  it("manager with both businesses switches between them but never gets «Оба»", () => {
    expect(marketingOptions(mgrBoth)).toEqual(["polar", "homestory"]);
    expect(resolveMarketingScope(mgrBoth, "all", undefined)).toMatchObject({ scope: "polar", biz: ["polar"], isAll: false, replaced: true });
    expect(resolveMarketingScope(mgrBoth, undefined, "all").scope).toBe("polar"); // the global switch may have written «all»
    expect(resolveMarketingScope(mgrBoth, "homestory", "all")).toMatchObject({ scope: "homestory", biz: ["homestory"] });
  });

  it("garbage input falls back to the default and never throws", () => {
    expect(resolveMarketingScope(owner, "'; drop table", "<script>").scope).toBe("all");
    expect(resolveMarketingScope(mgrHs, null, null).scope).toBe("homestory");
  });
});

describe("marketingScope() reads the cookie and ?biz= on the server", () => {
  it("cookie gp_scope is only a view choice, not a right", async () => {
    cookieValue = "polar";
    expect((await marketingScope(mgrHs, undefined)).biz).toEqual(["homestory"]);
    expect((await marketingScope(owner, undefined)).biz).toEqual(["polar"]);
    expect((await marketingScope(owner, "homestory")).biz).toEqual(["homestory"]);
    expect((await marketingScope(owner, ["all", "polar"])).biz).toEqual(["polar", "homestory"]); // first value of a repeated parameter
    cookieValue = "all";
    expect((await marketingScope(mgrBoth, undefined)).scope).toBe("polar");
    expect((await marketingScope(owner, undefined)).scope).toBe("all");
    cookieValue = undefined;
  });
});

describe("flags and navigation (M0-3)", () => {
  it("read-only analytics screens are ON by default; anything that writes to a cabinet or collects tracking data is OFF", () => {
    expect(FEATURE_DEFAULTS["marketing.v2"]).toBe(true);
    for (const f of MARKETING_FLAGS) expect(FEATURE_DEFAULTS[f], f).toBe(true);
    const OFF = ["ads.protection", "ads.attribution"];
    for (const f of ADS_FLAGS) expect(FEATURE_DEFAULTS[f], f).toBe(!OFF.includes(f));
    for (const f of ["ads.actions", "ads.actions.google", "ads.protection", "ads.site_hits", "tracking.sites", "conversions.meta", "conversions.google", "ads.attribution"]) expect(FEATURE_DEFAULTS[f], f).toBe(false);
  });

  it("menu «Маркетинг» opens /marketing and still owns /content, /ads, /campaigns, /feedback", () => {
    const item = NAV_GROUPS.flatMap((g) => g.items).find((i) => i.id === "marketing")!;
    expect(item.href).toBe("/marketing");
    for (const p of ["/marketing", "/content", "/ads", "/campaigns", "/feedback"]) expect(item.match).toContain(p);
  });

  it("section tabs: Обзор, Контент, Реклама, Ассистент, Конкуренты, Защита, Рассылки, Отзывы; new ones sit behind flags; old URLs unchanged", () => {
    const sec = SECTIONS.find((s) => s.id === "marketing")!;
    expect(sec.tabs.map((t) => t.label)).toEqual(["Обзор", "Контент", "Реклама", "Ассистент", "Конкуренты", "Защита", "Рассылки", "Отзывы"]);
    expect(sec.tabs.map((t) => t.href)).toEqual(["/marketing", "/content", "/ads", "/marketing/assistant", "/marketing/competitors", "/marketing/protect", "/campaigns", "/feedback"]);
    expect(sec.tabs.filter((t) => t.flag).map((t) => t.flag)).toEqual(["marketing.assistant", "ads.competitors", "ads.protection"]);
    for (const p of ["/marketing", "/marketing/settings/targets", "/ads", "/ads/meta", "/ads/analysis", "/content", "/campaigns", "/feedback"]) expect(sectionFor(p)?.id, p).toBe("marketing");
    expect(sectionFor("/finance")?.id).toBe("money");
  });

  it("Ads sub-tabs: Meta and Google appear only with their flags; the old four stay", () => {
    const off = visibleTabs(ADS_TABS, { "ads.analysis": true });
    expect(off.map((t) => t.href)).toEqual(["/ads", "/ads/ads", "/ads/analysis", "/ads/history"]);
    expect(visibleTabs(ADS_TABS, { "ads.analysis": true, "ads.meta": true, "ads.google": true }).map((t) => t.href)).toEqual(["/ads", "/ads/ads", "/ads/analysis", "/ads/history", "/ads/meta", "/ads/google"]);
  });
});
