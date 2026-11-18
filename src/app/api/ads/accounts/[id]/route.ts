import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { requireStepUp } from "@/lib/auth/totp";
import { route, json, uuidParam } from "@/lib/http";
import { setMutationsMode, setTestMark } from "@/lib/ads/actions/arming";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("mode"), mode: z.enum(["off", "test", "live"]), code: z.string().max(32).optional() }),
  z.object({ action: z.literal("test_account"), isTest: z.boolean(), code: z.string().max(32).optional() }),
  z.object({ action: z.literal("test_campaign"), campaignObjectId: z.string().uuid(), test: z.boolean(), code: z.string().max(32).optional() }),
]);

/** M3-13: cabinet mutation mode (off / test / live) and «тест» marks. Owner only, step-up with 2FA on (the first live change too). */
export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const s = await requireSession("viewer");
  if (s.role !== "owner") throw new HttpError(403, "Только владелец.");
  const id = uuidParam((await params).id, "Кабинет");
  const b = Body.parse(await req.json());
  await requireStepUp(s, { code: b.code, require2fa: true });
  const st = { ...s, stepUpUntil: Date.now() + 60_000 };
  if (b.action === "mode") { const a = await setMutationsMode(st, id, b.mode); return json({ ok: true, mode: a.mutationsMode }); }
  if (b.action === "test_account") { await setTestMark(st, { accountId: id, isTest: b.isTest }); return json({ ok: true }); }
  await setTestMark(st, { campaignObjectId: b.campaignObjectId, test: b.test });
  return json({ ok: true });
});
