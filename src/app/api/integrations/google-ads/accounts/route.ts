import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { userActor } from "@/lib/mutate";
import { bindGoogleAccount, listGoogleAccounts, previewGoogleBinding, queueGoogleInitialSync } from "@/lib/integrations/google/accounts";
import { asHttp, ownerSession, ownerStepUp } from "../../meta-ads/_lib";

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Choice = z.enum(["polar", "homestory", "prefix", "off"]);
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("preview"), accountId: z.string().min(6).max(20), choice: Choice, from: Day.optional() }),
  z.object({ action: z.literal("bind"), accountId: z.string().min(6).max(20), choice: Choice, from: Day.optional(), expectSpendCents: z.number().int().min(0).optional(), stepUpCode: z.string().max(20).optional() }),
]);

export const GET = route(async () => { await ownerSession(); return json({ accounts: await listGoogleAccounts() }); });

export const POST = route(async (req: Request) => {
  const b = await parseBody(req, Body);
  try {
    if (b.action === "preview") { await ownerSession(); return json({ preview: await previewGoogleBinding(b.accountId, b.choice, { from: b.from }) }); }
    const s = await ownerStepUp(b.stepUpCode);
    const r = await bindGoogleAccount(b.accountId, b.choice, { actor: userActor(s.userId), from: b.from, expectSpendCents: b.expectSpendCents });
    if (r.firstEnable) await queueGoogleInitialSync(b.accountId).catch(() => undefined);
    return json({ ok: true, account: r.account, rebind: r.rebind });
  } catch (e) { return asHttp(e); }
});
