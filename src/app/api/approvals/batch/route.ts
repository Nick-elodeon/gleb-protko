import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { userActor, withTx } from "@/lib/mutate";
import { cancelBatch, decideBatch, pendingApprovalsFor, approvalViews } from "@/lib/approvals";

const Body = z.union([
  z.object({ ids: z.array(z.string().uuid()).min(1).max(200) }),
  z.object({ cancel: z.string().uuid() }),
]);

/** GET — the green list of this person (for the «Утвердить зелёные» sheet). */
export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const q = new URL(req.url).searchParams;
  const rows = await pendingApprovalsFor(s, { kind: q.get("kind") ?? undefined, business: q.get("business") ?? undefined });
  const views = (await approvalViews(s, rows)).filter((v) => v.green);
  return json({ items: views });
});

/** POST {ids} → approve the green ones (the server re-checks each; skipped come back with reasons); POST {cancel: batchKey} → «Отменить пакет». */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const b = await parseBody(req, Body);
  if ("cancel" in b) {
    const r = await withTx((tx) => cancelBatch(tx, b.cancel, userActor(s.userId)));
    return json({ ...r, message: r.restored ? `Пакет отменён: ${r.restored} вернулись в очередь` : "Пакет уже выполнен, отменить нельзя" });
  }
  const r = await decideBatch(s, b.ids);
  return json({ batchKey: r.batchKey, undoUntil: r.undoUntil, approved: r.approved.map((a) => a.id), skipped: r.skipped, message: r.approved.length ? `${r.approved.length} утверждено` : "Ничего не утверждено" });
});
