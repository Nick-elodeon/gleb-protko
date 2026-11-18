import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { setLanguageMode } from "@/lib/marketing/language";

const Body = z.object({ business: z.enum(["polar", "homestory"]), mode: z.enum(["conservative", "standard"]), reason: z.string().max(300).default("") });

/** M3-14: «Режим языка» (owner only, with a reason in the journal). */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const b = Body.parse(await req.json());
  await setLanguageMode(s, b.business, b.mode, b.reason);
  return json({ ok: true });
});
