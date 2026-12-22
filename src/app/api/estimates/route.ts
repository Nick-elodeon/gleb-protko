import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { userActor } from "@/lib/mutate";
import { calcContext, createEstimate, estimateFor, estimatesSession, listEstimates, orderChoices, assertEstimateLinks } from "@/lib/estimates/service";
import { parseToDoc } from "@/lib/estimates/parse";
import { captureDraft } from "@/lib/estimates/learn";
import { newDoc } from "@/lib/estimates/blank";
import { ESTIMATE_LANGS, ESTIMATE_STATUSES } from "@/lib/estimates/types";

export const dynamic = "force-dynamic";

/** List (search, status) or, with `?orders=…`, orders to link. HomeStory, roles that see orders and money. */
export const GET = route(async (req: Request) => {
  await estimatesSession(false);
  const u = new URL(req.url);
  if (u.searchParams.has("orders")) return json({ orders: await orderChoices(u.searchParams.get("orders") ?? "") });
  const st = u.searchParams.get("status") ?? "active";
  const status = (["all", "active", ...ESTIMATE_STATUSES] as string[]).includes(st) ? (st as "active") : "active";
  return json({ estimates: await listEstimates({ q: u.searchParams.get("q") ?? "", status }) });
});

const Body = z.object({
  orderId: z.string().uuid().nullable().optional(),
  contactId: z.string().uuid().nullable().optional(),
  /** Description to fill from (typed on the site). */
  text: z.string().trim().max(30000).optional(),
  language: z.enum(ESTIMATE_LANGS).optional(),
});

/** New estimate: the empty sheet, or a draft from a description. Nothing is sent anywhere. */
export const POST = route(async (req: Request) => {
  const s = await estimatesSession(true);
  const b = await parseBody(req, Body);
  await assertEstimateLinks(s, b);
  const { rules, catalog } = await calcContext();
  let doc = newDoc({ language: b.language }, rules);
  let parse: Awaited<ReturnType<typeof parseToDoc>> | null = null;
  if (b.text && b.text.length >= 3) {
    parse = await parseToDoc(b.text, { rules, catalog, actor: userActor(s.userId) });
    doc = parse.doc;
    if (b.language) doc.language = b.language;
  }
  const e = await createEstimate({ doc, source: b.text ? "text" : "manual", sourceText: b.text ?? "", orderId: b.orderId ?? null, contactId: b.contactId ?? null }, { id: s.userId });
  // learning: the parser's first result is the draft the owner's corrections are compared with
  if (parse && b.text) await captureDraft(e.id, { sourceText: b.text, doc: e.doc, lessonIds: parse.lessonIds }).catch((err) => console.error("[estimate-learn] capture", (err as Error).message));
  return json({ estimate: estimateFor(s, e), parse: parse && { mode: parse.mode, reasonText: parse.reasonText, positions: parse.positions } }, 201);
});
