/**
 * Серверный сборщик Bitrix24 по входящему вебхуку: те же виды данных и те же формы пачек, что у сборщика в браузере
 * (`protocol.ts`: users … olChats), поэтому их принимает ТОТ ЖЕ импортёр (`importer.ts`) — идемпотентность по `external_refs.hash`
 * и «никаких событий, правил, ИИ на импорт» остаются как есть.
 *
 * Источник вида — это `page(ctx, state)`: прочитать одну страницу, вернуть записи и состояние для следующей (`null` — вид закончен).
 * Состояние маленькое и лежит в курсоре прогона: остановленный прогон продолжается с того же места. Страницы по ID (`>ID`), а не по
 * смещению: смещение Битрикс считает всё медленнее, а `>ID` остаётся быстрым и не «съезжает», если записи добавляют во время выгрузки.
 */
import { and, asc, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { BITRIX_SYSTEM as SYS, type BitrixKind } from "./protocol";
import { BATCH_MAX, BitrixError, BitrixScopeError, type BitrixRest } from "./rest";

type Raw = Record<string, unknown>;
export type State = Record<string, unknown>;

export type FileJob = {
  ownerKind: "deal" | "lead" | "contact" | "activity";
  ownerExternalId: string;
  /** ID для `external_refs` (kind "file"): число (b_file) или «disk:N». */
  fileId: string;
  name?: string;
  mime?: string;
  label?: string;
  /** Ссылка поля-файла (`downloadUrl`). */
  url?: string;
  /** ID файла на диске (`disk.file.get`). */
  diskId?: string;
};

export type Page = {
  items: unknown[];
  /** Состояние следующей страницы; null — вид выгружен. */
  next: State | null;
  total?: number;
  /** Вспомогательные виды, которые идут вместе со страницей (товарные строки сделок). */
  companions?: { kind: BitrixKind; items: unknown[] }[];
  files?: FileJob[];
};

export type Ctx = {
  rest: BitrixRest;
  mode: "full" | "delta";
  /** YYYY-MM-DD, только для delta */
  since: string | null;
  withFiles: boolean;
  /** Подписи пользовательских полей (для ярлыка файла); читаются при первой надобности. */
  labels: Map<string, Record<string, string>>;
};

export type Source = { kind: BitrixKind; /** не нужен для изменений: справочники каталога */ fullOnly?: boolean; page: (ctx: Ctx, state: State | undefined) => Promise<Page> };

const PAGE = 50;
export const OL_PAGE = 20;
export const OL_WINDOW_DAYS = 60;
export const OL_FIRST_DAY = "2016-01-01";

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const arr = (v: unknown): Raw[] => (Array.isArray(v) ? (v as Raw[]) : v && typeof v === "object" ? Object.values(v as Raw).filter((x): x is Raw => !!x && typeof x === "object") : []);
const sinceIso = (since: string | null) => `${since}T00:00:00`;

/** Ключ без регистра и подчёркиваний: Битрикс отдаёт то `senderId`, то `SENDER_ID`, то `senderid`. */
const norm = (k: string) => k.replace(/_/g, "").toLowerCase();
function ci(o: unknown, ...names: string[]): unknown {
  if (!o || typeof o !== "object") return undefined;
  const m = new Map(Object.keys(o as Raw).map((k) => [norm(k), k]));
  for (const n of names) { const k = m.get(norm(n)); if (k !== undefined) return (o as Raw)[k]; }
  return undefined;
}

// ------------------------------------------------------------------ справочники (страницы по смещению)

function startPaged(kind: BitrixKind, method: string, params: () => Raw, fullOnly = false): Source {
  return {
    kind, fullOnly,
    async page(ctx, state) {
      const start = Number(state?.start ?? 0);
      const r = await ctx.rest.call<Raw[] | Raw>(method, { ...params(), start });
      const items = Array.isArray(r.result) ? r.result : arr(r.result);
      return { items, total: r.total, next: r.next !== undefined && items.length ? { start: r.next } : null };
    },
  };
}

const users = startPaged("users", "user.get", () => ({ sort: "ID", order: "ASC" }));
const statuses = startPaged("statuses", "crm.status.list", () => ({ order: { SORT: "ASC" } }));
const productSections = startPaged("productSections", "crm.productsection.list", () => ({ order: { ID: "ASC" }, select: ["ID", "CATALOG_ID", "SECTION_ID", "NAME", "XML_ID"] }), true);
const products = startPaged("products", "crm.product.list", () => ({ order: { ID: "ASC" }, select: ["ID", "CATALOG_ID", "NAME", "ACTIVE", "PRICE", "CURRENCY_ID", "SECTION_ID", "MEASURE", "SORT", "DESCRIPTION", "XML_ID"] }), true);

/** Воронки: настоящие + «основная» (её у `crm.dealcategory.list` нет — берём отдельно, как это делает страница Bitrix). */
const categories: Source = {
  kind: "categories",
  async page(ctx, state) {
    const start = Number(state?.start ?? 0);
    const r = await ctx.rest.call<Raw[]>("crm.dealcategory.list", { order: { SORT: "ASC" }, start });
    const items: unknown[] = Array.isArray(r.result) ? [...r.result] : [];
    if (start === 0) {
      try {
        const d = await ctx.rest.call<Raw>("crm.dealcategory.default.get");
        if (d.result && typeof d.result === "object") items.unshift({ ID: str((d.result as Raw).ID ?? 0) || "0", SORT: 100, IS_LOCKED: "N", ...(d.result as Raw) });
      } catch (e) { if (!(e instanceof BitrixError) || e.code === "network") throw e; }
    }
    return { items, next: r.next !== undefined ? { start: r.next } : null };
  },
};

const FIELD_ENTITIES = ["deal", "lead", "contact", "company"] as const;
/** Описания полей: четыре типа записей в одной странице. */
const fields: Source = {
  kind: "fields",
  async page(ctx) {
    const items: unknown[] = [];
    for (const entity of FIELD_ENTITIES) {
      const r = await ctx.rest.call<Raw>(`crm.${entity}.fields`);
      if (r.result && typeof r.result === "object") items.push({ entity, fields: r.result });
    }
    return { items, next: null };
  },
};

// ------------------------------------------------------------------ записи CRM (страницы по ID)

const MULTI = ["*", "UF_*", "PHONE", "EMAIL", "WEB", "IM"];

type IdOpts = { select: string[]; deltaField?: string };
async function idPage(ctx: Ctx, method: string, state: State | undefined, o: IdOpts): Promise<{ items: Raw[]; next: State | null; total?: number }> {
  const filter: Raw = {};
  if (ctx.mode === "delta" && o.deltaField) filter[`>=${o.deltaField}`] = sinceIso(ctx.since);
  if (state?.afterId) filter[">ID"] = str(state.afterId);
  // первая страница считает `total` для прогресса; дальше — `start: -1` (без подсчёта, быстрее)
  const r = await ctx.rest.call<Raw[]>(method, { order: { ID: "ASC" }, filter, select: o.select, start: state?.afterId ? -1 : 0 });
  const items = Array.isArray(r.result) ? r.result : [];
  const last = items.length ? str(items[items.length - 1].ID) : "";
  return { items, total: r.total, next: items.length && last ? { afterId: last } : null };
}

function crmList(kind: BitrixKind, method: string, o: IdOpts): Source {
  return { kind, page: async (ctx, state) => idPage(ctx, method, state, o) };
}

const companies = crmList("companies", "crm.company.list", { select: MULTI, deltaField: "DATE_MODIFY" });
const requisites = crmList("requisites", "crm.requisite.list", { select: ["*"], deltaField: "DATE_MODIFY" });
const bankDetails = crmList("bankDetails", "crm.requisite.bankdetail.list", { select: ["*"], deltaField: "DATE_MODIFY" });

// ------------------------------------------------------------------ файлы из значений полей

const fileLike = (v: unknown): v is Raw => !!v && typeof v === "object" && !Array.isArray(v) && (ci(v, "id") !== undefined) && (ci(v, "downloadUrl") !== undefined || ci(v, "showUrl") !== undefined);

/** Поля-файлы записи: значение UF_* — объект (или список объектов) с `id` и `downloadUrl`. */
export function fileJobsOf(ownerKind: "deal" | "lead" | "contact", row: Raw, labels: Record<string, string> = {}): FileJob[] {
  const out: FileJob[] = [];
  for (const [k, v] of Object.entries(row)) {
    if (!k.startsWith("UF_")) continue;
    for (const f of Array.isArray(v) ? v : [v]) {
      if (!fileLike(f)) continue;
      const id = str(ci(f, "id"));
      if (!/^\d{1,20}$/.test(id)) continue;
      out.push({ ownerKind, ownerExternalId: str(row.ID), fileId: id, label: labels[k] || undefined, url: str(ci(f, "downloadUrl") ?? ci(f, "showUrl")) || undefined });
    }
  }
  return out;
}

async function labelsOf(ctx: Ctx, entity: "deal" | "lead" | "contact"): Promise<Record<string, string>> {
  const have = ctx.labels.get(entity);
  if (have) return have;
  const map: Record<string, string> = {};
  try {
    const r = await ctx.rest.call<Record<string, Raw>>(`crm.${entity}.fields`);
    for (const [k, d] of Object.entries(r.result ?? {})) map[k] = str(d.formLabel || d.listLabel || d.title);
  } catch { /* без подписей файл просто без ярлыка */ }
  ctx.labels.set(entity, map);
  return map;
}

async function withFiles(ctx: Ctx, entity: "deal" | "lead" | "contact", items: Raw[]): Promise<FileJob[]> {
  if (!ctx.withFiles) return [];
  const jobs: FileJob[] = [];
  let labels: Record<string, string> | null = null;
  for (const row of items) {
    if (!fileJobsOf(entity, row).length) continue;
    labels ??= await labelsOf(ctx, entity);
    jobs.push(...fileJobsOf(entity, row, labels));
  }
  return jobs;
}

/** Товарные строки сделок или заявок страницы: по одному `crm.*.productrows.get` на запись, пачками до 50. */
async function productRowsOf(ctx: Ctx, kind: "D" | "L", items: Raw[]): Promise<unknown[]> {
  const method = kind === "D" ? "crm.deal.productrows.get" : "crm.lead.productrows.get";
  const out: unknown[] = [];
  for (let i = 0; i < items.length; i += BATCH_MAX) {
    const part = items.slice(i, i + BATCH_MAX);
    const res = await ctx.rest.batch(part.map((it) => ({ key: `r${str(it.ID)}`, method, params: { id: str(it.ID) } })));
    for (const it of part) {
      const e = res.get(`r${str(it.ID)}`);
      if (!e || e.error) continue;
      const rows = Array.isArray(e.result) ? (e.result as Raw[]) : [];
      // полная выгрузка: пустые строки не нужны; изменения: пустой список = строки убрали, импортёр их очистит
      if (rows.length || ctx.mode === "delta") out.push({ ownerType: kind, ownerId: str(it.ID), rows });
    }
  }
  return out;
}

const contacts: Source = {
  kind: "contacts",
  async page(ctx, state) {
    const p = await idPage(ctx, "crm.contact.list", state, { select: MULTI, deltaField: "DATE_MODIFY" });
    return { ...p, files: await withFiles(ctx, "contact", p.items) };
  },
};
const leads: Source = {
  kind: "leads",
  async page(ctx, state) {
    const p = await idPage(ctx, "crm.lead.list", state, { select: MULTI, deltaField: "DATE_MODIFY" });
    return { ...p, files: await withFiles(ctx, "lead", p.items), companions: [{ kind: "productRows", items: await productRowsOf(ctx, "L", p.items) }] };
  },
};
const deals: Source = {
  kind: "deals",
  async page(ctx, state) {
    const p = await idPage(ctx, "crm.deal.list", state, { select: ["*", "UF_*"], deltaField: "DATE_MODIFY" });
    return { ...p, files: await withFiles(ctx, "deal", p.items), companions: [{ kind: "productRows", items: await productRowsOf(ctx, "D", p.items) }] };
  },
};

/** Дела: письма, звонки, задачи, сессии открытых линий. Файлы дела — с диска (`WEBDAV_ELEMENTS`). */
const activities: Source = {
  kind: "activities",
  async page(ctx, state) {
    const p = await idPage(ctx, "crm.activity.list", state, { select: ["*", "COMMUNICATIONS"], deltaField: "LAST_UPDATED" });
    const files: FileJob[] = [];
    if (ctx.withFiles) {
      for (const a of p.items) {
        for (const el of arr(a.WEBDAV_ELEMENTS)) {
          const id = str(ci(el, "ELEMENT_ID") ?? ci(el, "id"));
          if (/^\d{1,18}$/.test(id)) files.push({ ownerKind: "activity", ownerExternalId: str(a.ID), fileId: `disk:${id}`, diskId: id, name: str(ci(el, "NAME") ?? ci(el, "name")) || undefined });
        }
      }
    }
    return { ...p, files };
  },
};

// ------------------------------------------------------------------ комментарии ленты

const COMMENT_ENTITIES = [["deal", "deal"], ["lead", "lead"], ["contact", "contact"]] as const;

/**
 * Комментарии ленты Bitrix читаются по записи (метод требует ENTITY_ID), поэтому идём по уже перенесённым сделкам, заявкам и клиентам
 * (`external_refs`) пачками по 50 вызовов. Новые комментарии не меняют DATE_MODIFY записи, поэтому в режиме изменений проходим по всем,
 * а оставляем только созданные с даты.
 */
const timelineComments: Source = {
  kind: "timelineComments",
  async page(ctx, state) {
    const ei = Number(state?.ei ?? 0);
    const after = Number(state?.after ?? 0);
    if (ei >= COMMENT_ENTITIES.length) return { items: [], next: null };
    const [refKind, type] = COMMENT_ENTITIES[ei];
    const R = schema.externalRefs;
    const ids = (await db().select({ ext: R.externalId }).from(R)
      .where(and(eq(R.system, SYS), eq(R.kind, refKind), sql`${R.externalId} ~ '^[0-9]{1,15}$'`, sql`${R.externalId}::bigint > ${after}`))
      .orderBy(asc(sql`${R.externalId}::bigint`)).limit(PAGE)).map((r) => r.ext);
    let total: number | undefined;
    if (!state) {
      const [c] = await db().select({ n: sql<number>`count(*)::int` }).from(R).where(and(eq(R.system, SYS), sql`${R.kind} in ('deal','lead','contact')`));
      total = c?.n ?? 0;
    }
    if (!ids.length) {
      const nextEi = ei + 1;
      return { items: [], total, next: nextEi < COMMENT_ENTITIES.length ? { ei: nextEi, after: 0 } : null };
    }
    const items: Raw[] = [];
    const res = await ctx.rest.batch(ids.map((id) => ({ key: `c${id}`, method: "crm.timeline.comment.list", params: { filter: { ENTITY_ID: id, ENTITY_TYPE: type } } })));
    for (const id of ids) {
      const e = res.get(`c${id}`);
      if (!e || e.error) continue;
      let rows = Array.isArray(e.result) ? (e.result as Raw[]) : [];
      // у записи больше 50 комментариев: дочитываем по смещению
      let next = e.next;
      while (next !== undefined && next !== null) {
        const more = await ctx.rest.call<Raw[]>("crm.timeline.comment.list", { filter: { ENTITY_ID: id, ENTITY_TYPE: type }, start: next });
        rows = rows.concat(Array.isArray(more.result) ? more.result : []);
        next = more.next;
      }
      for (const c of rows) {
        if (ctx.mode === "delta" && ctx.since) { const t = Date.parse(str(c.CREATED)); if (Number.isFinite(t) && t < Date.parse(`${ctx.since}T00:00:00`)) continue; }
        items.push(c);
      }
    }
    return { items, total, next: { ei, after: Number(ids[ids.length - 1]) } };
  },
};

// ------------------------------------------------------------------ смарт-процессы

type SmartType = { id: number; title: string };
const smartItems: Source = {
  kind: "smartItems",
  async page(ctx, state) {
    let types = state?.types as SmartType[] | undefined;
    if (!types) {
      const r = await ctx.rest.call<{ types?: Raw[] }>("crm.type.list");
      types = arr(r.result?.types).map((t) => ({ id: Number(ci(t, "entityTypeId")), title: str(ci(t, "title")) })).filter((t) => Number.isInteger(t.id) && t.id >= 128);
    }
    const ti = Number(state?.ti ?? 0);
    if (ti >= types.length) return { items: [], next: null };
    const type = types[ti];
    let labels = state?.labels as Record<string, string> | undefined;
    const first = !state?.afterId;
    if (!labels) {
      labels = {};
      try {
        const f = await ctx.rest.call<{ fields?: Record<string, Raw> }>("crm.item.fields", { entityTypeId: type.id });
        for (const [k, d] of Object.entries(f.result?.fields ?? {})) labels[k] = str(d.title);
      } catch (e) { if (!(e instanceof BitrixError) || e.code === "network") throw e; }
    }
    const filter: Raw = {};
    if (state?.afterId) filter[">id"] = Number(state.afterId);
    if (ctx.mode === "delta" && ctx.since) filter[">=updatedTime"] = sinceIso(ctx.since);
    const r = await ctx.rest.call<{ items?: Raw[] }>("crm.item.list", { entityTypeId: type.id, order: { id: "ASC" }, filter, select: ["*", "uf*"], start: state?.afterId ? -1 : 0 });
    const rows = Array.isArray(r.result?.items) ? r.result.items : [];
    const items = rows.map((item, i) => ({ entityTypeId: type.id, item, _typeTitle: type.title.slice(0, 200), ...(first && i === 0 ? { _labels: labels } : {}) }));
    const last = rows.length ? str(rows[rows.length - 1].id) : "";
    if (rows.length && last) return { items, total: r.total, next: { types, ti, afterId: last, labels } };
    return { items, next: ti + 1 < types.length ? { types, ti: ti + 1 } : null };
  },
};

// ------------------------------------------------------------------ открытые линии

const EXT_MIME: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", pdf: "application/pdf", mp4: "video/mp4", mov: "video/quicktime", mp3: "audio/mpeg", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg", m4a: "audio/mp4", doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", txt: "text/plain" };

type OlMessage = { id: string; authorType: "client" | "operator" | "bot" | "system"; authorId: string | null; authorName: string | null; text: string; date: string; files?: { id: string | null; name: string | null; url: string | null; mime: string | null }[] };

/** Ответ `imopenlines.session.history.get` (все страницы) → сообщения в форме схемы `OlChat`. */
export function olMessagesOf(pages: Raw[]): { messages: OlMessage[]; title: string | null } {
  const seen = new Map<string, OlMessage>();
  let title: string | null = null;
  for (const page of pages) {
    const users = (ci(page, "users") ?? {}) as Raw;
    const files = (ci(page, "files") ?? {}) as Raw;
    const chat = ci(page, "chat") as Raw | undefined;
    if (!title && chat && typeof chat === "object") {
      const c0 = (Object.values(chat)[0] ?? chat) as Raw;
      title = str(ci(c0, "name")) || null;
    }
    for (const m of arr(ci(page, "message"))) {
      const id = str(ci(m, "id"));
      const date = str(ci(m, "date"));
      if (!id || !date || seen.has(id)) continue;
      const sender = str(ci(m, "senderId"));
      const u = (users[sender] ?? null) as Raw | null;
      const authorType: OlMessage["authorType"] = !sender || sender === "0" ? "system" : u && ci(u, "connector") ? "client" : u && ci(u, "bot") ? "bot" : "operator";
      const params = (ci(m, "params") ?? {}) as Raw;
      const fileIds = ((ci(params, "FILE_ID") ?? []) as unknown[]).map(str).filter(Boolean);
      const fl = fileIds.map((fid) => {
        const f = (files[fid] ?? {}) as Raw;
        const name = str(ci(f, "name")) || null;
        const ext = (str(ci(f, "extension")) || (name?.split(".").pop() ?? "")).toLowerCase();
        return { id: fid, name, url: str(ci(f, "urlDownload") ?? ci(f, "urlShow")) || null, mime: EXT_MIME[ext] ?? null };
      });
      seen.set(id, {
        id, authorType, authorId: sender && sender !== "0" ? sender : null, authorName: u ? str(ci(u, "name")) || null : null,
        text: str(ci(m, "text")), date, ...(fl.length ? { files: fl } : {}),
      });
    }
  }
  return { messages: [...seen.values()], title };
}

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const today = () => new Date().toISOString().slice(0, 10);

/**
 * Переписка открытых линий: список сессий (`imopenlines.v2.Session.list`, окна по 60 дней: у метода предел смещения и диапазона),
 * по каждой сессии — история сообщений (`imopenlines.session.history.get`, страницы по `nextId`). Одна сессия — один `olChats`.
 * Изменения: сессии, созданные с даты (проход 0) и закрытые с даты (проход 1).
 */
const olChats: Source = {
  kind: "olChats",
  async page(ctx, state) {
    const pass = Number(state?.pass ?? 0);
    const from = str(state?.from) || (ctx.mode === "delta" && ctx.since ? ctx.since : OL_FIRST_DAY);
    const offset = Number(state?.offset ?? 0);
    const end = today();
    const to = addDays(from, OL_WINDOW_DAYS);
    const key = pass === 0 ? "dateCreate" : "dateClose";
    const r = await ctx.rest.call<{ sessions?: Raw[]; hasNextPage?: boolean }>("imopenlines.v2.Session.list", {
      [`${key}From`]: `${from}T00:00:00+00:00`, [`${key}To`]: `${to}T00:00:00+00:00`, order: key, orderDirection: "asc", offset, limit: OL_PAGE,
    });
    const sessions = Array.isArray(r.result?.sessions) ? r.result.sessions : [];
    const items: unknown[] = [];
    for (const s of sessions) {
      const chatId = str(ci(s, "chatId")), sessionId = str(ci(s, "id"));
      if (!chatId) continue;
      const pages: Raw[] = [];
      let lastId: string | undefined, lastDate: string | undefined;
      for (let guard = 0; guard < 500; guard++) {
        const h = await ctx.rest.call<Raw>("imopenlines.session.history.get", { CHAT_ID: Number(chatId), SESSION_ID: Number(sessionId) || undefined, LIMIT: 200, ...(lastId ? { LAST_ID: Number(lastId), LAST_DATE: Number(lastDate) || undefined } : {}) });
        const body = (h.result ?? {}) as Raw;
        pages.push(body);
        if (!ci(body, "hasNextPage") || !ci(body, "nextId")) break;
        lastId = str(ci(body, "nextId")); lastDate = str(ci(body, "nextDate"));
      }
      const { messages, title } = olMessagesOf(pages);
      if (!messages.length) continue;
      const etype = str(ci(s, "crmEntityType")).toUpperCase(), eid = str(ci(s, "crmEntityId"));
      items.push({
        chatId, sessionId: sessionId || null,
        contactExternalId: etype === "CONTACT" && eid ? eid : null, dealExternalId: etype === "DEAL" && eid ? eid : null, leadExternalId: etype === "LEAD" && eid ? eid : null,
        channel: str(ci(s, "source")) || null, title, messages,
      });
    }
    if (r.result?.hasNextPage && sessions.length) return { items, next: { pass, from, offset: offset + sessions.length } };
    // окно закончилось: следующее окно, потом (для изменений) проход по закрытым, потом конец
    if (to < end) return { items, next: { pass, from: to, offset: 0 } };
    if (ctx.mode === "delta" && pass === 0) return { items, next: { pass: 1, from: ctx.since ?? from, offset: 0 } };
    return { items, next: null };
  },
};

// ------------------------------------------------------------------ порядок

/** Порядок как у сборщика в браузере (`BITRIX_KINDS`): справочники и поля раньше записей. Товарные строки идут вместе со сделками и заявками. */
export const SOURCES: Source[] = [
  users, statuses, categories, fields, productSections, products, companies, requisites, bankDetails, contacts, leads, deals, activities, timelineComments, smartItems, olChats,
];

export const sourcesFor = (mode: "full" | "delta"): Source[] => SOURCES.filter((s) => mode === "full" || !s.fullOnly);

/** Видам нужны права вебхука на разделы: без них вид пропускается с понятной причиной. */
export const isScopeProblem = (e: unknown): e is BitrixScopeError => e instanceof BitrixScopeError;
