import { requireSession } from "@/lib/auth";
import { route, uuidParam } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { NotFound } from "@/lib/crm/errors";
import { segmentContacts } from "@/lib/crm/service";
import { fillTemplate, CHANNEL_LABEL } from "@/lib/crm/constants";
import { toCsv } from "@/lib/csv";
import { waHref } from "@/components/ui/contact-link";

type Ctx = { params: Promise<{ id: string }> };

/** CSV of the recipients of a mailing prepared for manual sending (opens in Excel with correct Cyrillic and Latvian letters). */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  await requireSession("editor");
  const id = uuidParam((await params).id, "Рассылка");
  const [c] = await db().select().from(schema.campaigns).where(eq(schema.campaigns.id, id));
  if (!c) throw new NotFound("Рассылка не найдена.");
  const people = await segmentContacts(c.business, c.segment, c.channel);
  const csv = toCsv(people.map((p) => {
    const text = fillTemplate(c.text, { имя: p.name.split(" ")[0] });
    return [p.name, p.phone, p.email, CHANNEL_LABEL[c.channel], text, c.channel === "whatsapp" ? waHref(p.phone, text) : ""];
  }), { headers: ["Имя", "Телефон", "Почта", "Канал", "Текст", "Ссылка WhatsApp"] });
  const file = c.name.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 40) || "рассылка";
  return new Response(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file)}.csv`, "Cache-Control": "no-store" } });
});
