import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { userActor } from "@/lib/mutate";
import { enqueue, Q } from "@/lib/queue";
import { checkMailbox, connectMailbox, disconnectMailbox, listMailboxes } from "@/lib/mail/creds";
import { asHttp, ownerSession, ownerStepUp } from "../meta-ads/_lib";

const Body = z.discriminatedUnion("action", [
  // the app password is checked against Gmail and stored only encrypted; it is never returned or logged
  z.object({ action: z.literal("connect"), address: z.string().min(3).max(200), password: z.string().min(1).max(100), business: z.enum(["homestory", "polar"]), stepUpCode: z.string().max(20).optional() }),
  z.object({ action: z.literal("check"), id: z.string().uuid() }),
  z.object({ action: z.literal("disconnect"), id: z.string().uuid(), stepUpCode: z.string().max(20).optional() }),
]);

/** GET: the connected boxes (address, business, state; never a password). Owner only. */
export const GET = route(async () => {
  await ownerSession();
  return json({ mailboxes: await listMailboxes() });
});

/** POST: connect (a real login to IMAP + SMTP of Gmail), check, disconnect. Owner only; connect and disconnect after the step-up. */
export const POST = route(async (req: Request) => {
  const b = await parseBody(req, Body);
  try {
    if (b.action === "connect") {
      const s = await ownerStepUp(b.stepUpCode);
      const mailbox = await connectMailbox({ address: b.address, password: b.password, business: b.business, actor: userActor(s.userId) });
      // the first letters arrive within minutes, not at the next 2-minute tick only
      await enqueue(Q.mailPoll, {}, { singletonKey: "mail-poll-now" }).catch(() => undefined);
      return json({ ok: true, mailbox }, 201);
    }
    if (b.action === "disconnect") { const s = await ownerStepUp(b.stepUpCode); return json({ ok: await disconnectMailbox(b.id, userActor(s.userId)) }); }
    await ownerSession();
    return json(await checkMailbox(b.id));
  } catch (e) { return asHttp(e); }
});
