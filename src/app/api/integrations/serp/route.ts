import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { userActor } from "@/lib/mutate";
import { HttpError } from "@/lib/auth";
import { connectSerp, disconnectSerp, registerTos, serpOverview, setMonthlyLimit } from "@/lib/competitors/serp/connect";
import { probeSerp } from "@/lib/competitors/serp/run";
import { SERP_PROVIDERS } from "@/lib/competitors/serp";
import { asHttp, ownerSession, ownerStepUp } from "../meta-ads/_lib";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("connect"), provider: z.string().max(30), login: z.string().min(3).max(200), password: z.string().min(6).max(300), monthlyLimitUsd: z.number().min(1).max(1000).optional(), tosCheckedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), tosNote: z.string().max(1000).optional(), stepUpCode: z.string().max(20).optional() }),
  z.object({ action: z.literal("limit"), monthlyLimitUsd: z.number().min(1).max(1000) }),
  z.object({ action: z.literal("tos"), provider: z.string().max(30), checkedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), note: z.string().max(1000).optional() }),
  z.object({ action: z.literal("probe") }),
  z.object({ action: z.literal("disconnect"), stepUpCode: z.string().max(20).optional() }),
]);

/** GET: state, limit and this month's spend. Never the password: the hint «…a3f9» only. */
export const GET = route(async () => { await ownerSession(); return json({ ...(await serpOverview()), providers: Object.values(SERP_PROVIDERS).map((p) => ({ key: p.key, label: p.label, tosUrl: p.tosUrl })) }); });

/** POST: the owner enters the API login and password of the SERP provider HERE (step-up first). The provider is chosen by the owner; the panel talks to a fixed adapter. */
export const POST = route(async (req: Request) => {
  const b = await parseBody(req, Body);
  try {
    if (b.action === "connect") {
      const s = await ownerStepUp(b.stepUpCode);
      const r = await connectSerp({ provider: b.provider, login: b.login, password: b.password, monthlyLimitUsd: b.monthlyLimitUsd, tosCheckedAt: b.tosCheckedAt, tosNote: b.tosNote, actor: userActor(s.userId) });
      return json({ ok: true, credential: r.credential, balanceUsd: r.balanceUsd ?? null }, 201);
    }
    if (b.action === "disconnect") { const s = await ownerStepUp(b.stepUpCode); return json({ ok: true, revoked: await disconnectSerp(userActor(s.userId)) }); }
    const s = await ownerSession();
    if (b.action === "limit") return json({ ok: true, monthlyLimitUsd: await setMonthlyLimit(b.monthlyLimitUsd, userActor(s.userId)) });
    if (b.action === "tos") { const p = SERP_PROVIDERS[b.provider]; if (!p) throw new HttpError(404, "Поставщик не найден."); await registerTos({ provider: p.key, tosUrl: p.tosUrl, checkedAt: b.checkedAt, note: b.note, actor: userActor(s.userId) }); return json({ ok: true }); }
    return json({ ok: true, probe: await probeSerp() });
  } catch (e) { return asHttp(e); }
});
