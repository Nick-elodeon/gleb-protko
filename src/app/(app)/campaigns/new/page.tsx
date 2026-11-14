import { getScope } from "@/lib/scope";
import { getSession } from "@/lib/auth";
import { PageHeader } from "@/components/ui";
import { CampaignWizard } from "@/components/campaigns/forms";

export const dynamic = "force-dynamic";
export default async function NewCampaign({ searchParams }: { searchParams: Promise<{ preset?: string }> }) {
  const sp = await searchParams;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader back={{ href: "/campaigns", label: "Рассылки" }} title="Новая рассылка" sub="Получат только клиенты, давшие согласие на выбранный канал." />
      <CampaignWizard scope={await getScope()} preset={sp.preset} isOwner={(await getSession())?.role === "owner"} />
    </div>
  );
}
