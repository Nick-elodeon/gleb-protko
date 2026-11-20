/** П9: /settings владельца при ui.owner_v2 — карточки без имён переменных и адресов вебхуков (03-spec §10.2). */
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {} }), usePathname: () => "/settings", useSearchParams: () => new URLSearchParams() }));

import { ConnectionCards, TechPanel, connectionCards, type ConnInput } from "@/components/settings/connections";
import { isExecutorEmail, parseExecutors } from "@/lib/crm/executor";

const NONE: ConnInput = { ai: false, telegram: false, metaAds: false, googleAds: false, altegio: false, email: false, twoFa: false, instagram: { connected: false } };
const ALL: ConnInput = { ai: true, telegram: true, metaAds: true, googleAds: true, altegio: true, email: true, twoFa: true, instagram: { connected: true, handle: "polar.riga", until: "20.01.2027" } };
const SHOUT = /[A-Z_]{6,}/;

describe("карточки подключений владельца", () => {
  it("семь карточек: ИИ, Telegram, Instagram/Facebook, Meta, Google, Altegio, почта (2FA убран 20.11)", () => {
    expect(connectionCards(NONE).map((c) => c.key)).toEqual(["ai", "telegram", "instagram", "meta_ads", "google_ads", "altegio", "email"]);
  });

  for (const [name, input] of [["ничего не подключено", NONE], ["всё подключено", ALL]] as const) {
    it(`${name}: нет ни одного /[A-Z_]{6,}/ и адреса вебхука`, () => {
      const html = renderToStaticMarkup(<ConnectionCards cards={connectionCards(input)} />);
      expect(html).not.toMatch(SHOUT);
      expect(html).not.toMatch(/webhook|\/api\//i);
      expect(html).not.toMatch(/https?:\/\//);
    });
  }

  it("«Подключено ✓» и «Подключить» по состоянию", () => {
    const off = renderToStaticMarkup(<ConnectionCards cards={connectionCards(NONE)} />);
    const on = renderToStaticMarkup(<ConnectionCards cards={connectionCards(ALL)} />);
    expect(off).toContain("Не подключено");
    expect(off).toContain("Подключить");
    expect(off).toContain("Подключено 0 из 7");
    expect(on).toContain("Подключено 7 из 7");
    expect(on).toContain("@polar.riga");
    expect(on).not.toContain("Не подключено");
    expect(on.match(/✓/g)?.length).toBe(7);
  });

  it("то, что подключает настройщик, ведёт к просьбе, а не к форме ключа", () => {
    const tg = connectionCards(NONE).find((c) => c.key === "telegram")!;
    expect(tg.cta?.label).toBe("Попросить настройщика");
  });
});

describe("«Для настройщика»", () => {
  it("свёрнуто по умолчанию и содержит имена переменных и адреса", () => {
    const html = renderToStaticMarkup(<TechPanel rows={[{ name: "Почта", ok: false, hint: "POSTMARK_TOKEN, EMAIL_FROM_POLAR" }]} hooks={[{ name: "Altegio", url: "https://x.example/api/webhooks/altegio" }]} />);
    expect(html).toMatch(/<details(?![^>]*\bopen\b)/);
    expect(html).toContain("Для настройщика");
    expect(html).toMatch(SHOUT);
    expect(html).toContain("/api/webhooks/altegio");
  });

  it("страница показывает панель только исполнителю, а имена переменных вне панели не стоят", () => {
    const src = readFileSync("src/app/(app)/settings/page.tsx", "utf8");
    const v2 = src.slice(src.indexOf("if (v2) {"), src.indexOf("return (\n    <div className=\"mx-auto max-w-5xl space-y-6\">\n      <header><h1 className=\"h1\">Настройки</h1></header>\n\n      <section id=\"integrations\""));
    expect(v2).toContain("{executor && (");
    const outside = v2.slice(0, v2.indexOf("{executor && ("));
    expect(outside).not.toMatch(SHOUT);
    expect(outside).not.toContain("webhooks");
  });

  it("исполнитель: список почт в настройке executors", () => {
    expect(parseExecutors({ emails: [" Nikolai@Example.com ", 5] })).toEqual(["nikolai@example.com"]);
    expect(parseExecutors(["a@b.c"])).toEqual(["a@b.c"]);
    expect(parseExecutors(null)).toEqual([]);
    expect(isExecutorEmail("NIKOLAI@example.com", ["nikolai@example.com"])).toBe(true);
    expect(isExecutorEmail("gleb@example.com", ["nikolai@example.com"])).toBe(false);
    expect(isExecutorEmail(null, ["a@b.c"])).toBe(false);
  });
});
