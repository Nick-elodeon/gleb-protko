import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { materialInfo } from "@/lib/pool/material-info";

/** The preview of a material (owner 15.12): its size, length, date and the speech already recognised. Read-only; see material-info.ts. */
export const GET = route(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const s = await requireSession("viewer");
  const { id } = await ctx.params;
  const info = await materialInfo(s, id);
  return info ? json({ info }) : json({ error: "Файл не найден" }, 404);
});
