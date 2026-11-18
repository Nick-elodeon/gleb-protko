import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { userActor } from "@/lib/mutate";
import { HttpError } from "@/lib/auth";
import { googleConnectionOverview, disconnectGoogle } from "@/lib/integrations/google/accounts";
import { checkGoogleCredential, connectGoogleAds } from "@/lib/integrations/google/connect";
import { asHttp, ownerSession, ownerStepUp } from "../meta-ads/_lib";

const Body = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("connect"), secretText: z.string().min(20).max(20_000), loginCustomerId: z.string().max(20).optional(), customerIds: z.array(z.string().max(20)).max(20).optional(),
    tier: z.enum(["explorer", "basic"]).default("explorer"), developerToken: z.string().max(100).optional(), consentInProduction: z.boolean().optional(), stepUpCode: z.string().max(20).optional(),
  }),
  z.object({ action: z.literal("check") }),
  z.object({ action: z.literal("disconnect"), stepUpCode: z.string().max(20).optional() }),
]);

/** GET: state, cabinets, operations of the day «N / 2 880». Never the key: the hint «…a3f9» only. */
export const GET = route(async () => { await ownerSession(); return json(await googleConnectionOverview()); });

/**
 * POST connect: the owner pastes the JSON key of the service account HERE (step-up first). Checked against Google, saved only through
 * `integrations/credentials`, never returned. Our own Cloud project and (optionally) our own developer token: no shared relay.
 */
export const POST = route(async (req: Request) => {
  const b = await parseBody(req, Body);
  try {
    if (b.action === "connect") {
      const s = await ownerStepUp(b.stepUpCode);
      const r = await connectGoogleAds({ secretText: b.secretText, loginCustomerId: b.loginCustomerId || null, customerIds: b.customerIds, tier: b.tier, developerToken: b.developerToken || null, consentInProduction: b.consentInProduction, actor: userActor(s.userId) });
      return json({ ok: true, credential: r.credential, accessLevel: r.accessLevel, accounts: r.accounts, warnings: r.warnings }, 201);
    }
    if (b.action === "disconnect") { const s = await ownerStepUp(b.stepUpCode); return json({ ok: true, revoked: await disconnectGoogle(userActor(s.userId)) }); }
    await ownerSession();
    const o = await googleConnectionOverview();
    if (!o.credential) throw new HttpError(404, "Google Ads не подключён.");
    return json({ ok: true, ...(await checkGoogleCredential(o.credential.id)) });
  } catch (e) { return asHttp(e); }
});
