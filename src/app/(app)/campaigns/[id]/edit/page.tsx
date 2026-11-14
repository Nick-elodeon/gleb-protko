import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getScope } from "@/lib/scope";
import { getSession } from "@/lib/auth";
import { isUuid } from "@/lib/http";
import { PageHeader } from "@/components/ui";
import { CampaignWizard, type EditCampaign } from "@/components/campaigns/forms";

export const dynamic = "force-dynamic";
export default async function EditCampaign({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const [c] = await db().select().from(schema.campaigns).where(eq(schema.campaigns.id, id));
  if (!c || c.status === "sent" || c.status === "sending") notFound();
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader back={{ href: `/campaigns/${id}`, label: c.name }} title="Изменить рассылку" sub="Отправленную рассылку изменить нельзя." />
      <CampaignWizard scope={await getScope()} isOwner={(await getSession())?.role === "owner"}
        editing={{ id: c.id, business: c.business, name: c.name, channel: c.channel as EditCampaign["channel"], segment: c.segment, text: c.text, scheduledAt: c.scheduledAt ? c.scheduledAt.toISOString() : null }} />
    </div>
  );
}
