/**
 * `safeFetch(url)` — the only way server code fetches a URL that came from a person or a page (product links, brand
 * site, SEO crawler, RSS, trend sources). Wave 5, package A (SOCIAL-ASSIST-PORT.md §4.3 p.7, risk 7/8).
 *
 * Against SSRF:
 * - only http/https, ports 80/443 (others only by an explicit `allowPorts`), no `user:pass@`;
 * - the host is resolved here; EVERY address must be public (no loopback, private, link-local / cloud metadata,
 *   CGNAT, multicast, reserved, IPv4-mapped/NAT64/6to4 tricks); names like `localhost`, `*.local`, `*.internal` are refused;
 * - DNS rebinding: the connection goes to the address that was checked (pinned `lookup`), never to a second lookup;
 * - redirects are followed by hand (≤ 5) and every hop is checked again from scratch; credentials headers are dropped
 *   when the origin changes;
 * - limits: one deadline for the whole chain (default 10 s), body size (default 2 MB, after decompression), content type;
 * - model provider hosts are refused: nobody calls a model past the gateway (`src/lib/ai/gateway.ts`).
 *
 * The body is third-party text: give it to an agent only through `result.untrusted()` (→ `<untrusted>` in the prompt).
 */
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { lookup as dnsLookup } from "node:dns/promises";
import zlib from "node:zlib";
import type { UntrustedText } from "./ai/define-agent";

export type SafeFetchErrorCode =
  | "invalid_url" | "blocked_scheme" | "blocked_port" | "blocked_host" | "blocked_address" | "dns_failed"
  | "too_many_redirects" | "too_large" | "timeout" | "bad_content_type" | "network";

const ERROR_TEXT: Record<SafeFetchErrorCode, string> = {
  invalid_url: "Ссылка записана с ошибкой.",
  blocked_scheme: "Открываются только ссылки http и https.",
  blocked_port: "Ссылка ведёт на нестандартный порт — такие адреса не открываются.",
  blocked_host: "Этот адрес открыть нельзя (внутренний или служебный).",
  blocked_address: "Адрес ведёт во внутреннюю сеть — такие ссылки не открываются.",
  dns_failed: "Сайт не найден: проверьте адрес.",
  too_many_redirects: "Сайт слишком много раз перенаправляет — страницу не удалось открыть.",
  too_large: "Страница слишком большая.",
  timeout: "Сайт не ответил вовремя.",
  bad_content_type: "По ссылке не страница и не картинка нужного вида.",
  network: "Не удалось открыть страницу.",
};

export class SafeFetchError extends Error {
  constructor(readonly code: SafeFetchErrorCode, readonly url: string, detail?: string) {
    super(ERROR_TEXT[code] + (detail && process.env.NODE_ENV === "test" ? ` (${detail})` : ""));
    this.name = "SafeFetchError";
  }
  /** Text for the person (Russian, no internals). */
  get userText(): string {
    return ERROR_TEXT[this.code];
  }
}

export type ResolvedAddress = { address: string; family: 4 | 6 };
export type Resolver = (hostname: string) => Promise<ResolvedAddress[]>;

/** What the transport gets: the address is already checked; `host` is for the Host header and TLS SNI. */
export type TransportRequest = {
  url: URL; address: ResolvedAddress; method: "GET" | "HEAD"; headers: Record<string, string>;
  maxBytes: number; deadline: number; signal: AbortSignal;
};
export type TransportResponse = { status: number; headers: Record<string, string | string[] | undefined>; body: Buffer };
export type Transport = (req: TransportRequest) => Promise<TransportResponse>;

export type SafeFetchOptions = {
  method?: "GET" | "HEAD";
  headers?: Record<string, string>;
  /** Whole chain, ms (default 10 000). */
  timeoutMs?: number;
  /** Body limit after decompression, bytes (default 2 MB). */
  maxBytes?: number;
  /** Redirect hops (default 5). */
  maxRedirects?: number;
  /** e.g. /^text\/html|^application\/xhtml/ ; checked on the final response. */
  accept?: RegExp;
  /** Extra ports besides 80/443 (rare: a shop on :8080). Never applies to private addresses. */
  allowPorts?: number[];
  userAgent?: string;
  signal?: AbortSignal;
  /** Tests: fake DNS. */
  resolver?: Resolver;
  /** Tests: fake network (receives the pinned, checked address). */
  transport?: Transport;
};

export type SafeFetchResult = {
  url: string;
  finalUrl: string;
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  contentType: string;
  body: Buffer;
  /** Every hop after the first. */
  redirects: string[];
  /** The address the final response came from (checked). */
  address: string;
  text(): string;
  /** The body as third-party text for an agent (`ContextPack.untrusted`). */
  untrusted(maxChars?: number): UntrustedText;
};

export const SAFE_FETCH_USER_AGENT = "GlebProtkoPanel/1.0 (+content research; respects robots)";
const DEFAULT_TIMEOUT = 10_000;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const DEFAULT_REDIRECTS = 5;

/** Hosts that must never be reached through safeFetch (models only through the gateway). */
const MODEL_HOSTS = [/(^|\.)anthropic\.com$/i, /(^|\.)generativelanguage\.googleapis\.com$/i, /(^|\.)aiplatform\.googleapis\.com$/i, /(^|\.)openai\.com$/i];
const BLOCKED_NAMES = [/^localhost$/i, /\.localhost$/i, /\.local$/i, /\.internal$/i, /\.lan$/i, /\.home\.arpa$/i, /^metadata(\.|$)/i, /\.intranet$/i, /\.corp$/i];

// ------------------------------------------------------------------ address checks

function v4ToInt(ip: string): number {
  return ip.split(".").reduce((a, o) => (a << 8) + Number(o), 0) >>> 0;
}
const V4_BLOCKED: [string, number][] = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
];
function v4Blocked(ip: string): boolean {
  const n = v4ToInt(ip);
  return V4_BLOCKED.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return ((n & mask) >>> 0) === ((v4ToInt(base) & mask) >>> 0);
  });
}

/** Expand an IPv6 address to 8 groups of 16 bits. */
function v6Groups(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  let tail: number[] = [];
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (v4) {
    if (isIP(v4[1]) !== 4) return null;
    const n = v4ToInt(v4[1]);
    tail = [n >>> 16, n & 0xffff];
    s = s.slice(0, -v4[1].length) + "0:0";
  }
  const [head, rest] = s.split("::");
  if (s.split("::").length > 2) return null;
  const h = head ? head.split(":") : [];
  const r = rest !== undefined ? (rest ? rest.split(":") : []) : null;
  const groups = r === null ? h : [...h, ...Array(8 - h.length - r.length).fill("0"), ...r];
  if (groups.length !== 8) return null;
  const nums = groups.map((g) => parseInt(g || "0", 16));
  if (nums.some((x) => !Number.isFinite(x) || x < 0 || x > 0xffff)) return null;
  if (tail.length) { nums[6] = tail[0]; nums[7] = tail[1]; }
  return nums;
}

/** True when the address is not a public unicast address. Unknown formats count as blocked. */
export function isBlockedAddress(ip: string): boolean {
  const fam = isIP(ip.includes("%") ? ip.slice(0, ip.indexOf("%")) : ip);
  if (fam === 4) return v4Blocked(ip);
  if (fam !== 6) return true;
  const g = v6Groups(ip);
  if (!g) return true;
  const embedded4 = () => `${g[6] >>> 8}.${g[6] & 0xff}.${g[7] >>> 8}.${g[7] & 0xff}`;
  if (g.every((x) => x === 0)) return true; // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return v4Blocked(embedded4()); // ::ffff:a.b.c.d
  if (g.slice(0, 6).every((x) => x === 0)) return true; // ::a.b.c.d (deprecated compatible)
  if (g[0] === 0) return true; // rest of ::/8 reserved (e.g. ::ffff:0:a.b.c.d SIIT, review 5A)
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return v4Blocked(embedded4()); // NAT64
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return true; // local NAT64
  if (g[0] === 0x100 && g.slice(1, 4).every((x) => x === 0)) return true; // discard
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
  if (g[0] === 0x2001 && g[1] < 0x200) return true; // 2001::/23 IETF special (Teredo, ORCHID…)
  if (g[0] === 0x2002) return true; // 6to4 (may embed anything)
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast
  return false;
}

const defaultResolver: Resolver = async (hostname) => {
  const rows = await dnsLookup(hostname, { all: true, verbatim: true });
  return rows.map((r) => ({ address: r.address, family: (r.family === 6 ? 6 : 4) as 4 | 6 }));
};

/** Parse and check a URL (scheme, credentials, port, host names). Throws `SafeFetchError`. */
export function checkUrl(raw: string, allowPorts: number[] = []): URL {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { throw new SafeFetchError("invalid_url", raw); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new SafeFetchError("blocked_scheme", raw, u.protocol);
  if (u.username || u.password) throw new SafeFetchError("invalid_url", raw, "credentials");
  const port = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
  if (port !== 80 && port !== 443 && !allowPorts.includes(port)) throw new SafeFetchError("blocked_port", raw, String(port));
  const host = u.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!host) throw new SafeFetchError("invalid_url", raw);
  if (MODEL_HOSTS.some((re) => re.test(host))) throw new SafeFetchError("blocked_host", raw, "model provider");
  if (!isIP(host) && (BLOCKED_NAMES.some((re) => re.test(host)) || !host.includes("."))) throw new SafeFetchError("blocked_host", raw, host);
  if (isIP(host) && isBlockedAddress(host)) throw new SafeFetchError("blocked_address", raw, host);
  return u;
}

/** Resolve and check every address; returns the one to connect to (pinned). */
async function resolvePublic(u: URL, resolver: Resolver): Promise<ResolvedAddress> {
  const host = u.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  const fam = isIP(host);
  if (fam) return { address: host, family: fam as 4 | 6 };
  let addrs: ResolvedAddress[];
  try { addrs = await resolver(host); } catch { throw new SafeFetchError("dns_failed", u.href, host); }
  if (!addrs.length) throw new SafeFetchError("dns_failed", u.href, host);
  // Any private answer refuses the whole host (a mixed answer is a rebinding attempt).
  const bad = addrs.find((a) => isBlockedAddress(a.address));
  if (bad) throw new SafeFetchError("blocked_address", u.href, bad.address);
  return addrs[0];
}

// ------------------------------------------------------------------ transport (node:http with a pinned address)

/** Real network: connects to `req.address` only (lookup is pinned), Host/SNI = the URL host. Exported for tests. */
export const httpTransport: Transport = (req) => new Promise<TransportResponse>((resolve, reject) => {
  const mod = req.url.protocol === "https:" ? https : http;
  const host = req.url.hostname.replace(/^\[|\]$/g, "");
  const pinned = (_h: string, opts: unknown, cb?: unknown) => {
    const callback = (typeof opts === "function" ? opts : cb) as (err: Error | null, address: string | { address: string; family: number }[], family?: number) => void;
    const all = typeof opts === "object" && opts !== null && (opts as { all?: boolean }).all;
    if (all) callback(null, [{ address: req.address.address, family: req.address.family }]);
    else callback(null, req.address.address, req.address.family);
  };
  const r = mod.request({
    protocol: req.url.protocol, hostname: host, port: req.url.port || undefined, path: `${req.url.pathname}${req.url.search}`,
    method: req.method, headers: req.headers, lookup: pinned as never, signal: req.signal, agent: false,
    ...(req.url.protocol === "https:" && !isIP(host) ? { servername: host } : {}),
    timeout: Math.max(1, req.deadline - Date.now()),
  }, (res) => {
    const enc = String(res.headers["content-encoding"] ?? "").toLowerCase();
    const declared = Number(res.headers["content-length"] ?? 0);
    if (!enc && declared > req.maxBytes) { res.destroy(); reject(new SafeFetchError("too_large", req.url.href, String(declared))); return; }
    let stream: NodeJS.ReadableStream = res;
    if (enc === "gzip" || enc === "x-gzip") stream = res.pipe(zlib.createGunzip());
    else if (enc === "deflate") stream = res.pipe(zlib.createInflate());
    else if (enc === "br") stream = res.pipe(zlib.createBrotliDecompress());
    const chunks: Buffer[] = [];
    let size = 0;
    stream.on("data", (c: Buffer) => {
      size += c.length;
      if (size > req.maxBytes) { res.destroy(); (stream as unknown as { destroy?: () => void }).destroy?.(); reject(new SafeFetchError("too_large", req.url.href, String(size))); return; }
      chunks.push(c);
    });
    stream.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    stream.on("error", (e: Error) => reject(e instanceof SafeFetchError ? e : new SafeFetchError("network", req.url.href, e.message)));
  });
  r.on("timeout", () => r.destroy(new SafeFetchError("timeout", req.url.href)));
  r.on("error", (e) => reject(e instanceof SafeFetchError ? e : req.signal.aborted ? new SafeFetchError("timeout", req.url.href) : new SafeFetchError("network", req.url.href, e.message)));
  r.end();
});

const REDIRECT = new Set([301, 302, 303, 307, 308]);
const CREDENTIAL_HEADERS = ["authorization", "cookie", "proxy-authorization"];

function flatHeaders(h: TransportResponse["headers"]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h)) if (v !== undefined) out[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : String(v);
  return out;
}

/** Fetch a third-party URL safely. Throws `SafeFetchError` (code + Russian `userText`); HTTP 4xx/5xx are returned (`ok: false`). */
export async function safeFetch(rawUrl: string, opts: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxRedirects = opts.maxRedirects ?? DEFAULT_REDIRECTS;
  const resolver = opts.resolver ?? defaultResolver;
  const transport = opts.transport ?? httpTransport;
  const deadline = Date.now() + timeoutMs;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const onOuterAbort = () => ac.abort();
  opts.signal?.addEventListener("abort", onOuterAbort);
  const redirects: string[] = [];
  let headers: Record<string, string> = {
    "user-agent": opts.userAgent ?? SAFE_FETCH_USER_AGENT, accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.5",
    "accept-encoding": "gzip, deflate, br", ...Object.fromEntries(Object.entries(opts.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])),
  };
  try {
    let url = checkUrl(rawUrl, opts.allowPorts);
    let method = opts.method ?? "GET";
    for (let hop = 0; ; hop++) {
      if (Date.now() >= deadline || ac.signal.aborted) throw new SafeFetchError("timeout", url.href);
      const address = await resolvePublic(url, resolver);
      let res: TransportResponse;
      try {
        res = await raceDeadline(transport({ url, address, method, headers, maxBytes, deadline, signal: ac.signal }), ac.signal, url.href);
      } catch (e) {
        if (e instanceof SafeFetchError) throw e;
        throw ac.signal.aborted ? new SafeFetchError("timeout", url.href) : new SafeFetchError("network", url.href, (e as Error).message);
      }
      const h = flatHeaders(res.headers);
      if (REDIRECT.has(res.status) && h.location) {
        if (hop >= maxRedirects) throw new SafeFetchError("too_many_redirects", url.href);
        let next: URL;
        try { next = new URL(h.location, url); } catch { throw new SafeFetchError("invalid_url", h.location); }
        next = checkUrl(next.href, opts.allowPorts);
        if (next.origin !== url.origin) headers = Object.fromEntries(Object.entries(headers).filter(([k]) => !CREDENTIAL_HEADERS.includes(k)));
        if (res.status === 303) method = "GET";
        redirects.push(next.href);
        url = next;
        continue;
      }
      const contentType = (h["content-type"] ?? "").split(";")[0].trim().toLowerCase();
      if (opts.accept && res.status < 400 && !opts.accept.test(contentType)) throw new SafeFetchError("bad_content_type", url.href, contentType);
      const body = res.body;
      const finalUrl = url.href;
      const charset = /charset=([\w-]+)/i.exec(h["content-type"] ?? "")?.[1]?.toLowerCase();
      const text = () => {
        try { return new TextDecoder(charset && charset !== "utf8" ? charset : "utf-8", { fatal: false }).decode(body); } catch { return body.toString("utf8"); }
      };
      return {
        url: rawUrl, finalUrl, status: res.status, ok: res.status >= 200 && res.status < 300, headers: h, contentType, body, redirects,
        address: address.address, text,
        untrusted: (maxChars = 50_000) => ({ source: `web:${url.hostname}`, text: text().slice(0, maxChars) }),
      };
    }
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onOuterAbort);
  }
}

function raceDeadline<T>(p: Promise<T>, signal: AbortSignal, url: string): Promise<T> {
  if (signal.aborted) return Promise.reject(new SafeFetchError("timeout", url));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new SafeFetchError("timeout", url));
    signal.addEventListener("abort", onAbort, { once: true });
    p.then((v) => { signal.removeEventListener("abort", onAbort); resolve(v); }, (e) => { signal.removeEventListener("abort", onAbort); reject(e); });
  });
}
