/**
 * Поддельный портал Bitrix24 для тестов вебхука: `fetch`, который отвечает как REST по фикстурам portal.ts / files.ts.
 * Не ходит в сеть. Записывает все вызовы (метод, параметры), чтобы тесты проверяли, что читается только разрешённое.
 */
import * as F from "./portal";
import * as FF from "./files";

export const HOOK = "https://homestory.bitrix24.ru/rest/12/s3cr3tk3yABCD1234/";
export const KEY = "s3cr3tk3yABCD1234";

type Raw = Record<string, unknown>;
export type Call = { method: string; params: Raw; via: "direct" | "batch" | "get" };
export type Portal = { fetch: typeof fetch; calls: Call[]; methods: () => string[]; script: Map<string, (n: number) => Response | Raw | null> };

/** `a[b][c]=1&a[d][]=2` → {a: {b: {c: "1"}, d: ["2"]}} (так Битрикс читает строку запроса команды batch). */
export function parsePhp(q: string): Raw {
  const out: Raw = {};
  for (const [k, v] of new URLSearchParams(q)) {
    const parts = [...k.matchAll(/([^[\]]+)|\[\]|\[([^\]]*)\]/g)].map((m) => (m[0] === "[]" ? "" : m[1] ?? m[2]));
    let cur: Raw = out;
    parts.forEach((p, i) => {
      if (i === parts.length - 1) cur[p] = v;
      else cur = (cur[p] ??= {}) as Raw;
    });
  }
  return out;
}

const iso = (v: unknown) => Date.parse(String(v));
const byId = <T extends Raw>(rows: T[], key = "ID") => [...rows].sort((a, b) => Number(a[key]) - Number(b[key]));

export type PortalOpts = {
  pageSize?: number;
  /** добавить вложение WEBDAV_ELEMENTS к делу 7003 и файлы диска */
  files?: boolean;
  /** сессии открытых линий */
  chats?: boolean;
  /** страница истории (сообщений на страницу) */
  historyPage?: number;
  activities?: Raw[];
};

const png = FF.PNG, pdf = FF.PDF;

function chatHistory(chat: typeof FF.igChat, last: number, limit: number) {
  const sorted = chat.messages.map((m) => m as Raw).sort((a, b) => Number(b.id) - Number(a.id)); // новые → старые
  const start = last ? sorted.findIndex((m) => Number(m.id) === last) + 1 : 0;
  const slice = sorted.slice(start, start + limit);
  const message: Raw = {}, users: Raw = { 7: { id: 7, name: "Анна Берзиня", bot: false, connector: false }, 501: { id: 501, name: "Ilze K.", connector: true }, 9: { id: 9, name: "Бот", bot: true } };
  const files: Raw = {};
  for (const m of slice) {
    const type = m.authorType as string;
    const sender = type === "client" ? "501" : type === "operator" ? "7" : type === "bot" ? "9" : "0";
    const mf = (m.files ?? []) as Raw[];
    for (const f of mf) files[String(f.id)] = { id: f.id, name: f.name, extension: String(f.name).split(".").pop(), urlDownload: f.url, urlShow: f.url };
    message[String(m.id)] = { id: m.id, chat_id: chat.chatId, senderid: Number(sender), date: m.date, text: m.text, params: mf.length ? { FILE_ID: mf.map((f) => f.id) } : {} };
  }
  const more = start + limit < sorted.length;
  return { chatId: chat.chatId, sessionId: chat.sessionId, message, users, files, chat: { [chat.chatId]: { id: chat.chatId, name: chat.title } }, hasNextPage: more, ...(more ? { nextId: Number(slice[slice.length - 1].id), nextDate: 1736500000 } : {}) };
}

export function createPortal(opts: PortalOpts = {}): Portal {
  const calls: Call[] = [];
  const script = new Map<string, (n: number) => Response | Raw | null>();
  const seen = new Map<string, number>();
  const size = opts.pageSize ?? 50;
  const acts = (opts.activities ?? F.activities).map((a) => (opts.files && a.ID === "7003" ? { ...a, WEBDAV_ELEMENTS: [{ ELEMENT_ID: "9001", NAME: "raschet.pdf" }] } : a)) as Raw[];

  function list(rows: Raw[], p: Raw, deltaKey?: string) {
    const f = (p.filter ?? {}) as Raw;
    let out = byId(rows);
    if (f[">ID"] !== undefined) out = out.filter((r) => Number(r.ID) > Number(f[">ID"]));
    if (deltaKey && f[`>=${deltaKey}`] !== undefined) out = out.filter((r) => r[deltaKey] && iso(r[deltaKey]) >= iso(f[`>=${deltaKey}`]));
    const start = Number(p.start ?? 0);
    const from = start > 0 ? start : 0;
    const page = out.slice(from, from + size);
    return { result: page, total: out.length, ...(from + size < out.length && start >= 0 ? { next: from + size } : {}) };
  }

  const owners = (arr: Raw[], type: string, id: string) => arr.filter((c) => String(c.ENTITY_ID) === id && String(c.ENTITY_TYPE) === type);

  function handle(method: string, p: Raw): Raw {
    const filterOf = (k: string) => ((p.filter ?? {}) as Raw)[k];
    switch (method) {
      case "profile": return { result: { ID: "12", NAME: "Owner" } };
      case "scope": return { result: ["crm", "user", "imopenlines", "disk", "task"] };
      case "user.get": return { result: F.users };
      case "crm.status.list": return { result: F.statuses };
      case "crm.dealcategory.list": return { result: F.categories.slice(1) };
      case "crm.dealcategory.default.get": return { result: F.categories[0] };
      case "crm.deal.fields": case "crm.lead.fields": case "crm.contact.fields": case "crm.company.fields":
        return { result: F.fields.find((x) => x.entity === method.split(".")[1])!.fields };
      case "crm.productsection.list": return { result: F.productSections };
      case "crm.product.list": return { result: F.products };
      case "crm.company.list": return list(F.companies as Raw[], p, "DATE_MODIFY");
      case "crm.requisite.list": return list(F.requisites as Raw[], p, "DATE_MODIFY");
      case "crm.requisite.bankdetail.list": return list(F.bankDetails as Raw[], p, "DATE_MODIFY");
      case "crm.contact.list": return list(F.contacts as Raw[], p, "DATE_MODIFY");
      case "crm.lead.list": return list(F.leads as Raw[], p, "DATE_MODIFY");
      case "crm.deal.list": return list(F.deals as Raw[], p, "DATE_MODIFY");
      case "crm.deal.productrows.get": case "crm.lead.productrows.get": {
        const t = method.includes("deal") ? "D" : "L";
        return { result: F.productRows.find((r) => r.ownerType === t && r.ownerId === String(p.id))?.rows ?? [] };
      }
      case "crm.activity.list": return list(acts, p, "LAST_UPDATED");
      case "crm.timeline.comment.list": return { result: owners(F.timelineComments as Raw[], String(filterOf("ENTITY_TYPE")), String(filterOf("ENTITY_ID"))) };
      case "crm.type.list": return { result: { types: [{ entityTypeId: 162, title: "Монтаж" }, { entityTypeId: 31, title: "Счёт" }] } };
      case "crm.item.fields": return { result: { fields: { title: { title: "Название" }, stageId: { title: "Стадия" } } } };
      case "crm.item.list": {
        const items = F.smartItems.map((s) => s.item as Raw).filter((i) => Number(i.id) > Number(filterOf(">id") ?? 0));
        return { result: { items } };
      }
      case "imopenlines.v2.Session.list": {
        if (!opts.chats) return { result: { sessions: [], hasNextPage: false } };
        const from = String(p.dateCreateFrom ?? p.dateCloseFrom ?? "");
        const sessions = [{ id: FF.igChat.sessionId, chatId: FF.igChat.chatId, source: "instagram", crmEntityType: "DEAL", crmEntityId: 102, dateCreate: "2025-01-10T09:29:00+02:00" }, { id: FF.waChat.sessionId, chatId: FF.waChat.chatId, source: "whatsappbyedna", crmEntityType: "CONTACT", crmEntityId: 12, dateCreate: "2024-02-20T12:00:00+02:00" }];
        const inWindow = sessions.filter((s) => iso(s.dateCreate) >= iso(from) && iso(s.dateCreate) < iso(String(p.dateCreateTo ?? p.dateCloseTo)));
        return { result: { sessions: inWindow.slice(Number(p.offset ?? 0), Number(p.offset ?? 0) + Number(p.limit ?? 20)), hasNextPage: false } };
      }
      case "imopenlines.session.history.get": {
        const chat = Number(p.CHAT_ID) === FF.waChat.chatId ? (FF.waChat as typeof FF.igChat) : FF.igChat;
        return { result: chatHistory(chat, Number(p.LAST_ID ?? 0), opts.historyPage ?? 200) };
      }
      case "disk.file.get": return { result: { ID: String(p.id), NAME: "raschet.pdf", SIZE: pdf.length, DOWNLOAD_URL: `https://homestory.bitrix24.ru/rest/download.json?token=disk-${p.id}` } };
      default: return { error: "METHOD_NOT_FOUND", error_description: `no ${method}` };
    }
  }

  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.startsWith("https://homestory.bitrix24.ru/")) throw new Error(`unexpected host ${url}`);
    if (init?.method === "GET" || !init?.method) {
      calls.push({ method: "GET " + new URL(url).pathname, params: {}, via: "get" });
      if (url.includes("/rest/download.json")) return new Response(pdf, { status: 200, headers: { "content-type": "application/pdf" } });
      if (url.includes("show_file.php")) return new Response(png, { status: 200, headers: { "content-type": "image/png" } });
      if (url.includes("/disk/downloadFile/")) return new Response(png, { status: 200, headers: { "content-type": "image/jpeg" } });
      return new Response("<html>login</html>", { status: 200, headers: { "content-type": "text/html" } });
    }
    const method = url.replace(/^.*\/rest\/\d+\/[^/]+\//, "").replace(/\.json$/, "");
    const params = JSON.parse(String(init.body ?? "{}")) as Raw;
    const answer = (m: string, p: Raw, via: Call["via"]): Response | Raw => {
      calls.push({ method: m, params: p, via });
      const n = (seen.get(m) ?? 0) + 1; seen.set(m, n);
      const scripted = script.get(m)?.(n);
      if (scripted) return scripted;
      return handle(m, p);
    };
    if (method === "batch") {
      const cmd = params.cmd as Record<string, string>;
      const result: Raw = {}, errors: Raw = {}, next: Raw = {}, total: Raw = {};
      for (const [key, c] of Object.entries(cmd)) {
        const [m, q = ""] = c.split("?");
        const r = answer(m, parsePhp(q), "batch");
        if (r instanceof Response) return r;
        if (r.error) errors[key] = { error: r.error, error_description: r.error_description };
        else { result[key] = r.result; if (r.next !== undefined) next[key] = r.next; if (r.total !== undefined) total[key] = r.total; }
      }
      calls.push({ method: "batch", params, via: "direct" });
      return Response.json({ result: { result, result_error: errors, result_next: next, result_total: total, result_time: {} } });
    }
    const r = answer(method, params, "direct");
    if (r instanceof Response) return r;
    if (r.error) return Response.json(r, { status: r.error === "INSUFFICIENT_SCOPE" ? 403 : 400 });
    return Response.json({ ...r, time: { start: 0 } });
  }) as typeof fetch;

  return { fetch: f, calls, methods: () => [...new Set(calls.filter((c) => c.via !== "get" && c.method !== "batch").map((c) => c.method))], script };
}
