import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { sendMessage } from "@/lib/crm/service";

const Body = z.object({ text: z.string().min(1).max(4000), note: z.boolean().default(false) });
type Ctx = { params: Promise<{ id: string }> };

export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const { id } = await params;
  const b = Body.parse(await req.json());
  const r = await sendMessage(id, b.text, { authorId: s.userId, note: b.note, actor: s.name });
  return json({ message: r.message });
});
