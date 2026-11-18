/**
 * Client links service (wave 4, package 4-0; SPEC §4.9, §9.5, D-44).
 *
 *   const { token, url } = await createLink(tx, { purpose: "order", ref: { type: "order", id }, contactId, business }, actor);
 *   const r = await resolveLink(token, { purpose: "order" });   // r.ok ? r.link : → goneResponse()
 *   await recordView(r.link);                                    // page open: views / first_seen / last_seen + `link.viewed`
 *   await revokeLink(tx, linkId, actor);                         // or revokeLinksFor(tx, ref, purpose)
 *
 * `resolveLink` gives ONE answer `{ ok: false }` for an unknown, foreign (other purpose / other object), expired or
 * revoked token, or for a link whose object is gone — the caller shows the same 410 for all of them.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business, ClientLink, LinkPurpose } from "../db/schema";
import { LINK_PURPOSES } from "../db/schema";
import { env } from "../env";
import { entityDef, isEntityType } from "../entities";
import { emit, mutate, withTx, type Actor, type Tx } from "../mutate";
import { hashLinkToken, isLinkToken, newLinkToken, PURPOSE_PREFIX } from "./token";

export type { ClientLink, LinkPurpose };
export { LINK_PURPOSES };

/** Default lifetime by purpose, days. */
export const LINK_TTL_DAYS: Record<LinkPurpose, number> = { quote: 45, order: 120, measure: 14, feedback: 30, waiver: 30, book: 30, invoice: 120, photo_consent: 90 };
export const MAX_TTL_DAYS = 365;
/** A reopen within this time is not a new view («открыто 3 раза» counts visits, not reloads). */
export const VIEW_DEDUPE_MS = 10 * 60_000;

export const PURPOSE_LABEL: Record<LinkPurpose, string> = {
  quote: "КП", order: "Статус заказа", measure: "Замер", feedback: "Отзыв", waiver: "Анкета здоровья", book: "Заявка на запись", invoice: "Счёт", photo_consent: "Согласие на фото в рекламе",
};

export class LinkError extends Error {
  httpStatus = 422;
}

export type CreateLinkInput = {
  purpose: LinkPurpose;
  /** Entity registry object the link opens (src/lib/entities.ts). */
  ref: { type: string; id: string };
  contactId?: string | null;
  /** Pass it when the object was created in the same transaction (the registry loader reads outside `tx`). */
  business?: Business | null;
  lang?: "ru" | "lv" | "en";
  /** Default: LINK_TTL_DAYS[purpose]. `null` = never expires (avoid). */
  ttlDays?: number | null;
  expiresAt?: Date | null;
  data?: Record<string, unknown>;
  now?: Date;
};

export type CreatedLink = { id: string; token: string; url: string; path: string; expiresAt: Date | null };

export function linkPath(purpose: LinkPurpose, token: string): string {
  return `/${PURPOSE_PREFIX[purpose]}/${token}`;
}

export function linkUrl(purpose: LinkPurpose, token: string): string {
  return `${env().APP_URL.replace(/\/+$/, "")}${linkPath(purpose, token)}`;
}

/**
 * Create a link. The token is returned once (put it into the message / show it to the user) and never stored.
 * Audit: `client_link` / `link_created` (no token, no hash in the audit row).
 */
export async function createLink(tx: Tx, input: CreateLinkInput, actor: Actor): Promise<CreatedLink> {
  if (!(LINK_PURPOSES as readonly string[]).includes(input.purpose)) throw new LinkError(`Неизвестное назначение ссылки: ${input.purpose}`);
  if (!isEntityType(input.ref.type)) throw new LinkError(`Неизвестный тип объекта: ${input.ref.type}`);
  let business = input.business;
  if (business === undefined) {
    const def = entityDef(input.ref.type);
    const row = await def.load(input.ref.id);
    if (!row) throw new LinkError("Объект для ссылки не найден: возможно, он удалён.");
    business = def.business(row);
  }
  const now = input.now ?? new Date();
  let expiresAt: Date | null;
  if (input.expiresAt !== undefined) expiresAt = input.expiresAt;
  else if (input.ttlDays === null) expiresAt = null;
  else {
    const days = Math.min(MAX_TTL_DAYS, Math.max(1, Math.round(input.ttlDays ?? LINK_TTL_DAYS[input.purpose])));
    expiresAt = new Date(now.getTime() + days * 86_400_000);
  }
  const token = newLinkToken();
  const [row] = await tx.insert(schema.clientLinks).values({
    tokenHash: hashLinkToken(token), purpose: input.purpose, refType: input.ref.type, refId: input.ref.id, business: business ?? null,
    contactId: input.contactId ?? null, lang: input.lang ?? "ru", data: input.data ?? {}, expiresAt,
    createdBy: actor.kind === "user" ? actor.id ?? null : null, createdAt: now,
  }).returning({ id: schema.clientLinks.id });
  await mutate(tx, {
    entityType: "client_link", entityId: row.id, action: "link_created", actor,
    changes: { purpose: [null, input.purpose], ref: [null, `${input.ref.type}:${input.ref.id}`], expiresAt: [null, expiresAt?.toISOString() ?? null] },
  });
  return { id: row.id, token, url: linkUrl(input.purpose, token), path: linkPath(input.purpose, token), expiresAt };
}

export type ResolvedLink = ClientLink;
export type ResolveResult = { ok: true; link: ResolvedLink; entity: Record<string, unknown> } | { ok: false };

export type ResolveOptions = {
  /** Expected purpose(s); a token of another purpose is «foreign» → unavailable. */
  purpose?: LinkPurpose | readonly LinkPurpose[] | null;
  /** Expected object (e.g. a POST that names the order): mismatch → unavailable. */
  ref?: { type: string; id: string };
  now?: Date;
  /** Skip loading the object (middleware gate): the page resolves again with the object. */
  skipEntity?: boolean;
};

const UNAVAILABLE: ResolveResult = { ok: false };

/** Look a token up. Never throws for bad input; never tells why a link is unavailable. */
export async function resolveLink(token: string | null | undefined, opts: ResolveOptions = {}): Promise<ResolveResult> {
  if (!isLinkToken(token)) return UNAVAILABLE;
  const [link] = await db().select().from(schema.clientLinks).where(eq(schema.clientLinks.tokenHash, hashLinkToken(token)));
  if (!link) return UNAVAILABLE;
  const now = opts.now ?? new Date();
  if (link.revokedAt) return UNAVAILABLE;
  if (link.expiresAt && link.expiresAt.getTime() <= now.getTime()) return UNAVAILABLE;
  if (opts.purpose) {
    const list: readonly LinkPurpose[] = typeof opts.purpose === "string" ? [opts.purpose] : opts.purpose;
    if (!list.includes(link.purpose)) return UNAVAILABLE;
  }
  if (opts.ref && (opts.ref.type !== link.refType || opts.ref.id !== link.refId)) return UNAVAILABLE;
  if (opts.skipEntity) return { ok: true, link, entity: {} };
  if (!isEntityType(link.refType)) return UNAVAILABLE;
  const entity = await entityDef(link.refType).load(link.refId).catch(() => null);
  if (!entity) return UNAVAILABLE;
  return { ok: true, link, entity };
}

/** Revoke one link (idempotent). Audit `client_link` / `status`. */
export async function revokeLink(tx: Tx, linkId: string, actor: Actor, now = new Date()): Promise<boolean> {
  const [row] = await tx.update(schema.clientLinks).set({ revokedAt: now, revokedBy: actor.kind === "user" ? actor.id ?? null : null })
    .where(and(eq(schema.clientLinks.id, linkId), isNull(schema.clientLinks.revokedAt))).returning({ id: schema.clientLinks.id });
  if (!row) return false;
  await mutate(tx, { entityType: "client_link", entityId: linkId, action: "status", actor, changes: { revokedAt: [null, now.toISOString()] } });
  return true;
}

/** Revoke every live link of an object (e.g. a new quote version replaces the old link). Returns the count. */
export async function revokeLinksFor(tx: Tx, ref: { type: string; id: string }, actor: Actor, purpose?: LinkPurpose, now = new Date()): Promise<number> {
  const rows = await tx.select({ id: schema.clientLinks.id }).from(schema.clientLinks).where(and(
    eq(schema.clientLinks.refType, ref.type), eq(schema.clientLinks.refId, ref.id), isNull(schema.clientLinks.revokedAt),
    purpose ? eq(schema.clientLinks.purpose, purpose) : sql`true`,
  ));
  let n = 0;
  for (const r of rows) if (await revokeLink(tx, r.id, actor, now)) n++;
  return n;
}

/** Links of an object for the card («Ссылки клиента»): newest first, no tokens. */
export async function linksFor(ref: { type: string; id: string }): Promise<ClientLink[]> {
  return db().select().from(schema.clientLinks)
    .where(and(eq(schema.clientLinks.refType, ref.type), eq(schema.clientLinks.refId, ref.id)))
    .orderBy(sql`${schema.clientLinks.createdAt} desc`);
}

export type ViewResult = { views: number; counted: boolean; first: boolean };

/**
 * A client opened the page. Updates `first_seen_at`/`last_seen_at` always; `views` only if the previous open was
 * more than 10 minutes ago. A counted view emits `link.viewed` (entity = the linked object) — 4A turns it into
 * «КП открыто 3 раза».
 */
export async function recordView(link: Pick<ClientLink, "id">, now = new Date()): Promise<ViewResult> {
  return withTx(async (tx) => {
    const [cur] = await tx.select().from(schema.clientLinks).where(eq(schema.clientLinks.id, link.id)).for("update");
    if (!cur) return { views: 0, counted: false, first: false };
    const first = !cur.firstSeenAt;
    const counted = !cur.lastSeenAt || now.getTime() - cur.lastSeenAt.getTime() >= VIEW_DEDUPE_MS;
    const views = cur.views + (counted ? 1 : 0);
    await tx.update(schema.clientLinks).set({ views, lastSeenAt: now, firstSeenAt: cur.firstSeenAt ?? now }).where(eq(schema.clientLinks.id, cur.id));
    if (counted) {
      await emit(tx, "link.viewed", {
        data: { linkId: cur.id, purpose: cur.purpose, views, first },
        entity: { type: cur.refType, id: cur.refId }, business: cur.business, actor: { kind: "client_link", id: cur.id },
        dedupeKey: `link.viewed:${cur.id}:${views}`,
      });
    }
    return { views, counted, first };
  });
}
