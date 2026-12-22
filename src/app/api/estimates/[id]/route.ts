import { z } from "zod";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { HttpError, type Session } from "@/lib/auth";
import { userActor } from "@/lib/mutate";
import {
  assertEstimateLinks, calcContext, canEditRules, canSeeCost, duplicateEstimate, estimateFor, refreshPrices, rulesFor, stripCostRules, suggestPosition, estimatesSession,
  getEstimate, linkContact, linkOrder, saveEstimate, setStatus, StaleEstimate, toQuote,
} from "@/lib/estimates/service";
import { parseToDoc } from "@/lib/estimates/parse";
import { captureDraft, learnedInfo, noteEdit, reparseEstimate, teachFromWords } from "@/lib/estimates/learn";
import { EstimateDoc, ESTIMATE_STATUSES } from "@/lib/estimates/types";
import { applyAssistant, applyMethod, assistantHistory, dismissAssistant, proposeAssistant } from "@/lib/estimates/assistant";
import { t } from "@/i18n";
import { ASSISTANT_MAX_IMAGES, ASSISTANT_MAX_TEXT } from "@/lib/estimates/assistant-types";
import type { Estimate } from "@/lib/db/schema";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };
const idOf = async (c: Ctx) => uuidParam((await c.params).id, "Смета");

/** Every estimate in a response goes through `estimateFor`: purchase prices only for those who see the cost section. */
const view = (s: Session, e: Estimate) => estimateFor(s, e);
/** Learning: an edit of an estimate made from a description is learned 2 minutes after the last one (never blocks the edit). */
const learnLater = (id: string, final = false) => noteEdit(id, { final }).catch((err) => console.error("[estimate-learn] note", (err as Error).message));
const stale = (s: Session, err: unknown) => {
  if (err instanceof StaleEstimate) return json({ error: err.message, estimate: view(s, err.current) }, 409);
  throw err;
};

export const GET = route(async (_req: Request, ctx: Ctx) => {
  const s = await estimatesSession(false);
  return json({ estimate: view(s, await getEstimate(await idOf(ctx))) });
});

const Save = z.object({ doc: EstimateDoc, rev: z.number().int().min(1), status: z.enum(ESTIMATE_STATUSES).optional() });

/** Autosave of the whole document with the revision it was loaded at (409 + the current row when someone saved in between). */
export const PATCH = route(async (req: Request, ctx: Ctx) => {
  const s = await estimatesSession(true);
  const id = await idOf(ctx);
  const b = await parseBody(req, Save);
  try {
    const saved = await saveEstimate(id, b.doc, b.rev, { status: b.status, keepCost: !canSeeCost(s) });
    await learnLater(id, !!b.status && FINAL.has(b.status));
    return json({ estimate: view(s, saved) });
  } catch (e) { return stale(s, e); }
});

/** «Готова» / «Отправлена» / «Принята»: the estimate is final — learned right away. */
const FINAL = new Set<string>(["ready", "sent", "accepted"]);

const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("duplicate") }),
  z.object({ action: z.literal("status"), status: z.enum(ESTIMATE_STATUSES) }),
  z.object({ action: z.literal("parse"), text: z.string().trim().min(3).max(30000), mode: z.enum(["append", "replace"]).default("append"), rev: z.number().int().min(1) }),
  z.object({ action: z.literal("link_order"), orderId: z.string().uuid().nullable() }),
  // «Привязать клиента» in the editor's head: the estimate is kept in the client's card
  z.object({ action: z.literal("link_contact"), contactId: z.string().uuid().nullable() }),
  z.object({ action: z.literal("to_quote") }),
  z.object({ action: z.literal("refresh_prices"), rev: z.number().int().min(1) }),
  // «Что не так? Напишите — система запомнит» and «Пересчитать по тексту заново»
  z.object({ action: z.literal("teach"), text: z.string().trim().min(4).max(300), rev: z.number().int().min(1) }),
  z.object({ action: z.literal("reparse"), rev: z.number().int().min(1) }),
  // `resize`: the editor's own call after the window size / cornice / windows were typed (not a learning signal)
  // «Помощник сметы» (src/lib/estimates/assistant-types.ts): a proposal for any free-form request, «Применить», «Отклонить», the chat
  z.object({ action: z.literal("assistant"), text: z.string().trim().min(1).max(ASSISTANT_MAX_TEXT), images: z.array(z.string().max(40)).max(ASSISTANT_MAX_IMAGES).default([]), rev: z.number().int().min(1) }),
  z.object({ action: z.literal("assistant_apply"), proposalId: z.string().max(40), rev: z.number().int().min(1), remember: z.boolean().optional(), defaults: z.boolean().optional() }),
  // «Правила расчёта» (16.12): a method proposal — for all new estimates (owner / estimator) or only this estimate
  z.object({ action: z.literal("assistant_method"), proposalId: z.string().max(40), rev: z.number().int().min(1), scope: z.enum(["all", "this"]) }),
  z.object({ action: z.literal("assistant_dismiss"), proposalId: z.string().max(40) }),
  z.object({ action: z.literal("assistant_history") }),
  z.object({ action: z.literal("suggest"), rev: z.number().int().min(1), positionId: z.string().min(1).max(40), resize: z.boolean().optional(),
    choice: z.object({ key: z.string().max(40), item: z.number().int().min(0).optional(), value: z.string().max(40) }).optional() }),
]);

export const POST = route(async (req: Request, ctx: Ctx) => {
  const s = await estimatesSession(true);
  const id = await idOf(ctx);
  const b = await parseBody(req, Action);
  const e = await getEstimate(id);
  await assertEstimateLinks(s, { orderId: e.orderId });
  switch (b.action) {
    case "duplicate": return json({ estimate: view(s, await duplicateEstimate(id, { id: s.userId })) }, 201);
    case "status": {
      const saved = await setStatus(id, b.status);
      if (FINAL.has(b.status)) await learnLater(id, true);
      return json({ estimate: view(s, saved) });
    }
    case "teach": {
      try {
        const r = await teachFromWords(id, b.text, b.rev, s.userId);
        return json({ lesson: r.lesson, reparsed: r.reparsed, canReparse: r.canReparse, parse: r.parse, estimate: r.estimate ? view(s, r.estimate) : null, learned: await learnedInfo(id) });
      } catch (err) { return stale(s, err); }
    }
    case "reparse": {
      try {
        const r = await reparseEstimate(id, b.rev, userActor(s.userId));
        return json({ estimate: view(s, r.estimate), parse: r.parse, learned: await learnedInfo(id) });
      } catch (err) { return stale(s, err); }
    }
    case "assistant": {
      try { return json(await proposeAssistant(id, { text: b.text, images: b.images, rev: b.rev }, s.userId, s.name)); } catch (err) { return stale(s, err); }
    }
    case "assistant_apply": {
      try {
        if (b.defaults && !canEditRules(s)) throw new HttpError(403, t("estimates.api.deny"));
        const r = await applyAssistant(id, { proposalId: b.proposalId, rev: b.rev, remember: b.remember, defaults: b.defaults }, s.userId, s.name);
        // learning: positions filled from a description are its draft (as «Смета из описания»); any other change is an edit
        if (r.fill) await captureDraft(id, { sourceText: r.fill.source, doc: r.estimate.doc, preNotes: r.preNotes, lessonIds: r.fill.lessonIds, append: r.fill.append })
          .catch((err) => console.error("[estimate-learn] capture", (err as Error).message));
        else await learnLater(id);
        return json({ estimate: view(s, r.estimate), lessonId: r.lessonId, reapplied: r.reapplied, proposal: r.proposal, history: await assistantHistory(id) });
      } catch (err) { return stale(s, err); }
    }
    case "assistant_method": {
      if (b.scope === "all" && !canEditRules(s)) throw new HttpError(403, t("estimates.api.deny"));
      try {
        const r = await applyMethod(id, { proposalId: b.proposalId, rev: b.rev, scope: b.scope }, { id: s.userId, name: s.name });
        return json({ estimate: view(s, r.estimate), version: r.version, proposal: r.proposal, history: await assistantHistory(id) });
      } catch (err) { return stale(s, err); }
    }
    case "assistant_dismiss": {
      await dismissAssistant(id, b.proposalId);
      return json({ history: await assistantHistory(id) });
    }
    case "assistant_history": return json({ history: await assistantHistory(id) });
    case "link_order": {
      await assertEstimateLinks(s, { orderId: b.orderId });
      return json({ estimate: view(s, await linkOrder(id, b.orderId)) });
    }
    case "to_quote": return json(await toQuote(id, { id: s.userId, name: s.name }));
    case "link_contact": {
      await assertEstimateLinks(s, { contactId: b.contactId });
      return json({ estimate: view(s, await linkContact(id, b.contactId)) });
    }
    case "suggest": {
      try {
        const r = await suggestPosition(id, b.rev, b.positionId, b.choice);
        if (!b.resize) await learnLater(id);
        return json({ ...r, estimate: view(s, r.estimate) });
      } catch (err) { return stale(s, err); }
    }
    case "refresh_prices": {
      try {
        const r = await refreshPrices(id, b.rev);
        const rules = await rulesFor(r.estimate);
        return json({ estimate: view(s, r.estimate), rules: canSeeCost(s) ? rules : stripCostRules(rules), changed: r.changed });
      } catch (err) { return stale(s, err); }
    }
    case "parse": {
      if (b.rev !== e.rev) throw new HttpError(409, "Смета изменилась в другой вкладке: обновите страницу.");
      const { rules, catalog } = await calcContext();
      // An untouched position of the empty sheet (no sizes, no fabric, no extras) is replaced, not kept above the new ones.
      const used = (p: (typeof e.doc.positions)[number]) => p.width || p.height || p.cornice || p.room.trim() || p.extras.length || p.blocks.some((x) => x.lines.fabric.name.trim());
      const base = { ...e.doc, positions: b.mode === "append" ? e.doc.positions.filter(used) : [] };
      const r = await parseToDoc(b.text, { rules, catalog, actor: userActor(s.userId), entityId: id, base });
      const saved = await saveEstimate(id, r.doc, e.rev);
      await captureDraft(id, { sourceText: b.text, doc: saved.doc, preNotes: e.doc.notes, lessonIds: r.lessonIds, append: b.mode === "append" && base.positions.length > 0 })
        .catch((err) => console.error("[estimate-learn] capture", (err as Error).message));
      return json({ estimate: view(s, saved), parse: { mode: r.mode, reasonText: r.reasonText, positions: r.positions }, learned: await learnedInfo(id) });
    }
  }
});
