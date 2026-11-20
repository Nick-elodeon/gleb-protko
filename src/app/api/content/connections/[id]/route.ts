import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { requireStepUp } from "@/lib/auth/totp";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { userActor } from "@/lib/mutate";
import { bindCandidate, checkHealth, getConnection, refreshConnection, revokeConnection, toView } from "@/lib/content/publish/connections";

type Ctx = { params: Promise<{ id: string }> };
const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("bind"), business: z.enum(["polar", "homestory"]), stepUpCode: z.string().max(20).optional() }),
  z.object({ action: z.literal("revoke"), stepUpCode: z.string().max(20).optional() }),
  z.object({ action: z.literal("check") }),
  z.object({ action: z.literal("refresh") }),
]);

/**
 * Owner only (`content.connect`). Bind and revoke touch tokens (C4) → step-up (code of the authenticator when 2FA is on).
 * Answers carry the connection view (status words), never a token.
 */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  const id = uuidParam((await params).id);
  const a = await parseBody(req, Action);
  const row = await getConnection(id);
  if (!row) throw new HttpError(404, "Аккаунт не найден.");
  assertCan(s, "content.connect", { business: row.business }, "Подключения соцсетей меняет владелец.");
  try {
    if (a.action === "bind") { await requireStepUp(s, { code: a.stepUpCode, require2fa: false }); return json({ ok: true, connection: toView(await bindCandidate(id, a.business, userActor(s.userId))) }); }
    if (a.action === "revoke") { await requireStepUp(s, { code: a.stepUpCode, require2fa: false }); return json({ ok: true, connection: toView(await revokeConnection(id, userActor(s.userId))) }); }
    if (a.action === "check") return json({ ok: true, connection: await checkHealth(id, userActor(s.userId)) });
    const ok = await refreshConnection(id, userActor(s.userId));
    return json({ ok, message: ok ? "Токен обновлён" : "Этот токен не обновляется или сеть отказала: при необходимости подключите аккаунт заново.", connection: toView((await getConnection(id))!) });
  } catch (e) {
    if (e instanceof Error && "extra" in e) throw e; // StepUpRequired keeps its 403 {stepUp:true}
    if (e instanceof HttpError) throw e;
    throw new HttpError(409, e instanceof Error ? e.message : "Не получилось.");
  }
});
