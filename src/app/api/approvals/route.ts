import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { approvalViews, pendingApprovalsFor, decidedApprovals, expiredApprovals, sortApprovals, sweepApprovals } from "@/lib/approvals";

/** GET /api/approvals?status=pending|decided|expired&kind=&business= — approvals visible to me as ApprovalView[]. */
export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const q = new URL(req.url).searchParams;
  const status = q.get("status") ?? "pending";
  const opts = { kind: q.get("kind") ?? undefined, business: q.get("business") ?? undefined };
  await sweepApprovals().catch(() => undefined);
  const rows = status === "decided" ? await decidedApprovals(s, new Date(), opts) : status === "expired" ? await expiredApprovals(s, new Date(), opts) : sortApprovals(await pendingApprovalsFor(s, opts));
  return json({ status, items: await approvalViews(s, rows) });
});
