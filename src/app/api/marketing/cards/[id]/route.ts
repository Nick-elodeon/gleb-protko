import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { dismissCard, snoozeCard } from "@/lib/marketing/cards/store";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("snooze"), days: z.number().int().min(1).max(30).optional() }),
  z.object({ action: z.literal("dismiss"), reason: z.string().max(300), suppress: z.boolean().optional() }),
  // M3-3: «Подготовить решение» (the value from BeforeAfter is checked again on the server)
  z.object({ action: z.literal("prepare"), budgetDailyCents: z.number().int().min(1).max(100_000_000).optional(), untilHours: z.number().int().min(1).max(720).nullable().optional() }),
]);

/** M1-5: a decision on a card: «Отложить» (3 days by default) or «Закрыть» with a reason (optionally «не показывать такое»). Rights are checked inside. */
export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const s = await requireSession("viewer");
  const { id } = await params;
  const b = Body.parse(await req.json());
  if (b.action === "prepare") {
    const { prepareFromCard } = await import("@/lib/ads/actions/cards");
    const p = await prepareFromCard(s, id, { budgetDailyCents: b.budgetDailyCents, untilHours: b.untilHours ?? null });
    return json({ ok: true, approvalId: p.approvalId, preview: p.preview });
  }
  if (b.action === "snooze") await snoozeCard(s, id, b.days);
  else await dismissCard(s, id, { reason: b.reason, suppress: b.suppress });
  return json({ ok: true });
});
