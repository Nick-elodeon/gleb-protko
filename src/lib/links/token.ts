/**
 * Client link tokens (SPEC §9.5). Edge-safe parts only (no DB): the middleware imports this file.
 *
 * - token: 32 random bytes, base64url (43 chars) — shown once, in the URL;
 * - hash: sha256(token) hex — the only thing stored in `client_links.token_hash`;
 * - `maskPath()` hides tokens in any path before it reaches a log line.
 */
import { createHash, randomBytes } from "node:crypto";

export const TOKEN_BYTES = 32;
/** A client link token: exactly 43 base64url characters (32 bytes). */
export const LINK_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export function newLinkToken(): string {
  return randomBytes(TOKEN_BYTES).toString("base64url");
}

export function hashLinkToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** `/w/<43 chars>` (q, o, measure, f, w) inside a text: a client link that must not outlive the message it was made for. */
const LINK_IN_TEXT = /\/(q|o|i|measure|f|w|pc)\/[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g;
export const hasLinkToken = (text: string | null | undefined): boolean => !!text && new RegExp(LINK_IN_TEXT.source).test(text);
/** Replace the token of every client link in the text (the link stays readable as «/w/[ссылка закрыта]»). */
export const scrubLinkTokens = (text: string): string => text.replace(LINK_IN_TEXT, "/$1/[ссылка закрыта]");
export const isLinkToken = (v: unknown): v is string => typeof v === "string" && LINK_TOKEN_RE.test(v);

/**
 * Public path prefixes (first path segment) → purpose. `p` is the demo / diagnostics page (ALLOW_DEMO only).
 * `/q/<22-char token>` is the legacy quote link (quotes.token) and is not a client link.
 */
export const PUBLIC_PREFIX = {
  q: "quote", o: "order", i: "invoice", measure: "measure", f: "feedback", w: "waiver", book: "book", pc: "photo_consent", p: null,
} as const satisfies Record<string, string | null>;
export type PublicPrefix = keyof typeof PUBLIC_PREFIX;

export const PURPOSE_PREFIX = { quote: "q", order: "o", invoice: "i", measure: "measure", feedback: "f", waiver: "w", book: "book", photo_consent: "pc" } as const;

/** Is this path a public (client) page or POST? */
export function isPublicPath(pathname: string): boolean {
  const seg = pathname.split("/")[1] ?? "";
  return Object.prototype.hasOwnProperty.call(PUBLIC_PREFIX, seg) && (pathname === `/${seg}` || pathname.startsWith(`/${seg}/`));
}

/**
 * Replace anything token-like in a public path: `/o/AbC…xyz/photo` → `/o/***`. Use for every log line, error
 * report or redirect `next=` that could carry a public path.
 */
export function maskPath(pathname: string): string {
  if (isPublicPath(pathname)) {
    const seg = pathname.split("/")[1];
    return pathname.length > seg.length + 1 ? `/${seg}/***` : pathname;
  }
  return pathname.replace(/[A-Za-z0-9_-]{20,}/g, "***");
}
