/**
 * Reading the pool (M1-6): cursor list with filters, scoped on the SERVER (`marketingScope()` / the user's businesses), consent badges per item.
 * Cursor = (captured_at desc, id desc) packed in base64url; never an offset (the list changes while the bot adds files).
 */
import { and, desc, eq, ilike, inArray, isNull, lt, ne, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { Session } from "../auth";
import { can } from "../auth/can";
import type { MaterialRights, MaterialState, PeopleState } from "../db/schema/pool";
import { checkMaterials, consentsFor, type GateCode } from "./consent";
import { libraryMaterial } from "./published-import";

export type PoolFilters = {
  business?: Business | "common" | null;
  /** The businesses the page may read (from `marketingScope().biz`); «Общее» (null) is always readable. */
  biz?: readonly Business[];
  state?: MaterialState | "needs_decision" | null;
  kind?: "photo" | "video" | "voice" | "text" | null;
  people?: PeopleState | null;
  rights?: MaterialRights | null;
  tag?: string | null;
  q?: string | null;
  collectionId?: string | null;
  unused?: boolean;
  from?: string | null;
  to?: string | null;
  orientation?: string | null;
  season?: string | null;
  /** Which date the list is sorted and grouped by: when it was shot (default; the add date when unknown) or when it was added. */
  sort?: "captured" | "added" | null;
};

export type PoolCard = {
  id: string; kind: string; business: Business | null; state: string; holdReason: string | null; peopleState: PeopleState; rights: MaterialRights;
  authorLabel: string | null; title: string | null; note: string | null; body: string | null; capturedAt: string | null; usesCount: number; ingestState: string;
  /** When added; `at` is the date the list is sorted by (shot or added, see `PoolFilters.sort`). */
  createdAt: string; at: string;
  minorsPossible: boolean; sensitive: boolean; aiAllowed: boolean; orientation: string | null; tags: string[];
  thumb: string | null;
  assetId: string | null;
  consent: { organic: GateCode | "ok"; paid: GateCode | "ok" };
  needsDecision: boolean;
  /** the stored file is lost (assets.original_missing_at, owner 12.12): shown «Файл потерян — пришлите заново», never offered for a montage */
  lost?: boolean;
  /** a video's length (assets.duration_sec): the badge on its thumbnail in the pickers (owner 15.12) */
  durationSec?: number | null;
};
export type PoolPage = { items: PoolCard[]; nextCursor: string | null };

export const encodeCursor = (at: Date | null, id: string) => Buffer.from(`${(at ?? new Date(0)).toISOString()}|${id}`).toString("base64url");
export function decodeCursor(c: string | null | undefined): { at: Date; id: string } | null {
  if (!c) return null;
  try {
    const [at, id] = Buffer.from(c, "base64url").toString().split("|");
    const d = new Date(at);
    return Number.isNaN(d.getTime()) || !/^[0-9a-f-]{36}$/i.test(id) ? null : { at: d, id };
  } catch { return null; }
}

const M = schema.materialItems;

/** The date a list is sorted, grouped and filtered by. */
export const dateOf = (f: Pick<PoolFilters, "sort">): SQL<Date> =>
  f.sort === "added" ? sql<Date>`${M.createdAt}` : sql<Date>`coalesce(${M.capturedAt}, ${M.createdAt})`;

function where(session: Session, f: PoolFilters): SQL {
  const mine = (f.biz?.length ? f.biz : session.businesses).filter((b) => session.businesses.includes(b));
  const parts: (SQL | undefined)[] = [
    isNull(M.deletedAt),
    // working files the panel made (b-roll cuts, frames, drafts, remix, exports) are never library items
    libraryMaterial(),
    mine.length ? or(isNull(M.business), inArray(M.business, [...mine])) : isNull(M.business),
  ];
  if (f.business === "common") parts.push(isNull(M.business));
  else if (f.business && mine.includes(f.business)) parts.push(eq(M.business, f.business));
  if (f.state === "needs_decision") {
    parts.push(and(ne(M.state, "trashed"), ne(M.state, "archived"), or(
      eq(M.state, "hold"),
      and(eq(M.rights, "third_party"), isNull(M.rightsConfirmedAt)),
      eq(M.rights, "unknown"),
      eq(M.peopleState, "unknown"),
      and(eq(M.peopleState, "present"), sql`not exists (select 1 from material_consents c where c.material_id = ${M.id} and c.revoked_at is null and c.valid_until > now())`),
    )));
  } else if (f.state) parts.push(eq(M.state, f.state));
  else parts.push(ne(M.state, "trashed"), ne(M.state, "archived"));
  if (f.kind) parts.push(eq(M.kind, f.kind));
  if (f.people) parts.push(eq(M.peopleState, f.people));
  if (f.rights) parts.push(eq(M.rights, f.rights));
  if (f.orientation) parts.push(eq(M.orientation, f.orientation));
  if (f.season) parts.push(eq(M.season, f.season));
  if (f.unused) parts.push(eq(M.usesCount, 0));
  if (f.tag) parts.push(or(sql`${M.tagsManual} @> ${JSON.stringify([f.tag])}::jsonb`, sql`${M.tagsAi} @> ${JSON.stringify([f.tag])}::jsonb`));
  if (f.q?.trim()) {
    const like = `%${f.q.trim().replace(/[%_\\]/g, "\\$&")}%`;
    // round 2: the search of «Фото и видео» finds a word in the texts AND in the tags (own and the AI's)
    parts.push(or(ilike(M.note, like), ilike(M.body, like), ilike(M.title, like), ilike(M.description, like), sql`${M.tagsManual}::text ilike ${like}`, sql`${M.tagsAi}::text ilike ${like}`));
  }
  const d = dateOf(f);
  if (f.from) parts.push(sql`${d} >= (${f.from}::date::timestamp at time zone 'Europe/Riga')`);
  if (f.to) parts.push(sql`${d} < ((${f.to}::date + 1)::timestamp at time zone 'Europe/Riga')`);
  if (f.collectionId) parts.push(sql`${M.id} in (select material_id from material_collection_items where collection_id = ${f.collectionId})`);
  return and(...parts.filter(Boolean) as SQL[]) as SQL;
}

export async function listMaterials(session: Session, f: PoolFilters, o: { cursor?: string | null; limit?: number } = {}): Promise<PoolPage> {
  if (!can(session, "pool.read", { type: "material", business: null })) return { items: [], nextCursor: null };
  const limit = Math.min(Math.max(o.limit ?? 48, 1), 100);
  const cur = decodeCursor(o.cursor);
  const d = dateOf(f);
  const keyset = cur ? sql`(${d}, ${M.id}) < (${cur.at.toISOString()}::timestamptz, ${cur.id}::uuid)` : undefined;
  // A viewer never gets materials with people (13): they only see `people_state = none`.
  // M1 review: nor possible minors, nor notes with special data (health), nor text/voice bodies.
  const viewerOnly = viewerOnlyOf(session);
  const rows = (await db().select({ m: M, at: sql<string>`${d}`, lost: sql<boolean>`exists (select 1 from assets a where a.id = ${M.assetId} and a.original_missing_at is not null)`, dur: sql<number | null>`(select a.duration_sec from assets a where a.id = ${M.assetId})` })
    .from(M).where(and(where(session, f), keyset, viewerOnly))
    .orderBy(desc(d), desc(M.id)).limit(limit + 1)).map((r) => ({ ...r.m, sortAt: new Date(r.at), lost: r.lost === true, dur: r.dur == null ? null : Number(r.dur) }));
  const page = rows.slice(0, limit);
  const ids = page.map((r) => r.id);
  const organic = new Map((await checkMaterials(ids, "organic")).map((c) => [c.id, c.outcome]));
  const paid = new Map((await checkMaterials(ids, "paid_ads")).map((c) => [c.id, c.outcome]));
  const items: PoolCard[] = page.map((m) => {
    const o1 = organic.get(m.id), o2 = paid.get(m.id);
    const pending = m.state === "hold" || m.rights === "unknown" || (m.rights === "third_party" && !m.rightsConfirmedAt) || m.peopleState === "unknown";
    return {
      id: m.id, kind: m.kind, business: m.business, state: m.state, holdReason: m.holdReason, peopleState: m.peopleState, rights: m.rights,
      authorLabel: m.authorLabel, title: m.title, note: m.note, body: m.body, capturedAt: m.capturedAt?.toISOString() ?? null, createdAt: m.createdAt.toISOString(), at: m.sortAt.toISOString(), usesCount: m.usesCount,
      ingestState: m.ingestState, minorsPossible: m.minorsPossible, sensitive: m.sensitive, aiAllowed: m.aiAllowed, orientation: m.orientation,
      tags: [...(m.tagsManual ?? []), ...(m.tagsAi ?? [])],
      assetId: m.assetId ?? null,
      thumb: m.assetId && m.kind !== "text" && m.kind !== "voice" ? `/api/pool/${m.id}/thumb` : null,
      consent: { organic: o1 && !o1.ok ? o1.code : "ok", paid: o2 && !o2.ok ? o2.code : "ok" },
      needsDecision: pending,
      ...(m.lost ? { lost: true } : {}),
      ...(m.kind === "video" && m.dur ? { durationSec: m.dur } : {}),
    };
  });
  const last = page[page.length - 1];
  return { items, nextCursor: rows.length > limit && last ? encodeCursor(last.sortAt, last.id) : null };
}

/** A viewer never gets materials with people, possible minors, special data or text/voice bodies (the list's own rule). */
const viewerOnlyOf = (session: Session) => !can(session, "pool.read", { type: "material", business: null, dataClass: "C2" })
  ? and(eq(M.peopleState, "none"), eq(M.minorsPossible, false), eq(M.sensitive, false), inArray(M.kind, ["photo", "video"])) : undefined;

/**
 * Counts of the tabs of the pool page (for the same scope).
 * `all` (round 2, 13.12: «Все · 100» while the months summed to 66) = exactly what the «Все» list shows and the months split: every material
 * that is not archived or trashed. `inbox + needs + ready` is NOT a total: «needs» (a decision on people/rights) overlaps «inbox», «ready» and «hold».
 */
export async function poolCounts(session: Session, biz?: readonly Business[]) {
  const base = { biz } satisfies PoolFilters;
  const viewerOnly = viewerOnlyOf(session);
  const count = async (f: PoolFilters) => (await db().select({ n: sql<number>`count(*)::int` }).from(M).where(and(where(session, { ...base, ...f }), viewerOnly)))[0]?.n ?? 0;
  return { all: await count({}), inbox: await count({ state: "inbox" }), needs: await count({ state: "needs_decision" }), ready: await count({ state: "ready" }), hold: await count({ state: "hold" }) };
}

/** Round 3: how many materials match these filters (the same rows as the list, viewer rule too): «Все · N» follows the filter. */
export async function poolCount(session: Session, f: PoolFilters): Promise<number> {
  if (!can(session, "pool.read", { type: "material", business: null })) return 0;
  return (await db().select({ n: sql<number>`count(*)::int` }).from(M).where(and(where(session, f), viewerOnlyOf(session))))[0]?.n ?? 0;
}

export { consentsFor };

/** Months that have materials under these filters (no date filter), newest first: for the month jump bar. Same rows as the list (viewer rule too): the months sum to `poolCounts().all`. */
export async function poolMonths(session: Session, f: PoolFilters): Promise<{ month: string; n: number }[]> {
  if (!can(session, "pool.read", { type: "material", business: null })) return [];
  const d = dateOf(f);
  const m = sql<string>`to_char(${d} at time zone 'Europe/Riga', 'YYYY-MM')`;
  const rows = await db().select({ month: m, n: sql<number>`count(*)::int` }).from(M)
    .where(and(where(session, { ...f, from: null, to: null }), viewerOnlyOf(session))).groupBy(m).orderBy(desc(m));
  return rows.map((r) => ({ month: String(r.month), n: Number(r.n) }));
}
