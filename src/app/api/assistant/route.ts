import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { runAssistant } from "@/lib/assistant";

export const maxDuration = 120;

export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  const { text } = z.object({ text: z.string().min(1).max(2000) }).parse(await req.json());
  return json({ answer: await runAssistant(text, { userId: s.userId, session: s }) });
});
