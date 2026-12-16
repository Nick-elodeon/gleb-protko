import { eq } from "drizzle-orm";
import { route, json, uuidParam } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { syncTemplates } from "@/lib/channels/outbound";
import { channelsOwner } from "../../_owner";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

/** Templates of a WhatsApp number (all statuses) for «Каналы». */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  await channelsOwner();
  const id = uuidParam((await params).id, "Канал");
  const rows = await db().select().from(schema.waTemplates).where(eq(schema.waTemplates.accountId, id));
  return json({ templates: rows.map((r) => ({ id: r.id, name: r.name, language: r.language, status: r.status, category: r.category, syncedAt: r.syncedAt })) });
});

/** «Обновить шаблоны»: read the list from the provider (Meta / 360dialog). Creating templates stays in Meta. */
export const POST = route(async (_req: Request, { params }: Ctx) => {
  await channelsOwner();
  const id = uuidParam((await params).id, "Канал");
  const n = await syncTemplates(id);
  return json({ synced: n });
});
