import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { findOrCreateContact } from "@/lib/crm/service";

const Body = z.object({
  business: z.enum(["polar", "homestory"]), name: z.string().min(1).max(120), phone: z.string().max(30).optional(),
  email: z.string().email().optional().or(z.literal("")), igUsername: z.string().max(60).optional(), language: z.enum(["lv", "ru", "en"]).default("lv"),
});

export const POST = route(async (req: Request) => {
  await requireSession("editor");
  const b = Body.parse(await req.json());
  const contact = await findOrCreateContact(b.business, "phone", { ...b, email: b.email || undefined, igUsername: b.igUsername?.replace(/^@/, "") });
  return json({ contact });
});
