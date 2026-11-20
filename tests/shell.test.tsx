import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { aiStatusView, type AiStatusModel } from "@/components/shell/ai-status";
import { IntegrationBanner, bannerText } from "@/components/shell/integration-banner";
import { issuesFrom } from "@/components/shell/issues";
import { stopText, parseStop } from "@/components/shell/stop-store";
import { STOP_DIALOG, RELEASE_HREF } from "@/components/shell/stop-all-button";
import { StopStrip } from "@/components/shell/stop-strip";
import { ErrorView, ERROR_COPY, NOT_FOUND_COPY } from "@/components/shell/error-view";
import NotFound from "@/app/not-found";
import GlobalError from "@/app/global-error";
import Loading from "@/app/(app)/loading";
import { normalizeLocale } from "@/lib/locale";

const M: AiStatusModel = { connected: true, paused: false, monthlyCents: 2000, spentMonthCents: 310, usedPercent: 15.5, alertPercent: 80 };

describe("ИИ-статус в шапке (§4.1)", () => {
  it("работает: расход из лимита", () => {
    const v = aiStatusView(M);
    expect(v).toMatchObject({ tone: "ok", glyph: "●" });
    expect(v.text.replace(/\u00a0/g, " ")).toBe("ИИ работает · 3,10 € из 20 €");
    expect(v.href).toBe("/autopilot/ai");
  });
  it("с 80 % — «осталось N %»", () => {
    const v = aiStatusView({ ...M, spentMonthCents: 1700, usedPercent: 85 });
    expect(v).toMatchObject({ tone: "warn", text: "ИИ: осталось 15 %" });
  });
  it("пауза, лимит исчерпан (со ссылкой «Поднять лимит?»), нет ключа", () => {
    expect(aiStatusView({ ...M, paused: true })).toMatchObject({ tone: "warn", glyph: "■", text: "ИИ на паузе" });
    const out = aiStatusView({ ...M, spentMonthCents: 2000, usedPercent: 100 });
    expect(out).toMatchObject({ tone: "bad", text: "Лимит ИИ исчерпан — работают только правила", cta: { label: "Поднять лимит?" } });
    expect(aiStatusView({ ...M, connected: false })).toMatchObject({ tone: "muted", glyph: "○", text: "ИИ не подключён" });
  });
  it("стоп перекрывает всё", () => {
    const stop = { active: true, since: "2026-11-18T12:02:00Z", by: { name: "Глеб" } };
    const v = aiStatusView({ ...M, paused: true }, stop);
    expect(v.tone).toBe("bad");
    expect(v.text).toMatch(/^Всё остановлено с \d\d:\d\d \(Глеб\)$/);
  });
  it("пороги с нулевым лимитом не ломаются", () => {
    expect(aiStatusView({ ...M, monthlyCents: 0, spentMonthCents: 0, usedPercent: 0 }).tone).toBe("ok");
  });
});

describe("Стоп всё", () => {
  it("парсинг ответа П6 и тексты", () => {
    expect(parseStop({ ok: true, state: { active: true, since: "2026-11-18T12:02:00Z", by: { id: "1", name: "Глеб" }, contours: {} } })).toEqual({ active: true, since: "2026-11-18T12:02:00Z", by: { id: "1", name: "Глеб" } });
    expect(parseStop({ state: { active: false, since: null, by: null } })).toEqual({ active: false, since: null, by: null });
    expect(parseStop({ error: "x" })).toBeNull();
    expect(parseStop(null)).toBeNull();
    expect(stopText({ active: false, since: null, by: null })).toBeNull();
    expect(stopText(null)).toBeNull();
  });
  it("диалог: что встанет и кто снимет (§4.1)", () => {
    expect(STOP_DIALOG.title).toBe("Остановить всё?");
    expect(STOP_DIALOG.text).toContain("ИИ, сообщения клиентам, публикации и изменения рекламы встанут на паузу");
    expect(STOP_DIALOG.text).toContain("только владелец.");
    expect([STOP_DIALOG.confirm, STOP_DIALOG.cancel]).toEqual(["Остановить всё", "Отмена"]);
    expect(RELEASE_HREF).toBe("/autopilot?tab=limits");
  });
  it("полоса не рисуется, пока состояние неизвестно или стопа нет", () => { expect(renderToStaticMarkup(<StopStrip />)).toBe(""); });
});

describe("плашка сбоя интеграции", () => {
  const now = new Date("2026-11-20T10:00:00Z");
  const h = (n: number) => new Date(now.getTime() - n * 3_600_000);
  it("сломано > истёк > не обновляется; одно имя — одна запись", () => {
    const out = issuesFrom([
      { provider: "meta_ads", status: "active", health: "ok", checkedAt: h(30), expiresAt: null, updatedAt: h(1) },
      { provider: "google_ads", status: "broken", health: "broken", checkedAt: h(3), expiresAt: null, updatedAt: h(3) },
      { provider: "google_oauth", status: "active", health: "ok", checkedAt: h(1), expiresAt: h(2), updatedAt: h(1) },
      { provider: "serp", status: "active", health: "ok", checkedAt: h(2), expiresAt: null, updatedAt: h(2) },
    ], [
      { channel: "instagram", health: "ok", tokenExpiresAt: h(5), checkedAt: h(1), updatedAt: h(1) },
      { channel: "facebook", health: "broken", tokenExpiresAt: null, checkedAt: null, updatedAt: h(9) },
    ], now);
    expect(out.map((i) => [i.name, i.kind])).toEqual([["Facebook", "broken"], ["Google Ads", "broken"], ["Google", "expired"], ["Instagram", "expired"]]);
  });
  it("реклама: старая проверка токена — не повод; кабинет без привязки и остановившаяся загрузка — повод", () => {
    const cred = [{ provider: "meta_ads", status: "active", health: "ok", checkedAt: h(30), expiresAt: null, updatedAt: h(30) }];
    expect(issuesFrom(cred, [], now, [{ platform: "meta", syncEnabled: true, lastOkAt: h(2) }])).toEqual([]);
    expect(issuesFrom(cred, [], now, [{ platform: "meta", syncEnabled: false, lastOkAt: h(30) }]).map((i) => [i.name, i.kind])).toEqual([["Реклама Meta", "unbound"]]);
    expect(issuesFrom([], [], now, [{ platform: "google", syncEnabled: true, lastOkAt: h(40) }]).map((i) => [i.name, i.kind])).toEqual([["Реклама Google", "stale"]]);
    expect(bannerText([{ key: "x", name: "Реклама Meta", kind: "unbound", since: null }])).toBe("Реклама Meta: кабинет не привязан к бизнесу, данные не читаются. Числа ниже могут быть устаревшими.");
  });
  it("здоровые подключения плашку не рисуют", () => {
    expect(issuesFrom([{ provider: "meta_ads", status: "active", health: "ok", checkedAt: h(2), expiresAt: null, updatedAt: h(2) }], [], now)).toEqual([]);
    expect(renderToStaticMarkup(<IntegrationBanner issues={[]} />)).toBe("");
  });
  it("текст и действия", () => {
    const issues = [{ key: "a", name: "Meta", kind: "stale" as const, since: "2026-11-18T09:00:00Z" }, { key: "b", name: "Instagram", kind: "broken" as const, since: null }];
    expect(bannerText(issues)).toBe("Meta: данные не обновляются с 18.11. Числа ниже могут быть устаревшими. Ещё: Instagram.");
    const html = renderToStaticMarkup(<IntegrationBanner issues={issues} />);
    expect(html).toContain("Проверить загрузку"); expect(html).toContain("Передать исполнителю"); expect(html).toContain('role="status"');
  });
});

describe("сбой и «не найдено» по-русски, с действием", () => {
  it("ErrorView: причина, «Попробовать снова», «На главную», код сбоя", () => {
    const html = renderToStaticMarkup(<ErrorView error={Object.assign(new Error("boom"), { digest: "abc123" })} reset={vi.fn()} />);
    expect(html).toContain(ERROR_COPY.title); expect(html).toContain(ERROR_COPY.retry); expect(html).toContain(ERROR_COPY.home);
    expect(html).toContain("abc123"); expect(html).toContain('role="alert"');
    expect(html).not.toContain("boom");
  });
  it("ErrorView без кода не пишет «Код сбоя»", () => { expect(renderToStaticMarkup(<ErrorView error={new Error("x")} reset={() => {}} />)).not.toContain(ERROR_COPY.code); });
  it("404: текст, «На главную», «Все разделы»", () => {
    const html = renderToStaticMarkup(<NotFound />);
    expect(html).toContain(NOT_FOUND_COPY.title); expect(html).toContain('href="/"'); expect(html).toContain('href="/more"');
    expect(html).not.toMatch(/\b404\b|not found/i);
  });
  it("global-error: свой html lang=ru, кнопка, без английского", () => {
    const html = renderToStaticMarkup(<GlobalError error={Object.assign(new Error("x"), { digest: "d1" })} reset={() => {}} />);
    expect(html).toContain('<html lang="ru"'); expect(html).toContain("Попробовать снова"); expect(html).toContain("d1");
    expect(html).not.toMatch(/something went wrong|try again|error/i);
  });
  it("loading: скелет с подписью для читалки", () => { const html = renderToStaticMarkup(<Loading />); expect(html).toContain('aria-busy="true"'); expect(html).toContain("Загрузка"); });
});

describe("html lang из языка пользователя", () => {
  it("ru и lv; чужое и пустое — ru", () => {
    expect(normalizeLocale("lv")).toBe("lv"); expect(normalizeLocale("LV-lv")).toBe("lv"); expect(normalizeLocale("ru")).toBe("ru");
    expect(normalizeLocale("en")).toBe("ru"); expect(normalizeLocale("")).toBe("ru"); expect(normalizeLocale(undefined)).toBe("ru");
  });
});
