import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getScope } from "@/lib/scope";
import { isUuid } from "@/lib/http";
import { PageHeader } from "@/components/ui";
import { NewInteraction } from "@/components/inbox/new-interaction";

export const dynamic = "force-dynamic";

export default async function NewInteractionPage({ searchParams }: { searchParams: Promise<{ contact?: string; channel?: string; dir?: string }> }) {
  const sp = await searchParams;
  const scope = await getScope();
  const [c] = isUuid(sp.contact) ? await db().select().from(schema.contacts).where(eq(schema.contacts.id, sp.contact)) : [];
  return (
    <div className="page-form">
      <PageHeader title="Записать звонок или сообщение" back={{ href: "/inbox", label: "Инбокс" }}
        sub="Клиент написал в мессенджер или позвонил? Занесите это здесь: диалог появится в инбоксе, а при необходимости сразу появится задача." />
      <NewInteraction defaultBiz={scope === "all" ? null : scope} channel={sp.channel} dir={sp.dir === "out" || sp.dir === "note" ? sp.dir : "in"}
        contact={c ? { id: c.id, name: c.name, phone: c.phone, email: c.email, igUsername: c.igUsername, businesses: c.businesses } : null} />
    </div>
  );
}
