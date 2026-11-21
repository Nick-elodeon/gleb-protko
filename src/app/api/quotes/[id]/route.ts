import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { gateQuoteSend } from "@/lib/approvals";
import { acceptQuote, appUrlIsLocal, computeTotals, declineQuote, getQuote, newVersion, sendQuote, updateDraft } from "@/lib/quote";
import { issueQuoteLink, revokeQuoteLinks } from "@/lib/quote-public";
import { userActor } from "@/lib/mutate";
import { assertQuoteId } from "@/lib/auth/biz-guard";

const UUID = z.string().uuid();
const Line = z.object({ title: z.string().max(200), qty: z.number().min(0).max(100000), unit: z.string().max(20), price: z.number().min(0).max(10_000_000) });
const Draft = z.object({
  lines: z.array(Line).max(80), discountPercent: z.number().min(0).max(100), discountLabel: z.string().max(80).default(""),
  prepayPercent: z.number().min(0).max(100), terms: z.string().max(4000).default(""), language: z.enum(["ru", "lv", "en"]),
  validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Срок действия: дата ДД.ММ.ГГГГ").nullable(),
});
type Ctx = { params: Promise<{ id: string }> };
const idOf = async (c: Ctx) => {
  const id = UUID.safeParse((await c.params).id);
  if (!id.success) throw new HttpError(404, "КП не найдено");
  return id.data;
};
// The client link is shown once, when it is issued (send / reissue): `url` is null otherwise (4A, client_links keeps only the hash).
const view = async (q: Awaited<ReturnType<typeof getQuote>>, url: string | null = null) => ({
  quote: q, totals: await computeTotals(q), url, urlIsLocal: appUrlIsLocal(),
});

/** Автосохранение черновика. Отправленное КП заморожено (409). */
export const PATCH = route(async (req: Request, ctx: Ctx) => {
  const s = await requireSession("editor");
  const id = await idOf(ctx);
  await assertQuoteId(s, id);
  const b = Draft.parse(await req.json().catch(() => { throw new HttpError(400, "Пустой или повреждённый запрос"); }));
  return json(await view(await updateDraft(id, b)));
});

export const GET = route(async (_req: Request, ctx: Ctx) => {
  const s = await requireSession("viewer");
  // A quote is prices: not for staff (D-42).
  if (s.role === "staff") throw new HttpError(403, "КП вам недоступно.");
  const id = await idOf(ctx);
  await assertQuoteId(s, id);
  return json(await view(await getQuote(id)));
});

const Action = z.object({ action: z.enum(["send", "accept", "decline", "new_version", "revoke", "reissue"]) });

export const POST = route(async (req: Request, ctx: Ctx) => {
  const s = await requireSession("editor");
  const { action } = Action.parse(await req.json().catch(() => { throw new HttpError(400, "Пустой или повреждённый запрос"); }));
  const id = await idOf(ctx);
  await assertQuoteId(s, id);
  const actor = { id: s.userId, name: s.name };
  switch (action) {
    case "send": {
      // 2B: above the threshold (amount or discount) and the sender cannot approve → «Отправить на утверждение».
      const gate = await gateQuoteSend(s, id);
      if (gate) return json({ ...(await view(await getQuote(id))), already: false, pendingApproval: { id: gate.id, kind: gate.kind, message: "КП отправлено на утверждение: после решения оно уйдёт клиенту." } });
      const r = await sendQuote(id, actor);
      const link = r.already ? null : await issueQuoteLink(id, userActor(s.userId));
      return json({ ...(await view(r.quote, link?.url ?? null)), already: r.already });
    }
    case "accept": { const r = await acceptQuote(id, actor); return json({ ...(await view(r.quote)), orderTotalCents: r.totals.total, prepayCents: r.totals.prepay }); }
    case "decline": return json(await view(await declineQuote(id, actor)));
    case "new_version": return json(await view(await newVersion(id, actor)), 201);
    case "revoke": await revokeQuoteLinks(id, userActor(s.userId)); return json(await view(await getQuote(id)));
    case "reissue": { const link = await issueQuoteLink(id, userActor(s.userId)); return json(await view(await getQuote(id), link.url)); }
  }
});
