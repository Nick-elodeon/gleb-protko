/**
 * Journal of cabinet actions (M3-10, `11` §8.3): every `ads_actions` row is chained. `hash = sha256(prev_hash + canonical(request))`
 * over the fields that never change after the row is written (what, where, before → after, who asked, the key). Status, timestamps
 * and the platform request id move with the execution and are not part of the chain (they are audited through `audit_log`).
 * A row edited or deleted by hand breaks the chain: `verifyChain()` (nightly) names the first broken row.
 */
import { createHash, randomUUID } from "node:crypto";
import { asc, desc, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AdsAction } from "@/lib/db/schema";
import type { Tx } from "@/lib/mutate";

type NewAction = typeof schema.adsActions.$inferInsert;

/** JSON with sorted keys (the same object always gives the same text). */
export function canonical(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (v instanceof Date) return JSON.stringify(v.toISOString());
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
}

/** The immutable part of a row. */
export function chainBody(r: Pick<AdsAction, "id" | "business" | "platform" | "accountId" | "kind" | "targetLevel" | "targetExternalId" | "before" | "after" | "fingerprintBefore" | "requestKey" | "requestHash" | "approvalId" | "cardId" | "initiator" | "requestedBy" | "revertOf" | "isTest" | "model" | "promptVersion" | "createdAt">) {
  return {
    id: r.id, business: r.business ?? null, platform: r.platform, accountId: r.accountId, kind: r.kind, targetLevel: r.targetLevel, targetExternalId: r.targetExternalId,
    before: r.before ?? {}, after: r.after ?? {}, fingerprintBefore: r.fingerprintBefore ?? null, requestKey: r.requestKey, requestHash: r.requestHash,
    approvalId: r.approvalId ?? null, cardId: r.cardId ?? null, initiator: r.initiator, requestedBy: r.requestedBy ?? null, revertOf: r.revertOf ?? null,
    isTest: !!r.isTest, model: r.model ?? null, promptVersion: r.promptVersion ?? null, createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : String(r.createdAt),
  };
}

export const chainHash = (prev: string, body: unknown) => createHash("sha256").update(prev).update("\n").update(canonical(body)).digest("hex");

/** Insert one action into the chain (serialised by a transaction-level advisory lock). */
export async function insertAction(tx: Tx, values: Omit<NewAction, "id" | "prevHash" | "hash" | "createdAt" | "seq"> & { createdAt?: Date }): Promise<AdsAction> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('ads_actions_chain'))`);
  const [last] = await tx.select({ hash: schema.adsActions.hash }).from(schema.adsActions).orderBy(desc(schema.adsActions.seq)).limit(1);
  const prevHash = last?.hash ?? "";
  const row = { ...values, id: randomUUID(), createdAt: values.createdAt ?? new Date() } as NewAction & { id: string; createdAt: Date };
  const hash = chainHash(prevHash, chainBody(row as unknown as AdsAction));
  const [ins] = await tx.insert(schema.adsActions).values({ ...row, prevHash, hash }).returning();
  return ins;
}

export type ChainCheck = { ok: boolean; rows: number; brokenAt: { id: string; seq: number; why: "hash" | "link" | "tail" } | null };

/** Where the last successful check ended (`settings`, key `ads.chain_anchor`): deleting the newest rows (the tail) breaks no link. */
export const CHAIN_ANCHOR_KEY = "ads.chain_anchor";
type Anchor = { seq: number; hash: string; id: string; at: string };

async function readAnchor(): Promise<Anchor | null> {
  const rows = (await db().execute(sql`select value from settings where key = ${CHAIN_ANCHOR_KEY} and business is null limit 1`)) as unknown as { value: Anchor }[];
  return rows[0]?.value ?? null;
}
async function writeAnchor(a: Anchor) {
  await db().execute(sql`insert into settings (key, business, value, updated_at) values (${CHAIN_ANCHOR_KEY}, null, ${JSON.stringify(a)}::jsonb, now())
    on conflict (key, (coalesce(business, ''))) do update set value = excluded.value, updated_at = now()`);
}

/** Recompute the whole chain in order; the anchor of the previous check must still be there (M3 review: tail deletion). */
export async function verifyChain(o: { anchor?: boolean } = {}): Promise<ChainCheck> {
  const rows = await db().select().from(schema.adsActions).orderBy(asc(schema.adsActions.seq));
  let prev = "";
  for (const r of rows) {
    if (r.prevHash !== prev) return { ok: false, rows: rows.length, brokenAt: { id: r.id, seq: r.seq, why: "link" } };
    if (chainHash(r.prevHash, chainBody(r)) !== r.hash) return { ok: false, rows: rows.length, brokenAt: { id: r.id, seq: r.seq, why: "hash" } };
    prev = r.hash;
  }
  const anchor = await readAnchor();
  if (anchor && !rows.some((r) => r.seq === anchor.seq && r.hash === anchor.hash && r.id === anchor.id)) {
    return { ok: false, rows: rows.length, brokenAt: { id: anchor.id, seq: anchor.seq, why: "tail" } };
  }
  const last = rows[rows.length - 1];
  if (o.anchor !== false && last) await writeAnchor({ seq: last.seq, hash: last.hash, id: last.id, at: new Date().toISOString() });
  return { ok: true, rows: rows.length, brokenAt: null };
}
