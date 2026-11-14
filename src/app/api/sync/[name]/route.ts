import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { enqueue, Q } from "@/lib/queue";

const MAP: Record<string, (typeof Q)[keyof typeof Q]> = {
  insights: Q.syncInsights, ads: Q.syncAds, bookings: Q.syncBookings, report: Q.weeklyReport, token: Q.refreshToken,
};

export const POST = route(async (_req: Request, { params }: { params: Promise<{ name: string }> }) => {
  await requireSession("owner");
  const { name } = await params;
  const q = MAP[name];
  if (!q) throw new HttpError(404, "Неизвестная синхронизация");
  await enqueue(q, {});
  return json({ ok: true, queued: q });
});
