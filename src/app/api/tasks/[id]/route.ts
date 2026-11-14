import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { setTaskDone } from "@/lib/crm/service";

type Ctx = { params: Promise<{ id: string }> };
export const PATCH = route(async (req: Request, { params }: Ctx) => {
  await requireSession("editor");
  const { id } = await params;
  const { done } = z.object({ done: z.boolean() }).parse(await req.json());
  return json({ task: await setTaskDone(id, done) });
});
