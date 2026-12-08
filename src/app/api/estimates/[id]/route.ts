import { z } from "zod";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { HttpError } from "@/lib/auth";
import { userActor } from "@/lib/mutate";
import {
  assertEstimateLinks, calcContext, duplicateEstimate, refreshPrices, rulesFor, suggestPosition, estimatesSession, getEstimate, linkOrder, saveEstimate, setStatus, StaleEstimate, toQuote,
} from "@/lib/estimates/service";
import { parseToDoc } from "@/lib/estimates/parse";
import { EstimateDoc, ESTIMATE_STATUSES } from "@/lib/estimates/types";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };
const idOf = async (c: Ctx) => uuidParam((await c.params).id, "Смета");

export const GET = route(async (_req: Request, ctx: Ctx) => {
  await estimatesSession(false);
  return json({ estimate: await getEstimate(await idOf(ctx)) });
});

const Save = z.object({ doc: EstimateDoc, rev: z.number().int().min(1), status: z.enum(ESTIMATE_STATUSES).optional() });

/** Autosave of the whole document with the revision it was loaded at (409 + the current row when someone saved in between). */
export const PATCH = route(async (req: Request, ctx: Ctx) => {
  await estimatesSession(true);
  const id = await idOf(ctx);
  const b = await parseBody(req, Save);
  try {
    return json({ estimate: await saveEstimate(id, b.doc, b.rev, { status: b.status }) });
  } catch (e) {
    if (e instanceof StaleEstimate) return json({ error: e.message, estimate: e.current }, 409);
    throw e;
  }
});

const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("duplicate") }),
  z.object({ action: z.literal("status"), status: z.enum(ESTIMATE_STATUSES) }),
  z.object({ action: z.literal("parse"), text: z.string().trim().min(3).max(6000), mode: z.enum(["append", "replace"]).default("append"), rev: z.number().int().min(1) }),
  z.object({ action: z.literal("link_order"), orderId: z.string().uuid().nullable() }),
  z.object({ action: z.literal("to_quote") }),
  z.object({ action: z.literal("refresh_prices"), rev: z.number().int().min(1) }),
  z.object({ action: z.literal("suggest"), rev: z.number().int().min(1), positionId: z.string().min(1).max(40),
    choice: z.object({ key: z.string().max(40), item: z.number().int().min(0).optional(), value: z.string().max(40) }).optional() }),
]);

export const POST = route(async (req: Request, ctx: Ctx) => {
  const s = await estimatesSession(true);
  const id = await idOf(ctx);
  const b = await parseBody(req, Action);
  const e = await getEstimate(id);
  await assertEstimateLinks(s, { orderId: e.orderId });
  switch (b.action) {
    case "duplicate": return json({ estimate: await duplicateEstimate(id, { id: s.userId }) }, 201);
    case "status": return json({ estimate: await setStatus(id, b.status) });
    case "link_order": {
      await assertEstimateLinks(s, { orderId: b.orderId });
      return json({ estimate: await linkOrder(id, b.orderId) });
    }
    case "to_quote": return json(await toQuote(id, { id: s.userId, name: s.name }));
    case "suggest": {
      try {
        return json(await suggestPosition(id, b.rev, b.positionId, b.choice));
      } catch (err) {
        if (err instanceof StaleEstimate) return json({ error: err.message, estimate: err.current }, 409);
        throw err;
      }
    }
    case "refresh_prices": {
      try {
        const r = await refreshPrices(id, b.rev);
        return json({ estimate: r.estimate, rules: await rulesFor(r.estimate), changed: r.changed });
      } catch (err) {
        if (err instanceof StaleEstimate) return json({ error: err.message, estimate: err.current }, 409);
        throw err;
      }
    }
    case "parse": {
      if (b.rev !== e.rev) throw new HttpError(409, "Смета изменилась в другой вкладке: обновите страницу.");
      const { rules, catalog } = await calcContext();
      // An untouched position of the empty sheet (no sizes, no fabric, no extras) is replaced, not kept above the new ones.
      const used = (p: (typeof e.doc.positions)[number]) => p.width || p.height || p.cornice || p.room.trim() || p.extras.length || p.blocks.some((x) => x.lines.fabric.name.trim());
      const base = { ...e.doc, positions: b.mode === "append" ? e.doc.positions.filter(used) : [] };
      const r = await parseToDoc(b.text, { rules, catalog, actor: userActor(s.userId), entityId: id, base });
      const saved = await saveEstimate(id, r.doc, e.rev);
      return json({ estimate: saved, parse: { mode: r.mode, reasonText: r.reasonText, positions: r.positions } });
    }
  }
});
