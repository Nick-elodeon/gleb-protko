/**
 * One «link unavailable» answer for every case (SPEC §3.19): foreign, expired, revoked, unknown token — the same
 * status (410), the same bytes. No business, no brand, no hint of what the token was: nothing to tell apart by brute force.
 * Edge-safe (no DB).
 */
import { PUBLIC_HEADERS } from "./csp";

export const GONE_TITLE = "Ссылка больше не действует";
export const GONE_TEXT = "Возможно, срок ссылки закончился или её заменили новой. Напишите или позвоните нам — пришлём актуальную.";
export const TOO_MANY_TITLE = "Слишком много запросов";

export function tooManyText(retryAfterSec: number): string {
  const min = Math.max(1, Math.ceil(retryAfterSec / 60));
  return `Слишком много попыток. Подождите ${min} мин. и попробуйте снова.`;
}

const STATIC_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** A static page without scripts (used for 410 / 429 / form errors). */
export function messageHtml(title: string, text: string, back?: string): string {
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer"><title>${esc(title)}</title><style>body{margin:0;font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;background:#F4F5F2;color:#1B1F1D}main{max-width:440px;margin:18vh auto 0;padding:0 24px}h1{font-size:22px;line-height:1.25;margin:0 0 12px}p{margin:0 0 16px;color:#4A524E}a{color:#1B1F1D;font-weight:600}</style></head><body><main><h1>${esc(title)}</h1><p>${esc(text)}</p>${back ? `<p><a href="${esc(back)}">Вернуться</a></p>` : ""}</main></body></html>`;
}

const headers = (type: string, extra: Record<string, string> = {}) => ({ ...PUBLIC_HEADERS, "Content-Type": type, "Content-Security-Policy": STATIC_CSP, ...extra });

/** 410 for a page request (HTML) or an API/fetch request (JSON). Same text in both. */
export function goneResponse(asJson = false): Response {
  if (asJson) return new Response(JSON.stringify({ error: GONE_TITLE, gone: true }), { status: 410, headers: headers("application/json; charset=utf-8") });
  return new Response(messageHtml(GONE_TITLE, GONE_TEXT), { status: 410, headers: headers("text/html; charset=utf-8") });
}

export function tooManyResponse(retryAfterSec: number, asJson = false): Response {
  const extra = { "Retry-After": String(Math.max(1, Math.ceil(retryAfterSec))) };
  if (asJson) return new Response(JSON.stringify({ error: tooManyText(retryAfterSec) }), { status: 429, headers: headers("application/json; charset=utf-8", extra) });
  return new Response(messageHtml(TOO_MANY_TITLE, tooManyText(retryAfterSec)), { status: 429, headers: headers("text/html; charset=utf-8", extra) });
}

export function errorResponse(status: number, text: string, asJson: boolean, back?: string): Response {
  if (asJson) return new Response(JSON.stringify({ error: text }), { status, headers: headers("application/json; charset=utf-8") });
  return new Response(messageHtml(status >= 500 ? "Сервис временно недоступен" : "Проверьте данные", text, back), { status, headers: headers("text/html; charset=utf-8") });
}
