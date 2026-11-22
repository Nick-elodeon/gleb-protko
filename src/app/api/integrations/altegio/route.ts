import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { userActor } from "@/lib/mutate";
import { enqueue, Q } from "@/lib/queue";
import { altegioConnectionView, checkAltegio, connectAltegio, disconnectAltegio } from "@/lib/altegio/creds";
import { importOverview, resumeOrCreateFull } from "@/lib/altegio/import";
import { clientMessagesBy, setClientMessagesBy } from "@/lib/altegio/messages";
import { asHttp, ownerSession, ownerStepUp } from "../meta-ads/_lib";

const Body = z.discriminatedUnion("action", [
  // the password is read for one call to Altegio (`POST /auth`) and is never stored or logged
  z.object({ action: z.literal("connect"), partnerToken: z.string().min(8).max(400), companyId: z.string().regex(/^\d{1,12}$/).optional(), login: z.string().min(3).max(200), password: z.string().min(1).max(300), stepUpCode: z.string().max(20).optional() }),
  z.object({ action: z.literal("check") }),
  z.object({ action: z.literal("import") }),
  z.object({ action: z.literal("messages"), by: z.enum(["altegio", "panel"]) }),
  z.object({ action: z.literal("disconnect"), stepUpCode: z.string().max(20).optional() }),
]);

/** GET: the connection (hint «…a1b2» only, never a key) and what is already moved from Altegio. Owner only. */
export const GET = route(async () => {
  await ownerSession();
  return json({ ...(await altegioConnectionView()), overview: await importOverview(), messagesBy: await clientMessagesBy() });
});

/** POST: connect (login + password → the user key of Altegio), check, start the import, disconnect. Owner only. */
export const POST = route(async (req: Request) => {
  const b = await parseBody(req, Body);
  try {
    if (b.action === "connect") {
      const s = await ownerStepUp(b.stepUpCode);
      const r = await connectAltegio({ partnerToken: b.partnerToken, companyId: b.companyId, login: b.login, password: b.password, actor: userActor(s.userId) });
      return json({ ok: true, credential: r.credential, locationTitle: r.locationTitle }, 201);
    }
    if (b.action === "disconnect") { const s = await ownerStepUp(b.stepUpCode); return json({ ok: true, revoked: await disconnectAltegio(userActor(s.userId)) }); }
    const s = await ownerSession();
    if (b.action === "check") return json(await checkAltegio());
    if (b.action === "messages") { await setClientMessagesBy(b.by); return json({ ok: true, by: b.by }); }
    const run = await resumeOrCreateFull(s.userId);
    await enqueue(Q.altegioImport, { runId: run.id }, { singletonKey: `altegio-import:${run.id}` });
    return json({ ok: true, runId: run.id, status: run.status }, 202);
  } catch (e) { return asHttp(e); }
});
