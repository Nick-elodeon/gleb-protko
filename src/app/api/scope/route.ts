import { cookies } from "next/headers";
import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { SCOPE_COOKIE } from "@/lib/scope";

const Body = z.object({ scope: z.enum(["all", "polar", "homestory"]) });

export const POST = route(async (req: Request) => {
  await requireSession("viewer");
  const { scope } = Body.parse(await req.json());
  (await cookies()).set(SCOPE_COOKIE, scope, { path: "/", sameSite: "lax", httpOnly: true, maxAge: 60 * 60 * 24 * 365 });
  return json({ ok: true, scope });
});
