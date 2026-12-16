/** Public legal pages (16.12, Meta App Review): no session, three languages, company footer, working links, deletion status. */
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { middleware } from "@/middleware";
import { LegalDocument, LEGAL_PATH } from "@/lib/legal/render";
import { legalContent } from "@/lib/legal/content";
import { COMPANY } from "@/lib/legal/company";
import { LEGAL_LANGS, resolveLegalLang } from "@/lib/legal/lang";
import { panelUrl } from "@/lib/http";

const KINDS = ["privacy", "terms", "deletion"] as const;
const html = (k: (typeof KINDS)[number], l: (typeof LEGAL_LANGS)[number], code?: string) => renderToStaticMarkup(<LegalDocument kind={k} lang={l} code={code} />);

describe("public access", () => {
  for (const p of ["/privacy", "/terms", "/data-deletion", "/data-deletion?code=0123456789abcdef", "/privacy?lang=en"]) {
    it(`${p} opens without a session`, async () => {
      const r = await middleware(new NextRequest(`http://localhost${p}`));
      expect(r.headers.get("location")).toBeNull();
      expect(r.status).toBe(200);
    });
  }
  it("the panel stays closed", async () => {
    expect((await middleware(new NextRequest("http://localhost/inbox"))).status).toBe(307);
    expect((await middleware(new NextRequest("http://localhost/privacy-admin"))).status).toBe(307);
  });
});

describe("language choice", () => {
  it("?lang= wins, then Accept-Language, otherwise English", () => {
    expect(resolveLegalLang("en", "ru,lv;q=0.8")).toBe("en");
    expect(resolveLegalLang(undefined, "lv-LV,lv;q=0.9,en;q=0.5")).toBe("lv");
    expect(resolveLegalLang(undefined, "de,ru;q=0.7")).toBe("ru");
    expect(resolveLegalLang(undefined, "en;q=0.4,lv;q=0.9")).toBe("lv");
    expect(resolveLegalLang(undefined, "de-DE,fr")).toBe("en");
    expect(resolveLegalLang(undefined, null)).toBe("en");
    expect(resolveLegalLang("xx", "ru")).toBe("ru");
  });
});

describe("content", () => {
  it("all three languages have the same sections and every placeholder is known", () => {
    for (const k of KINDS) {
      const shapes = LEGAL_LANGS.map((l) => legalContent(l)[k].sections.map((s) => [s.p?.length ?? 0, s.ul?.length ?? 0, s.p2?.length ?? 0].join("/")).join(","));
      expect(new Set(shapes).size).toBe(1);
    }
    for (const l of LEGAL_LANGS) for (const k of KINDS) {
      const texts = JSON.stringify(legalContent(l)[k]).replace(/\\"/g, "'");
      const ph = texts.match(/\{[a-z:]+\}/g) ?? [];
      expect(ph.every((x) => /^\{(email|code|link:(privacy|terms|deletion|dvi))\}$/.test(x))).toBe(true);
    }
  });
  it("the facts of the business are right and nothing is a placeholder", () => {
    for (const l of LEGAL_LANGS) {
      const t = JSON.stringify(legalContent(l));
      expect(t).toContain("44103132266");
      expect(t).toContain("LV44103132266");
      expect(t).toContain("Brīvības iela 148A-2");
      expect(t).not.toMatch(/TODO|lorem|example\.(com|lv)/i);
      expect(t).not.toMatch(/OpenAI|Anthropic|Claude|GPT|ElevenLabs/i); // the AI vendor is never named
    }
    expect(legalContent("en").privacy.title).toBe("Privacy Policy");
  });
  it("retention in the policy matches the defaults of the code", async () => {
    const { normalizeRetention } = await import("@/lib/data/retention-config");
    const d = normalizeRetention({});
    expect([d.leadsMonths, d.conversationsMonths, d.waiversMonths, d.requestDays]).toEqual([24, 36, 12, 30]);
    const en = JSON.stringify(legalContent("en").privacy);
    expect(en).toContain("24 months"); expect(en).toContain("36 months"); expect(en).toContain("12 months"); expect(en).toContain("30 days");
  });
});

describe("render", () => {
  for (const l of LEGAL_LANGS) for (const k of KINDS) {
    it(`${k} / ${l}: title, update date, company footer, language switch, links`, () => {
      const h = html(k, l);
      const c = legalContent(l);
      expect(h).toContain(`<html`.slice(0, 0) + `lang="${l}"`);
      expect(h).toContain(c[k].title);
      expect(h).toContain("16");
      for (const v of [COMPANY.name, COMPANY.regNo, COMPANY.vat, COMPANY.address, COMPANY.email]) expect(h).toContain(v);
      expect(h).toContain(`href="mailto:${COMPANY.email}"`);
      for (const m of LEGAL_LANGS) expect(h).toContain(`href="${LEGAL_PATH[k]}?lang=${m}"`);
      for (const p of KINDS) expect(h).toContain(`href="${LEGAL_PATH[p]}?lang=${l}"`);
      expect(h).not.toMatch(/\{(email|code|link:[a-z]+)\}/);
    });
  }
  it("the privacy page links the deletion page and the supervisory authority", () => {
    const h = html("privacy", "en");
    expect(h).toContain('href="/data-deletion?lang=en"');
    expect(h).toContain("https://www.dvi.gov.lv/");
    expect(h).toContain("Datu valsts inspekcija");
  });
  it("English says «Last updated: 16 December 2026»", () => { expect(html("privacy", "en")).toContain("Last updated: 16 December 2026"); });
  it("deletion page: status only with a code; a valid code is shown, a bad one is «not found»", () => {
    expect(html("deletion", "en")).not.toContain(legalContent("en").deletion.statusTitle);
    const ok = html("deletion", "en", "0123456789abcdef");
    expect(ok).toContain(legalContent("en").deletion.statusTitle);
    expect(ok).toContain("0123456789abcdef");
    const bad = html("deletion", "en", "<script>x</script>");
    expect(bad).not.toContain("<script>x");
    expect(bad).toContain("could not find");
  });
});

describe("Meta callback → real public status page", () => {
  it("deletionStatusUrl points to /data-deletion on APP_URL, and the old API link redirects there", async () => {
    const { deletionStatusUrl } = await import("@/lib/content/publish/oauth");
    const u = new URL(deletionStatusUrl("0123456789abcdef"));
    expect(u.pathname).toBe("/data-deletion");
    expect(u.searchParams.get("code")).toBe("0123456789abcdef");
    const route = await import("@/app/api/integrations/meta/data-deletion/route");
    const r = await route.GET(new Request("http://x/api/integrations/meta/data-deletion?code=0123456789abcdef"));
    expect(r.status).toBe(308);
    const to = new URL(r.headers.get("location")!);
    expect(to.pathname).toBe("/data-deletion");
    expect(to.searchParams.get("code")).toBe("0123456789abcdef");
  });
});

describe("second panel host", () => {
  const was = process.env.APP_URL;
  it("a request that came through panel.homestory-riga.com stays on it; anything else goes to APP_URL", () => {
    process.env.APP_URL = "https://panel.example.lv";
    const via = (host: string) => panelUrl("/login", new Request("http://localhost:3000/x", { headers: { "x-forwarded-host": host } })).origin;
    expect(via("panel.homestory-riga.com")).toBe("https://panel.homestory-riga.com");
    expect(via("panel.example.lv")).toBe("https://panel.example.lv");
    expect(via("evil.example")).toBe("https://panel.example.lv");
    process.env.APP_URL = was;
  });
});
