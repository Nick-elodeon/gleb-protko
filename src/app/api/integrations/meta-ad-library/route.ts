import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { userActor } from "@/lib/mutate";
import { connectAdLibrary, currentAdLibrary, disconnectAdLibrary } from "@/lib/competitors/adlibrary/api";
import { asHttp, ownerSession, ownerStepUp } from "../meta-ads/_lib";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("connect"), token: z.string().min(20).max(500), stepUpCode: z.string().max(20).optional() }),
  z.object({ action: z.literal("disconnect"), stepUpCode: z.string().max(20).optional() }),
]);

export const GET = route(async () => { await ownerSession(); return json({ credential: await currentAdLibrary() }); });

/** The token of a verified Ad Library user (identity check at facebook.com/ID): the owner enters it HERE with step-up; without it the screen works in manual mode. */
export const POST = route(async (req: Request) => {
  const b = await parseBody(req, Body);
  try {
    const s = await ownerStepUp(b.stepUpCode);
    if (b.action === "connect") return json({ ok: true, ...(await connectAdLibrary({ token: b.token, actor: userActor(s.userId) })) }, 201);
    return json({ ok: true, revoked: await disconnectAdLibrary(userActor(s.userId)) });
  } catch (e) { return asHttp(e); }
});
