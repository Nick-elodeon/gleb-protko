/** M5-1/M5-2: the DataForSEO answer → our items, through the fake fetch (no network). */
import { describe, it, expect, afterEach } from "vitest";
import { parseDataForSeo, dataforseo } from "@/lib/competitors/serp/dataforseo";
import { normalizeDomain, domainMatches, matchBase } from "@/lib/competitors/domain";
import { setIntegrationFetch } from "@/lib/integrations/http";
import { DFS_ANSWER, DFS_NO_ADS, DFS_AUTH_ERR } from "./fixtures/competitors/serp";

afterEach(() => setIntegrationFetch(null));

describe("parseDataForSeo", () => {
  const p = parseDataForSeo(DFS_ANSWER);
  it("splits ads above and below the first organic, organic, local pack; drops items without a domain and unknown types", () => {
    expect(p.items.map((i) => `${i.block}:${i.domain}:${i.position}`)).toEqual(["ad_top:miers.lv:1", "ad_top:icebath.lv:2", "organic:polar.lv:1", "organic:wiki.org:2", "ad_bottom:late.lv:3", "local_pack:local.lv:1"]);
    expect(p.hasAdBlock).toBe(true);
  });
  it("cost comes from the answer in micros of a dollar", () => { expect(p.costMicros).toBe(2100); });
  it("an answer without ads has no ad block; garbage does not throw", () => {
    expect(parseDataForSeo(DFS_NO_ADS).hasAdBlock).toBe(false);
    for (const g of [null, undefined, {}, { tasks: [] }, { tasks: [{ result: [] }] }, "x", 5]) expect(parseDataForSeo(g).items).toEqual([]);
  });
});

describe("domains", () => {
  it("normalizes urls, www, case, ports, paths", () => {
    expect(normalizeDomain("https://WWW.Miers.LV:443/ledus?x=1")).toBe("miers.lv"); expect(normalizeDomain("miers.lv/")).toBe("miers.lv"); expect(normalizeDomain("")).toBe("");
  });
  it("a subdomain matches its base, a lookalike does not", () => {
    expect(domainMatches("shop.miers.lv", "miers.lv")).toBe(true); expect(domainMatches("notmiers.lv", "miers.lv")).toBe(false);
    expect(matchBase("a.icebath.lv", ["miers.lv", "icebath.lv"])).toBe("icebath.lv"); expect(matchBase("x.lv", ["miers.lv"])).toBeNull();
  });
});

describe("the adapter over a fake fetch", () => {
  const auth = { login: "me@x.lv", password: "s3cret-pass" };
  const q = { keyword: "ledus", lang: "lv", location: "Riga,Latvia", device: "mobile" as const };
  it("posts Basic auth to the live advanced endpoint and parses the answer", async () => {
    const seen: { url: string; auth: string | null; body: string }[] = [];
    setIntegrationFetch((async (url: string, init: RequestInit) => { seen.push({ url: String(url), auth: new Headers(init.headers).get("authorization"), body: String(init.body) }); return new Response(JSON.stringify(DFS_ANSWER), { status: 200, headers: { "content-type": "application/json" } }); }) as never);
    const r = await dataforseo.query(q, auth);
    expect(seen[0]!.url).toBe("https://api.dataforseo.com/v3/serp/google/organic/live/advanced");
    expect(seen[0]!.auth).toBe(`Basic ${Buffer.from("me@x.lv:s3cret-pass").toString("base64")}`);
    expect(JSON.parse(seen[0]!.body)[0]).toMatchObject({ keyword: "ledus", location_name: "Riga,Latvia", language_code: "lv", device: "mobile" });
    expect(r.items.length).toBe(6); expect(r.costMicros).toBe(2100);
  });
  it("an error code of the provider becomes an error without the password in the message", async () => {
    setIntegrationFetch((async () => new Response(JSON.stringify(DFS_AUTH_ERR), { status: 200, headers: { "content-type": "application/json" } })) as never);
    const e = await dataforseo.query(q, auth).catch((x) => x as Error);
    expect(e).toBeInstanceOf(Error); expect(String((e as Error).message)).not.toContain("s3cret-pass");
  });
});
