/**
 * One way to accept a public POST (SPEC §9.5): `export const POST = publicPost({...})` in a route handler under
 * `src/app/(public)/<prefix>/[token]/<action>/route.ts`.
 *
 * Order of checks (each one answers in Russian, HTML for a plain form, JSON for fetch):
 *   1. same origin (Sec-Fetch-Site / Origin)                       → 403
 *   2. rate limit by ip-hash + route (before any token lookup)     → 429
 *   3. link: token → `resolveLink(purpose)` (unknown/foreign/expired/revoked look the same) → 410
 *      + rate limit per link
 *   4. body size, parse (JSON, urlencoded, multipart)              → 413 / 400
 *   5. honeypot `website` filled → fake success, nothing written
 *   6. zod                                                          → 400 «Проверьте данные…»
 *   7. one transaction: `handle(tx, ctx)` (your mutate()/emit()) + `link.submitted` event + link submit counter
 *
 * The token never reaches a log line: errors are logged with `maskPath()`.
 */
import { eq, sql } from "drizzle-orm";
import { ZodError, z, type ZodType } from "zod";
import { schema } from "../db";
import type { LinkPurpose } from "../db/schema";
import { describeZod } from "../http";
import { emit, withTx, type Actor, type Tx } from "../mutate";
import { errorResponse, goneResponse, tooManyResponse } from "./gone";
import { PUBLIC_HEADERS } from "./csp";
import { hitRate, ipHash as ipHashOf, type RateRule } from "./rate-limit";
import { resolveLink, type ResolvedLink } from "./service";
import { maskPath } from "./token";

/** Hidden field that people never fill (CSS-hidden, tabindex -1, autocomplete off). */
export const HONEYPOT_FIELD = "website";
export const DEFAULT_IP_RATE: RateRule = { max: 10, windowMs: 10 * 60_000 };
export const DEFAULT_LINK_RATE: RateRule = { max: 30, windowMs: 60 * 60_000 };
export const MAX_JSON_BYTES = 64 * 1024;
/** Public forms with files (photos for /measure, /w signature…) — SPEC §9.3. */
export const MAX_MULTIPART_BYTES = 10 * 1024 * 1024;

export type PublicPostCtx<T> = {
  /** null only for `purpose: null` (a form without a link, e.g. /book). */
  link: ResolvedLink | null;
  /** The linked object (registry row). */
  entity: Record<string, unknown> | null;
  data: T;
  /** Multipart body (files), else null. */
  form: FormData | null;
  ipHash: string;
  /** `{ kind: "client_link", id }` (or `{ kind: "integration" }` without a link). Use it for mutate()/emit(). */
  actor: Actor;
  req: Request;
};

export type PublicPostResult = {
  /** Where a plain-HTML form goes after success (303). Default: the page with `?sent=<action>`. */
  redirect?: string;
  /** JSON answer for fetch callers. Default `{ ok: true }`. */
  json?: unknown;
  /** Entity for the `link.submitted` event when there is no link. */
  entity?: { type: string; id: string };
} | void;

export type PublicPostOptions<T> = {
  purpose: LinkPurpose | readonly LinkPurpose[] | null;
  /** Short name: "accept", "question", "submit"… (rate-limit key, event payload, default redirect). */
  action: string;
  schema: ZodType<T>;
  rate?: RateRule;
  linkRate?: RateRule;
  maxBytes?: number;
  handle: (tx: Tx, ctx: PublicPostCtx<T>) => Promise<PublicPostResult>;
};

type RouteCtx = { params: Promise<Record<string, string | string[] | undefined>> };

/** Checkbox / "true" → boolean for plain forms. */
export const formBool = z.preprocess((v) => v === true || v === "on" || v === "true" || v === "1", z.boolean());
/** Empty string from a plain form → undefined. */
export const formOptional = <S extends ZodType>(s: S) => z.preprocess((v) => (v === "" ? undefined : v), s.optional());

/** Same-origin check that survives `Referrer-Policy: no-referrer` (browsers then send `Origin: null` on form posts). */
export function sameOrigin(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site) return site === "same-origin" || site === "none";
  const origin = req.headers.get("origin");
  if (!origin || origin === "null") return true;
  try {
    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? new URL(req.url).host;
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

const wantsJson = (req: Request) => {
  const ct = req.headers.get("content-type") ?? "";
  const accept = req.headers.get("accept") ?? "";
  return ct.includes("application/json") || (accept.includes("application/json") && !accept.includes("text/html"));
};

function prefixOf(req: Request): string {
  return new URL(req.url).pathname.split("/")[1] ?? "public";
}

/** `/o/<token>/question` → `/o/<token>`; `/book/send` → `/book`. */
function pagePath(req: Request): string {
  const parts = new URL(req.url).pathname.split("/").filter(Boolean);
  return `/${parts.slice(0, Math.max(1, parts.length - 1)).join("/")}`;
}

function formToObject(fd: FormData | URLSearchParams): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of fd.entries()) {
    if (typeof v !== "string") continue;
    if (k in out) out[k] = ([] as unknown[]).concat(out[k], v);
    else out[k] = v;
  }
  return out;
}

class BodyError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function readBody(req: Request, maxBytes: number): Promise<{ data: unknown; form: FormData | null }> {
  const len = Number(req.headers.get("content-length") ?? "0");
  if (len > maxBytes) throw new BodyError(413, "Слишком большой запрос. Уменьшите файлы или текст.");
  const ct = req.headers.get("content-type") ?? "";
  if (ct.includes("multipart/form-data")) {
    const form = await req.formData().catch(() => { throw new BodyError(400, "Форма не разобрана. Обновите страницу и отправьте ещё раз."); });
    let size = 0;
    for (const [, v] of form.entries()) size += typeof v === "string" ? v.length : v.size;
    if (size > maxBytes) throw new BodyError(413, "Слишком большой запрос. Уменьшите файлы или текст.");
    return { data: formToObject(form), form };
  }
  const raw = await req.text();
  if (raw.length > maxBytes) throw new BodyError(413, "Слишком большой запрос. Сократите текст.");
  if (ct.includes("application/json")) {
    if (!raw.trim()) return { data: {}, form: null };
    try { return { data: JSON.parse(raw), form: null }; } catch { throw new BodyError(400, "Запрос не разобран. Обновите страницу и отправьте ещё раз."); }
  }
  return { data: formToObject(new URLSearchParams(raw)), form: null };
}

export function publicPost<T>(opts: PublicPostOptions<T>) {
  return async (req: Request, ctx?: RouteCtx): Promise<Response> => {
    const asJson = wantsJson(req);
    const back = pagePath(req);
    try {
      if (!sameOrigin(req)) return errorResponse(403, "Запрос отклонён: откройте страницу по ссылке ещё раз.", asJson);
      const ip = ipHashOf(req);
      const ipRule = opts.rate ?? DEFAULT_IP_RATE;
      const r1 = await hitRate(`pub:${prefixOf(req)}:${opts.action}:${ip}`, ipRule);
      if (!r1.ok) return tooManyResponse(r1.retryAfterSec, asJson);

      let link: ResolvedLink | null = null;
      let entity: Record<string, unknown> | null = null;
      if (opts.purpose !== null) {
        const params = ctx ? await ctx.params : {};
        const token = typeof params.token === "string" ? params.token : null;
        const res = await resolveLink(token, { purpose: opts.purpose });
        if (!res.ok) return goneResponse(asJson);
        link = res.link;
        entity = res.entity;
        const r2 = await hitRate(`link:${link.id}`, opts.linkRate ?? DEFAULT_LINK_RATE);
        if (!r2.ok) return tooManyResponse(r2.retryAfterSec, asJson);
      }

      const { data, form } = await readBody(req, opts.maxBytes ?? (req.headers.get("content-type")?.includes("multipart") ? MAX_MULTIPART_BYTES : MAX_JSON_BYTES));
      const sent = `${back}?sent=${encodeURIComponent(opts.action)}`;
      const hp = data && typeof data === "object" ? (data as Record<string, unknown>)[HONEYPOT_FIELD] : undefined;
      if (typeof hp === "string" && hp.trim() !== "") {
        // Bot: looks like success, writes nothing.
        return asJson ? Response.json({ ok: true }, { headers: PUBLIC_HEADERS }) : redirect303(sent);
      }
      if (data && typeof data === "object") delete (data as Record<string, unknown>)[HONEYPOT_FIELD];
      const parsed = opts.schema.parse(data);
      const actor: Actor = link ? { kind: "client_link", id: link.id } : { kind: "integration", id: "public" };
      const result = await withTx(async (tx) => {
        if (link) {
          // One submit per link at a time (double tap, two tabs): the second waits and sees the first one's result instead of
          // racing it into a unique violation (500). Re-checked under the lock: a link revoked meanwhile is the same 410.
          const [cur] = await tx.select({ revokedAt: schema.clientLinks.revokedAt, expiresAt: schema.clientLinks.expiresAt })
            .from(schema.clientLinks).where(eq(schema.clientLinks.id, link.id)).for("update");
          if (!cur || cur.revokedAt || (cur.expiresAt && cur.expiresAt.getTime() <= Date.now())) throw new LinkGone();
        }
        const out = await opts.handle(tx, { link, entity, data: parsed, form, ipHash: ip, actor, req });
        if (link) await tx.update(schema.clientLinks).set({ submits: sql`${schema.clientLinks.submits} + 1`, lastSubmitAt: new Date() }).where(eq(schema.clientLinks.id, link.id));
        const ent = link ? { type: link.refType, id: link.refId } : out?.entity;
        await emit(tx, "link.submitted", {
          data: { linkId: link?.id ?? null, purpose: link?.purpose ?? null, action: opts.action },
          entity: ent, business: link?.business ?? null, actor,
        });
        return out;
      });
      if (asJson) return Response.json(result?.json ?? { ok: true }, { headers: PUBLIC_HEADERS });
      return redirect303(result?.redirect ?? sent);
    } catch (e) {
      if (e instanceof BodyError) return errorResponse(e.status, e.message, asJson, back);
      if (e instanceof ZodError) return errorResponse(400, describeZod(e), asJson, back);
      const st = (e as { httpStatus?: number } | null)?.httpStatus;
      if (e instanceof Error && typeof st === "number" && st >= 400 && st < 500) {
        if (st === 410) return goneResponse(asJson);
        return errorResponse(st, e.message, asJson, back);
      }
      // Never log the raw error object (postgres errors carry query parameters = client text) or the path with the token.
      console.error("[public]", maskPath(new URL(req.url).pathname), e instanceof Error ? `${e.name}: ${e.message.slice(0, 200)}` : "error");
      return errorResponse(500, "Не получилось отправить. Попробуйте через минуту.", asJson, back);
    }
  };
}

function redirect303(location: string): Response {
  return new Response(null, { status: 303, headers: { ...PUBLIC_HEADERS, Location: location } });
}

/** Throw from `handle` to answer 410 (e.g. the quote was already accepted and the link is spent). */
export class LinkGone extends Error {
  httpStatus = 410;
  constructor() {
    super("gone");
  }
}
