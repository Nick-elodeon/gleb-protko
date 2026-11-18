import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { userActor } from "@/lib/mutate";
import { connectionOverview, disconnectMeta } from "@/lib/integrations/meta/accounts";
import { checkMetaCredential, connectMetaAds } from "@/lib/integrations/meta/connect";
import { asHttp, ownerSession, ownerStepUp } from "./_lib";
import { HttpError } from "@/lib/auth";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("connect"), token: z.string().min(1).max(1000), stepUpCode: z.string().max(20).optional() }),
  z.object({ action: z.literal("check") }),
  z.object({ action: z.literal("disconnect"), stepUpCode: z.string().max(20).optional() }),
]);

/** GET: connection state and cabinets (never the token: the hint «…a3f9» only). */
export const GET = route(async () => {
  await ownerSession();
  return json(await connectionOverview());
});

/**
 * POST connect `{token}`: the owner types the system user token HERE (step-up first). It is checked with `debug_token`, saved only
 * through `integrations/credentials` and never returned. POST check: re-check scopes / expiry. POST disconnect: ciphertext deleted.
 */
export const POST = route(async (req: Request) => {
  const b = await parseBody(req, Body);
  try {
    if (b.action === "connect") {
      const s = await ownerStepUp(b.stepUpCode);
      const r = await connectMetaAds({ token: b.token, actor: userActor(s.userId) });
      return json({ ok: true, credential: r.credential, token: { scopes: r.token.scopes, expiresAt: r.token.expiresAt, type: r.token.type }, accounts: r.accounts, warnings: r.warnings }, 201);
    }
    if (b.action === "disconnect") {
      const s = await ownerStepUp(b.stepUpCode);
      return json({ ok: true, revoked: await disconnectMeta(userActor(s.userId)) });
    }
    await ownerSession();
    const o = await connectionOverview();
    if (!o.credential) throw new HttpError(404, "Meta не подключена.");
    return json({ ok: true, ...(await checkMetaCredential(o.credential.id)) });
  } catch (e) { return asHttp(e); }
});
