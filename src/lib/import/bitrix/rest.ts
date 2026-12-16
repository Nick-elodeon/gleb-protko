/**
 * Клиент входящего вебхука Bitrix24 (`https://<портал>.bitrix24.ru/rest/<пользователь>/<ключ>/`). ТОЛЬКО ЧТЕНИЕ:
 *
 * - жёсткий список методов (`ALLOWED_METHODS`): любой другой (add, update, delete, …) — исключение ДО запроса, в Bitrix ничего не уходит;
 * - не чаще 2 запросов в секунду (интервал 500 мс между запросами; пачка `batch` — один запрос, до 50 вызовов);
 * - 503 / QUERY_LIMIT_EXCEEDED и 429 / OPERATION_TIME_LIMIT — ожидание с нарастающей паузой и повтор, а не ошибка;
 * - адрес вебхука (в нём ключ) никогда не попадает в текст ошибки, журнал или ответ: наружу только имена методов и коды.
 */

export const REST_INTERVAL_MS = 500;
export const BATCH_MAX = 50;

/** Методы чтения, которые нужны выгрузке. Всё остальное — запрещено. */
export const ALLOWED_METHODS: ReadonlySet<string> = new Set([
  "user.get", "profile", "scope",
  "crm.status.list", "crm.dealcategory.list", "crm.dealcategory.default.get",
  "crm.deal.fields", "crm.lead.fields", "crm.contact.fields", "crm.company.fields",
  "crm.productsection.list", "crm.product.list",
  "crm.company.list", "crm.requisite.list", "crm.requisite.bankdetail.list",
  "crm.contact.list", "crm.lead.list", "crm.deal.list",
  "crm.deal.productrows.get", "crm.lead.productrows.get",
  "crm.activity.list", "crm.timeline.comment.list",
  "crm.type.list", "crm.item.list", "crm.item.fields",
  "imopenlines.v2.Session.list", "imopenlines.session.history.get",
  "disk.file.get",
]);

const READ_ONLY_NAME = /(^|\.)(list|get|fields)$|^(profile|scope)$/i;

/** Разрешён ли метод (список + запасная проверка по имени: только `*.list`, `*.get`, `*.fields`). */
export function isAllowedMethod(method: string): boolean {
  return ALLOWED_METHODS.has(method) && READ_ONLY_NAME.test(method);
}

export class BitrixError extends Error {
  constructor(public code: string, message: string, public status = 0) { super(message); this.name = "BitrixError"; }
}
/** Запрос метода вне списка чтения. */
export class BitrixForbiddenMethod extends BitrixError {
  constructor(method: string) { super("forbidden_method", `Метод ${String(method).slice(0, 80)} вне списка чтения: в Битрикс ничего не пишем.`); this.name = "BitrixForbiddenMethod"; }
}
/** Вебхук не принят (удалён, ключ неверный, выключен). */
export class BitrixAuthError extends BitrixError {
  constructor(code = "auth", status = 401) { super(code, "Битрикс не принял вебхук: проверьте адрес или создайте вебхук заново.", status); this.name = "BitrixAuthError"; }
}
/** У вебхука нет права на раздел (scope). */
export class BitrixScopeError extends BitrixError {
  constructor(public method: string) { super("scope", `У вебхука нет права на ${method.split(".")[0] === "imopenlines" ? "открытые линии" : method.split(".")[0] === "disk" ? "диск" : "этот раздел"}: ${method}.`, 403); this.name = "BitrixScopeError"; }
}
/** Лимит Битрикса не снялся за все повторы. */
export class BitrixLimitError extends BitrixError {
  constructor(code: string) { super(code, "Битрикс всё ещё просит подождать (лимит запросов). Продолжим позже с того же места.", 503); this.name = "BitrixLimitError"; }
}

// ------------------------------------------------------------------ адрес вебхука

const HOOK_RE = /^https:\/\/([a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.bitrix24\.[a-z]{2,10})\/rest\/(\d{1,10})\/([A-Za-z0-9]{8,64})\/?$/;

export type ParsedWebhook = { base: string; host: string; userId: string; key: string };

export class WebhookUrlError extends Error {}

/** Разбор адреса вебхука. Только https и только портал Bitrix24 (чужой адрес не принимаем: сервер не ходит куда попало). */
export function parseWebhookUrl(raw: string): ParsedWebhook {
  const url = String(raw ?? "").trim();
  const m = HOOK_RE.exec(url);
  if (!m) throw new WebhookUrlError("Нужен адрес вида https://портал.bitrix24.ru/rest/1/ключ/");
  const [, host, userId, key] = m;
  return { base: `https://${host}/rest/${userId}/${key}/`, host, userId, key };
}

/** Для экрана: адрес без ключа (последние 4 знака ключа — подсказка). */
export function maskWebhook(p: { host: string; userId: string; key: string }): string {
  return `${p.host}/rest/${p.userId}/••••${p.key.slice(-4)}`;
}

// ------------------------------------------------------------------ строка запроса для batch

/** Параметры в виде строки запроса PHP (`filter[>ID]=5&select[]=*`) — так их ждёт `batch`. */
export function phpQuery(params: Record<string, unknown>): string {
  const out: string[] = [];
  const add = (key: string, v: unknown) => {
    if (v === undefined || v === null) return;
    if (Array.isArray(v)) v.forEach((x, i) => add(`${key}[${typeof x === "object" && x !== null ? i : ""}]`, x));
    else if (typeof v === "object") for (const [k, x] of Object.entries(v as Record<string, unknown>)) add(`${key}[${k}]`, x);
    else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(typeof v === "boolean" ? (v ? "Y" : "N") : String(v))}`);
  };
  for (const [k, v] of Object.entries(params)) add(k, v);
  return out.join("&");
}

// ------------------------------------------------------------------ клиент

export type RestResult<T = unknown> = { result: T; next?: number; total?: number };
export type BatchCall = { key: string; method: string; params?: Record<string, unknown> };
export type BatchEntry = { result?: unknown; next?: number; total?: number; error?: { code: string; message: string } };

export type RestOptions = {
  base: string;
  fetch?: typeof fetch;
  /** Ожидание (в тестах подменяется). */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  minIntervalMs?: number;
  /** Повторы при лимитах Битрикса. */
  maxLimitRetries?: number;
  /** Повторы при сетевых сбоях и 5xx. */
  maxNetRetries?: number;
  /** Верхний предел одной паузы. */
  maxWaitMs?: number;
  onRequest?: () => void;
};

const AUTH_CODES = new Set(["INVALID_CREDENTIALS", "WRONG_AUTH_TYPE", "NO_AUTH_FOUND", "EXPIRED_TOKEN", "INVALID_TOKEN", "WRONG_CLIENT", "INVALID_REQUEST"]);
const SCOPE_CODES = new Set(["INSUFFICIENT_SCOPE", "ACCESS_DENIED", "METHOD_NOT_FOUND_FOR_SCOPE"]);

export class BitrixRest {
  requests = 0;
  private last = 0;
  private readonly f: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly interval: number;
  private readonly limitRetries: number;
  private readonly netRetries: number;
  private readonly maxWait: number;
  private readonly base: string;

  constructor(o: RestOptions) {
    this.base = o.base.endsWith("/") ? o.base : `${o.base}/`;
    this.f = o.fetch ?? fetch;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = o.now ?? Date.now;
    this.interval = o.minIntervalMs ?? REST_INTERVAL_MS;
    this.limitRetries = o.maxLimitRetries ?? 8;
    this.netRetries = o.maxNetRetries ?? 3;
    this.maxWait = o.maxWaitMs ?? 120_000;
    this.onRequest = o.onRequest;
  }
  private onRequest?: () => void;

  /** Текст без адреса вебхука и ключа. */
  private clean(text: string): string {
    const m = /\/rest\/\d+\/([A-Za-z0-9]{8,64})/.exec(this.base);
    let out = String(text).split(this.base).join("[вебхук]");
    if (m) out = out.split(m[1]).join("•");
    return out.slice(0, 300);
  }

  private async throttle() {
    const wait = this.last + this.interval - this.now();
    if (wait > 0) await this.sleep(wait);
    this.last = this.now();
  }

  /** Один вызов метода чтения. */
  async call<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<RestResult<T>> {
    if (!isAllowedMethod(method)) throw new BitrixForbiddenMethod(method);
    return this.send<T>(method, params, method);
  }

  /** До 50 вызовов одним запросом. Каждый вызов проверяется по списку чтения до отправки. */
  async batch(calls: BatchCall[]): Promise<Map<string, BatchEntry>> {
    if (calls.length > BATCH_MAX) throw new BitrixError("batch_size", `В пачке не больше ${BATCH_MAX} вызовов.`);
    for (const c of calls) if (!isAllowedMethod(c.method)) throw new BitrixForbiddenMethod(c.method);
    const out = new Map<string, BatchEntry>();
    if (!calls.length) return out;
    const cmd: Record<string, string> = {};
    for (const c of calls) cmd[c.key] = `${c.method}?${phpQuery(c.params ?? {})}`;
    const r = await this.send<{ result?: Record<string, unknown>; result_error?: Record<string, unknown>; result_total?: Record<string, number>; result_next?: Record<string, number> }>("batch", { halt: 0, cmd }, "batch");
    const body = r.result ?? {};
    for (const c of calls) {
      const err = (body.result_error ?? {})[c.key];
      const e = err && typeof err === "object" ? (err as { error?: string; error_description?: string }) : typeof err === "string" ? { error: err } : null;
      if (e) {
        out.set(c.key, { error: { code: String(e.error ?? "error"), message: this.clean(String(e.error_description ?? e.error ?? "")) } });
        continue;
      }
      const res = Array.isArray(body.result) ? undefined : (body.result ?? {})[c.key];
      out.set(c.key, { result: res, next: body.result_next?.[c.key], total: body.result_total?.[c.key] });
    }
    return out;
  }

  /**
   * Скачать файл по ссылке из ответа Битрикса (`DOWNLOAD_URL` диска, `downloadUrl` поля). Только GET, только тот же портал, не больше `maxBytes`.
   * Ссылка поля-файла без сессии портала отдаёт страницу входа, а не файл: тогда `needs_session`.
   */
  async download(url: string, maxBytes: number): Promise<{ buf: Buffer; mime: string; name: string | null }> {
    const host = new URL(this.base).host;
    let u: URL;
    try { u = new URL(url, `https://${host}`); } catch { throw new BitrixError("bad_url", "Ссылка на файл не разобрана."); }
    if (u.protocol !== "https:" || u.host !== host) throw new BitrixError("foreign_host", "Ссылка на файл ведёт не на портал Битрикса.");
    await this.throttle();
    this.requests++;
    this.onRequest?.();
    let res: Response;
    try { res = await this.f(u.toString(), { method: "GET", redirect: "manual" }); } catch (e) { throw new BitrixError("network", `Файл не скачался: ${this.clean(e instanceof Error ? e.message : String(e))}`); }
    if (res.status === 429 || res.status === 503) throw new BitrixLimitError(res.status === 429 ? "OPERATION_TIME_LIMIT" : "QUERY_LIMIT_EXCEEDED");
    if (res.status >= 300 && res.status < 400) throw new BitrixError("needs_session", "Файл отдаётся только в сессии портала.");
    if (!res.ok) throw new BitrixError("http", `Файл не скачался: ${res.status}.`, res.status);
    const mime = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase() || "application/octet-stream";
    if (mime === "text/html") throw new BitrixError("needs_session", "Файл отдаётся только в сессии портала.");
    const len = Number(res.headers.get("content-length") ?? 0);
    if (len > maxBytes) throw new BitrixError("too_big", "Файл больше 50 МБ.");
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) throw new BitrixError("too_big", "Файл больше 50 МБ.");
    const cd = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(res.headers.get("content-disposition") ?? "");
    let name: string | null = null;
    if (cd) { try { name = decodeURIComponent(cd[1]); } catch { name = cd[1]; } }
    return { buf, mime, name };
  }

  private async send<T>(method: string, params: Record<string, unknown>, label: string): Promise<RestResult<T>> {
    let limitTry = 0, netTry = 0;
    for (;;) {
      await this.throttle();
      this.requests++;
      this.onRequest?.();
      let res: Response;
      try {
        res = await this.f(`${this.base}${method}.json`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(params) });
      } catch (e) {
        if (++netTry > this.netRetries) throw new BitrixError("network", `Нет связи с Битриксом (${label}): ${this.clean(e instanceof Error ? e.message : String(e))}`);
        await this.sleep(Math.min(1000 * 2 ** netTry, this.maxWait));
        continue;
      }
      let body: Record<string, unknown> = {};
      try { body = (await res.json()) as Record<string, unknown>; } catch { /* не JSON: разберём по статусу */ }
      const code = String(body.error ?? "").toUpperCase();
      const desc = this.clean(String(body.error_description ?? ""));

      if (res.status === 429 || code === "OPERATION_TIME_LIMIT") {
        if (++limitTry > this.limitRetries) throw new BitrixLimitError("OPERATION_TIME_LIMIT");
        await this.sleep(this.limitWait(res, body, limitTry, 5000));
        continue;
      }
      if (res.status === 503 || code === "QUERY_LIMIT_EXCEEDED") {
        if (++limitTry > this.limitRetries) throw new BitrixLimitError("QUERY_LIMIT_EXCEEDED");
        await this.sleep(this.limitWait(res, body, limitTry, 1000));
        continue;
      }
      if (res.status === 401 || AUTH_CODES.has(code)) throw new BitrixAuthError(code ? code.toLowerCase() : "auth", res.status || 401);
      if (SCOPE_CODES.has(code) || res.status === 403) throw new BitrixScopeError(method);
      if (res.status >= 500) {
        if (++netTry > this.netRetries) throw new BitrixError("server", `Битрикс ответил ошибкой ${res.status} (${label}).`, res.status);
        await this.sleep(Math.min(1000 * 2 ** netTry, this.maxWait));
        continue;
      }
      if (code) throw new BitrixError(code.toLowerCase(), `${label}: ${desc || code}`, res.status);
      if (!res.ok) throw new BitrixError("http", `Битрикс ответил ${res.status} (${label}).`, res.status);
      return { result: body.result as T, next: typeof body.next === "number" ? body.next : undefined, total: typeof body.total === "number" ? body.total : undefined };
    }
  }

  /** Сколько ждать при лимите: Retry-After, затем `time.operating_reset_at`, затем нарастающая пауза. */
  private limitWait(res: Response, body: Record<string, unknown>, attempt: number, base: number): number {
    const ra = Number(res.headers?.get?.("retry-after"));
    if (Number.isFinite(ra) && ra > 0) return Math.min(ra * 1000, this.maxWait);
    const time = body.time as { operating_reset_at?: number } | undefined;
    const reset = Number(time?.operating_reset_at);
    if (Number.isFinite(reset) && reset > 0) {
      const ms = reset * 1000 - this.now();
      if (ms > 0) return Math.min(ms + 500, this.maxWait);
    }
    return Math.min(base * 2 ** (attempt - 1), this.maxWait);
  }
}
