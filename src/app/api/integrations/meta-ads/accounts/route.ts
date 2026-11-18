import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { userActor } from "@/lib/mutate";
import { bindAccount, listAccounts, previewAccountBinding, setPayerEntity } from "@/lib/integrations/meta/accounts";
import { queueInitialSync } from "@/lib/ads/sync";
import { asHttp, ownerSession, ownerStepUp } from "../_lib";

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Body = z.discriminatedUnion("action", [
  /** Look only: what would move when the business of the cabinet changes. */
  z.object({ action: z.literal("preview"), accountId: z.string().min(3).max(60), choice: z.enum(["polar", "homestory", "prefix", "off"]), from: Day.optional() }),
  z.object({ action: z.literal("bind"), accountId: z.string().min(3).max(60), choice: z.enum(["polar", "homestory", "prefix", "off"]), from: Day.optional(), expectSpendCents: z.number().int().min(0).optional(), stepUpCode: z.string().max(20).optional() }),
  z.object({ action: z.literal("payer"), accountId: z.string().min(3).max(60), payerEntity: z.string().max(120).nullable() }),
]);

export const GET = route(async () => { await ownerSession(); return json({ accounts: await listAccounts() }); });

export const POST = route(async (req: Request) => {
  const b = await parseBody(req, Body);
  try {
    if (b.action === "preview") { await ownerSession(); return json({ preview: await previewAccountBinding(b.accountId, b.choice, { from: b.from }) }); }
    if (b.action === "payer") { const s = await ownerSession(); await setPayerEntity(b.accountId, b.payerEntity, userActor(s.userId)); return json({ ok: true }); }
    const s = await ownerStepUp(b.stepUpCode);
    const r = await bindAccount(b.accountId, b.choice, { actor: userActor(s.userId), from: b.from, expectSpendCents: b.expectSpendCents });
    if (r.firstEnable) await queueInitialSync(b.accountId).catch(() => undefined);
    return json({ ok: true, account: r.account, rebind: r.rebind });
  } catch (e) { return asHttp(e); }
});
