/**
 * Клиент вебхука Bitrix24 (0059): только чтение (жёсткий список методов), ≤2 запросов в секунду, пачки до 50, ожидание при
 * 503 QUERY_LIMIT_EXCEEDED и 429 OPERATION_TIME_LIMIT, адрес с ключом не попадает в ошибки. Сеть — подставной fetch.
 */
import { describe, it, expect, vi } from "vitest";
import {
  ALLOWED_METHODS, BATCH_MAX, BitrixAuthError, BitrixError, BitrixForbiddenMethod, BitrixLimitError, BitrixRest, BitrixScopeError, WebhookUrlError,
  isAllowedMethod, maskWebhook, parseWebhookUrl, phpQuery,
} from "@/lib/import/bitrix/rest";
import { HOOK, KEY, createPortal } from "./fixtures/bitrix/portal-server";

const mk = (portal = createPortal(), extra: Partial<ConstructorParameters<typeof BitrixRest>[0]> = {}) => {
  const sleeps: number[] = [];
  const rest = new BitrixRest({ base: HOOK, fetch: portal.fetch, sleep: async (ms) => { sleeps.push(ms); }, ...extra });
  return { rest, sleeps, portal };
};
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(body, { status, headers });

describe("адрес вебхука", () => {
  it("принимает только https и портал bitrix24, ключ маскируется", () => {
    const p = parseWebhookUrl(`  ${HOOK} `);
    expect(p).toMatchObject({ host: "homestory.bitrix24.ru", userId: "12", key: KEY, base: HOOK });
    expect(maskWebhook(p)).toBe("homestory.bitrix24.ru/rest/12/••••1234");
    expect(maskWebhook(p)).not.toContain(KEY);
    for (const bad of ["http://homestory.bitrix24.ru/rest/1/abcdefgh1234/", "https://evil.example.com/rest/1/abcdefgh1234/", "https://homestory.bitrix24.ru.evil.com/rest/1/abcdefgh1234/",
      "https://homestory.bitrix24.ru/rest/1/short/", "https://homestory.bitrix24.ru/rest/x/abcdefgh1234/", "https://homestory.bitrix24.ru/rest/1/abcdefgh1234/crm.deal.add.json", "", "ключ"]) {
      expect(() => parseWebhookUrl(bad), bad).toThrow(WebhookUrlError);
    }
  });
});

describe("только чтение: жёсткий список методов", () => {
  it("всё записывающее отклоняется ДО запроса: fetch не вызывается", async () => {
    const { rest, portal } = mk();
    const fetchSpy = vi.fn(portal.fetch);
    const r2 = new BitrixRest({ base: HOOK, fetch: fetchSpy as typeof fetch, sleep: async () => {} });
    for (const m of ["crm.deal.add", "crm.deal.update", "crm.contact.delete", "crm.lead.add", "crm.timeline.comment.add", "crm.activity.add", "disk.file.delete", "imopenlines.session.finish", "im.message.add", "user.add", "batch", "crm.deal.list.add", "", "crm.deal.get ", "CRM.DEAL.UPDATE", "../crm.deal.list"]) {
      await expect(r2.call(m), m).rejects.toBeInstanceOf(BitrixForbiddenMethod);
    }
    await expect(rest.batch([{ key: "a", method: "crm.deal.list" }, { key: "b", method: "crm.deal.delete", params: { id: 1 } }])).rejects.toBeInstanceOf(BitrixForbiddenMethod);
    await expect(r2.batch([{ key: "x", method: "crm.contact.update" }])).rejects.toBeInstanceOf(BitrixForbiddenMethod);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(portal.calls).toHaveLength(0);
  });
  it("в списке только list / get / fields (и profile, scope)", () => {
    for (const m of ALLOWED_METHODS) expect(isAllowedMethod(m), m).toBe(true);
    for (const m of ALLOWED_METHODS) expect(/(^|\.)(list|get|fields)$|^(profile|scope)$/i.test(m), m).toBe(true);
    for (const m of ALLOWED_METHODS) expect(/\.(add|update|delete|set|send|start|finish|join|open|remove|bind|register|install|run)\b/i.test(m), m).toBe(false);
  });
});

describe("запросы", () => {
  it("читает результат, next и total", async () => {
    const { rest } = mk(createPortal({ pageSize: 1 }));
    const r = await rest.call<{ ID: string }[]>("crm.deal.list", { order: { ID: "ASC" } });
    expect(r.result.map((x) => x.ID)).toEqual(["101"]);
    expect(r.total).toBe(2);
    expect(r.next).toBe(1);
  });
  it("не чаще двух запросов в секунду: между запросами ≥ 500 мс", async () => {
    let t = 1_000_000;
    const sleeps: number[] = [];
    const rest = new BitrixRest({ base: HOOK, fetch: createPortal().fetch, now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms; } });
    for (let i = 0; i < 5; i++) await rest.call("user.get");
    // первый — без ожидания, остальные четыре ждут полный интервал
    expect(sleeps).toEqual([500, 500, 500, 500]);
    expect(rest.requests).toBe(5);
  });
  it("пачка: до 50 вызовов одним запросом, результаты и ошибки по ключам, параметры в строке запроса PHP", async () => {
    const { rest, portal } = mk();
    const res = await rest.batch([
      { key: "r101", method: "crm.deal.productrows.get", params: { id: "101" } },
      { key: "r102", method: "crm.deal.productrows.get", params: { id: "102" } },
      { key: "c", method: "crm.timeline.comment.list", params: { filter: { ENTITY_ID: "101", ENTITY_TYPE: "deal" } } },
      { key: "bad", method: "crm.type.list" , params: {} },
    ]);
    expect((res.get("r101")!.result as unknown[]).length).toBe(2);
    expect(res.get("r102")!.result).toEqual([]);
    expect((res.get("c")!.result as unknown[]).length).toBe(1);
    expect(portal.calls.filter((c) => c.method === "batch")).toHaveLength(1);
    const inner = portal.calls.find((c) => c.method === "crm.timeline.comment.list")!;
    expect(inner.params).toMatchObject({ filter: { ENTITY_ID: "101", ENTITY_TYPE: "deal" } });
    expect(phpQuery({ filter: { ">ID": 5 }, select: ["*", "UF_*"], start: -1, f: true })).toBe("filter%5B%3EID%5D=5&select%5B%5D=*&select%5B%5D=UF_*&start=-1&f=Y");
    await expect(rest.batch(Array.from({ length: BATCH_MAX + 1 }, (_, i) => ({ key: `k${i}`, method: "user.get" })))).rejects.toThrow(/не больше 50/);
  });
  it("ошибка одного вызова в пачке — в записи его ключа, остальные читаются", async () => {
    const { rest, portal } = mk();
    portal.script.set("crm.item.fields", () => ({ error: "ENTITY_TYPE_NOT_FOUND", error_description: `нет типа ${HOOK}` }));
    const res = await rest.batch([{ key: "ok", method: "user.get" }, { key: "no", method: "crm.item.fields", params: { entityTypeId: 1 } }]);
    expect(res.get("ok")!.error).toBeUndefined();
    expect(res.get("no")!.error!.code).toBe("ENTITY_TYPE_NOT_FOUND");
    expect(JSON.stringify(res.get("no"))).not.toContain(KEY);
  });
});

describe("лимиты Bitrix24", () => {
  it("503 QUERY_LIMIT_EXCEEDED: ждёт с нарастающей паузой и повторяет, пока не получится", async () => {
    const { rest, portal, sleeps } = mk();
    portal.script.set("user.get", (n) => (n <= 3 ? json({ error: "QUERY_LIMIT_EXCEEDED", error_description: "Too many requests" }, 503) : null));
    const r = await rest.call("user.get");
    expect(Array.isArray(r.result)).toBe(true);
    const waits = sleeps.filter((s) => s >= 1000);
    expect(waits).toEqual([1000, 2000, 4000]);
    expect(portal.calls.filter((c) => c.method === "user.get")).toHaveLength(4);
  });
  it("429 / OPERATION_TIME_LIMIT: уважает Retry-After и время сброса, потом повторяет", async () => {
    const { rest, portal, sleeps } = mk();
    portal.script.set("user.get", (n) => (n === 1 ? json({ error: "OPERATION_TIME_LIMIT", error_description: "x" }, 429, { "retry-after": "7" }) : null));
    await rest.call("user.get");
    expect(sleeps).toContain(7000);
    const t2 = mk();
    t2.portal.script.set("user.get", (n) => (n === 1 ? json({ error: "OPERATION_TIME_LIMIT", time: { operating_reset_at: Math.floor(Date.now() / 1000) + 30 } }, 200) : null));
    await t2.rest.call("user.get");
    expect(Math.max(...t2.sleeps)).toBeGreaterThan(20_000);
    expect(Math.max(...t2.sleeps)).toBeLessThanOrEqual(31_000);
  });
  it("лимит не снялся за все повторы — BitrixLimitError (прогон остановится и продолжится позже)", async () => {
    const { rest, portal } = mk(createPortal(), { maxLimitRetries: 3 });
    portal.script.set("user.get", () => json({ error: "QUERY_LIMIT_EXCEEDED" }, 503));
    await expect(rest.call("user.get")).rejects.toBeInstanceOf(BitrixLimitError);
    expect(portal.calls.filter((c) => c.method === "user.get")).toHaveLength(4);
  });
  it("пачка при 503 тоже повторяется целиком", async () => {
    const { rest, portal } = mk();
    portal.script.set("user.get", (n) => (n === 1 ? json({ error: "QUERY_LIMIT_EXCEEDED" }, 503) : null));
    const res = await rest.batch([{ key: "u", method: "user.get" }]);
    expect(res.get("u")!.result).toBeTruthy();
  });
});

describe("ошибки не выдают ключ", () => {
  it("неверный вебхук, нет прав, сеть, сервер — понятные ошибки без адреса и ключа", async () => {
    const { rest, portal } = mk(createPortal(), { maxNetRetries: 1 });
    portal.script.set("user.get", () => json({ error: "INVALID_CREDENTIALS", error_description: `Invalid request credentials ${HOOK}` }, 401));
    await expect(rest.call("user.get")).rejects.toBeInstanceOf(BitrixAuthError);
    portal.script.set("user.get", () => json({ error: "INSUFFICIENT_SCOPE" }, 403));
    await expect(rest.call("user.get")).rejects.toBeInstanceOf(BitrixScopeError);
    portal.script.set("user.get", () => json({ error: "ERROR_X", error_description: `bad ${HOOK} key ${KEY}` }, 400));
    const e = (await rest.call("user.get").catch((x) => x)) as BitrixError;
    expect(e).toBeInstanceOf(BitrixError);
    expect(JSON.stringify([e.message, e.code])).not.toContain(KEY);
    const boom = new BitrixRest({ base: HOOK, sleep: async () => {}, maxNetRetries: 1, fetch: (async (u: string) => { throw new TypeError(`connect failed ${u}`); }) as unknown as typeof fetch });
    const n = (await boom.call("user.get").catch((x) => x)) as BitrixError;
    expect(n.code).toBe("network");
    expect(n.message).not.toContain(KEY);
    expect(n.message).not.toContain("rest/12");
    const srv = new BitrixRest({ base: HOOK, sleep: async () => {}, maxNetRetries: 2, fetch: (async () => new Response("oops", { status: 502 })) as unknown as typeof fetch });
    expect(((await srv.call("user.get").catch((x) => x)) as BitrixError).code).toBe("server");
  });
  it("скачивание файла: только этот портал, не больше лимита, страница входа — не файл", async () => {
    const { rest, portal } = mk();
    const ok = await rest.download("https://homestory.bitrix24.ru/rest/download.json?token=x", 1000);
    expect(ok.mime).toBe("application/pdf");
    await expect(rest.download("https://evil.example.com/a.pdf", 1000)).rejects.toMatchObject({ code: "foreign_host" });
    await expect(rest.download("/rest/download.json?token=x", 5)).rejects.toMatchObject({ code: "too_big" });
    await expect(rest.download("/bitrix/components/other.php", 1000)).rejects.toMatchObject({ code: "needs_session" });
    expect(portal.calls.every((c) => c.via === "get" || c.method)).toBe(true);
  });
});
