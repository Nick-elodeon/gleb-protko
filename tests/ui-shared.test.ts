import { describe, expect, it, vi, afterEach } from "vitest";
import { api, ApiError, OFFLINE_TEXT, errorMessage } from "@/lib/api-client";
import { rigaLocalToIso, toRigaLocalInput, fmtDateTime } from "@/components/ui/datetime";
import { phoneDigits, waHref, telHref } from "@/components/ui/contact-link";

afterEach(() => vi.unstubAllGlobals());
const respond = (status: number, body: unknown) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));

describe("api()", () => {
  it("сеть: понятный текст", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    await expect(api("/x")).rejects.toMatchObject({ kind: "network", message: OFFLINE_TEXT });
  });
  it("401/403/404/500", async () => {
    respond(401, { error: "Нужно войти" }); await expect(api("/x")).rejects.toMatchObject({ kind: "auth" });
    respond(403, {}); await expect(api("/x")).rejects.toMatchObject({ kind: "forbidden" });
    respond(404, {}); await expect(api("/x")).rejects.toMatchObject({ kind: "not_found" });
    respond(500, { error: "Внутренняя ошибка" }); await expect(api("/x")).rejects.toThrow(/Сбой на сервере/);
  });
  it("валидация: текст сервера или поле", async () => {
    respond(400, { error: "Телефон уже есть у другого клиента" }); await expect(api("/x")).rejects.toThrow("Телефон уже есть у другого клиента");
    respond(400, { error: "Неверные данные", issues: [{ path: ["title"], message: "Invalid input" }] });
    await expect(api("/x")).rejects.toThrow(/«title»/);
  });
  it("успех возвращает JSON; errorMessage", async () => {
    respond(200, { ok: 1 }); expect(await api("/x")).toEqual({ ok: 1 });
    expect(errorMessage(new ApiError("текст", 400, "validation"))).toBe("текст");
    expect(errorMessage(null)).toMatch(/Обновите/);
  });
});

describe("Riga date-time", () => {
  it("лето UTC+3, зима UTC+2, независимо от зоны процесса", () => {
    expect(rigaLocalToIso("2026-07-15T14:30")).toBe("2026-07-15T11:30:00.000Z");
    expect(rigaLocalToIso("2026-11-20T14:00")).toBe("2026-11-20T12:00:00.000Z");
    expect(toRigaLocalInput("2026-07-15T11:30:00.000Z")).toBe("2026-07-15T14:30");
  });
  it("переход на летнее время (29 марта 2026)", () => {
    expect(rigaLocalToIso("2026-03-29T02:59")).toBe("2026-03-29T00:59:00.000Z");
    expect(rigaLocalToIso("2026-03-29T04:00")).toBe("2026-03-29T01:00:00.000Z");
    expect(rigaLocalToIso("2026-10-25T12:00")).toBe("2026-10-25T10:00:00.000Z");
  });
  it("мусор -> null; формат 24 ч", () => {
    expect(rigaLocalToIso("")).toBeNull();
    expect(rigaLocalToIso("вчера")).toBeNull();
    expect(fmtDateTime("2026-07-15T19:05:00.000Z", { year: true })).toMatch(/22:05/);
    expect(fmtDateTime("2026-07-15T19:05:00.000Z", { year: true })).not.toMatch(/PM|AM/);
  });
});

describe("ContactLink helpers", () => {
  it("латвийский номер без кода получает 371", () => {
    expect(phoneDigits("26123456")).toBe("37126123456");
    expect(phoneDigits("+371 2612 3456")).toBe("37126123456");
    expect(phoneDigits("0037126123456")).toBe("37126123456");
    expect(phoneDigits("12")).toBeNull();
    expect(phoneDigits(null)).toBeNull();
  });
  it("wa.me и tel", () => {
    expect(waHref("26123456", "Привет, это Глеб")).toBe("https://wa.me/37126123456?text=%D0%9F%D1%80%D0%B8%D0%B2%D0%B5%D1%82%2C%20%D1%8D%D1%82%D0%BE%20%D0%93%D0%BB%D0%B5%D0%B1");
    expect(telHref("+371 26123456")).toBe("tel:+37126123456");
    expect(telHref("abc")).toBeNull();
  });
});
