/** Changes of one material by a person (M1-6/M1-11): every one is audited; rights are checked by the caller (`pool.write`, `pool.consent`, `pool.ai_allow`). */
import { eq, and, isNull } from "drizzle-orm";
import { db, schema } from "../db";
import type { Session } from "../auth";
import { can } from "../auth/can";
import { mutate, userActor, withTx } from "../mutate";
import type { MaterialItem, MaterialState } from "../db/schema/pool";
import { refreshReadiness } from "./consent";
import { textHasSpecialCategory } from "../ai/classes";

export class PoolActionError extends Error { constructor(message: string, public status = 400) { super(message); } }

export type MaterialPatch = {
  peopleState?: "none" | "present"; business?: "polar" | "homestory" | null; state?: Extract<MaterialState, "inbox" | "ready" | "archived" | "trashed" | "hold">;
  holdReason?: string | null; title?: string | null; note?: string | null; tagsManual?: string[]; season?: string | null;
  confirmRights?: boolean; rights?: MaterialItem["rights"]; minorsPossible?: boolean; aiAllowed?: boolean;
};

export async function patchMaterial(session: Session, id: string, p: MaterialPatch): Promise<MaterialItem & { transcriptionQueued: number }> {
  const M = schema.materialItems;
  const [cur] = await db().select().from(M).where(and(eq(M.id, id), isNull(M.deletedAt)));
  if (!cur || !can(session, "pool.read", { type: "material", business: cur.business })) throw new PoolActionError("Материал не найден", 404);
  if (!can(session, "pool.write", { type: "material", business: cur.business })) throw new PoolActionError("Нет права менять материалы", 403);
  if (p.business !== undefined && p.business !== null && !session.businesses.includes(p.business)) throw new PoolActionError("Нет доступа к этому бизнесу", 403);
  // «Общее» is seen by the other business too: only someone of both businesses (or the owner) moves a material there (M1 review)
  if (p.business === null && cur.business !== null && session.businesses.length < 2) throw new PoolActionError("Перенести в «Общее» может сотрудник обоих бизнесов или владелец", 403);
  if ((p.confirmRights || p.rights !== undefined) && !can(session, "pool.consent")) throw new PoolActionError("Права на материал подтверждает владелец или менеджер", 403);
  if (p.aiAllowed === true) {
    if (!can(session, "pool.ai_allow")) throw new PoolActionError("ИИ разрешает только владелец, с повторным подтверждением входа", 403);
    // the state AFTER this patch decides (a patch «есть люди» + «можно ИИ» in one request must not open AI)
    const people = p.peopleState ?? cur.peopleState, minors = p.minorsPossible ?? cur.minorsPossible;
    const sensitive = p.note !== undefined ? (p.note ? textHasSpecialCategory(p.note) : false) : cur.sensitive;
    if (people !== "none" || minors || sensitive || cur.kind === "text" || cur.kind === "voice") throw new PoolActionError("Материал с людьми, детьми или особыми данными ИИ не показывается", 409);
  }
  const set: Partial<typeof M.$inferInsert> = { updatedAt: new Date() };
  const now = new Date();
  if (p.peopleState) Object.assign(set, { peopleState: p.peopleState, peopleSource: "human", peopleSetBy: session.userId, peopleSetAt: now, ...(p.peopleState === "present" ? { aiAllowed: false } : {}) });
  if (p.business !== undefined) set.business = p.business;
  if (p.state) {
    set.state = p.state;
    set.holdReason = p.state === "hold" ? (p.holdReason ?? "owner") : null;
  }
  if (p.title !== undefined) set.title = p.title?.slice(0, 120) ?? null;
  if (p.note !== undefined) { set.note = p.note?.slice(0, 2000) ?? null; set.sensitive = p.note ? textHasSpecialCategory(p.note) : false; }
  if (p.tagsManual) set.tagsManual = [...new Set(p.tagsManual.map((t) => t.trim().toLowerCase()).filter(Boolean))].slice(0, 30);
  if (p.season !== undefined) set.season = p.season;
  if (p.rights) set.rights = p.rights;
  if (p.confirmRights) Object.assign(set, { rightsConfirmedBy: session.userId, rightsConfirmedAt: now });
  if (p.minorsPossible !== undefined) set.minorsPossible = p.minorsPossible;
  if (p.aiAllowed !== undefined) Object.assign(set, p.aiAllowed ? { aiAllowed: true, aiAllowedBy: session.userId, aiAllowedAt: now } : { aiAllowed: false, aiAllowedBy: null, aiAllowedAt: null });
  // people present / possible minors close AI whatever else the patch says
  if (p.peopleState === "present" || p.minorsPossible === true) Object.assign(set, { aiAllowed: false, aiAllowedBy: null, aiAllowedAt: null });
  return withTx(async (tx) => {
    const [row] = await tx.update(M).set(set).where(eq(M.id, id)).returning();
    const changes: Record<string, [unknown, unknown]> = {};
    for (const k of Object.keys(p) as (keyof MaterialPatch)[]) changes[k] = [(cur as Record<string, unknown>)[k] ?? null, p[k]];
    await mutate(tx, { entityType: "material", entityId: id, actor: userActor(session.userId), changes });
    await refreshReadiness(tx, [id], now);
    return row;
  }).then(async (row) => {
    // «Общее» / another brand → a brand that allows the cloud: the transcript the ingest skipped is made now
    let transcriptionQueued = 0;
    if (p.business !== undefined && p.business !== cur.business) transcriptionQueued = await (await import("./transcribe")).queueMaterialTranscription([id], p.business).catch((e) => { console.error("[pool] transcription queue", (e as Error).message); return 0; });
    return Object.assign(row, { transcriptionQueued });
  });
}
