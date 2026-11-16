import { z } from "zod";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { NotFound } from "@/lib/crm/errors";
import { cancelSeoAudit, createSeoTasks, seoCsv, seoSummary, seoView } from "@/lib/seo/runs";
import { seoSession } from "../_lib";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/seo/:id[?format=csv|summary] — запуск, отчёт и сравнение с прошлым. */
export const GET = route(async (req: Request, ctx: Ctx) => {
  const s = await seoSession();
  const id = uuidParam((await ctx.params).id);
  const format = new URL(req.url).searchParams.get("format");
  if (format === "csv") return new Response(`﻿${await seoCsv(s, id)}`, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="seo-audit-${id.slice(0, 8)}.csv"` } });
  if (format === "summary") return json({ text: await seoSummary(s, id) });
  const v = await seoView(s, id);
  if (!v) throw new NotFound("Проверка не найдена.");
  return json(v);
});

/** POST /api/seo/:id `{action: "cancel" | "tasks", codes?}` */
export const POST = route(async (req: Request, ctx: Ctx) => {
  const s = await seoSession();
  const id = uuidParam((await ctx.params).id);
  const b = await parseBody(req, z.object({ action: z.enum(["cancel", "tasks"]), codes: z.array(z.string().max(80)).max(50).optional() }));
  if (b.action === "cancel") return json({ run: await cancelSeoAudit(s, id) });
  return json(await createSeoTasks(s, id, { codes: b.codes }));
});
