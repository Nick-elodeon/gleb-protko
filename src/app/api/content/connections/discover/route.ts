import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { requireStepUp } from "@/lib/auth/totp";
import { route, json, parseBody } from "@/lib/http";
import { stageFromAdsToken } from "@/lib/content/publish/oauth";

const Body = z.object({ business: z.enum(["polar", "homestory"]), stepUpCode: z.string().max(20).optional() });

/** Find Pages and Instagram accounts through the saved Meta Ads system user token; they are staged as `pending` (binding is separate). */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const b = await parseBody(req, Body);
  assertCan(s, "content.connect", { business: b.business }, "Подключения соцсетей меняет владелец.");
  await requireStepUp(s, { code: b.stepUpCode, require2fa: false });
  try {
    const r = await stageFromAdsToken(b.business, s.userId);
    const message = r.note ?? (r.staged.length ? `Найдено аккаунтов: ${r.staged.length}. Привяжите их к брендам ниже.` : "Новых аккаунтов нет.");
    return json({ ok: true, staged: r.staged, message });
  } catch (e) {
    if (e instanceof Error && "extra" in e) throw e;
    return json({ error: e instanceof Error ? e.message : "Не получилось" }, 400);
  }
});
