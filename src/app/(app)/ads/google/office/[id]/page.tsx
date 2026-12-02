import Link from "next/link";
import { notFound } from "next/navigation";
import { HttpError } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { marketingScope } from "@/lib/marketing/scope";
import { MarketingHeader } from "@/components/marketing/header";
import { getOffice } from "@/lib/ads/office/run";
import { GoogleSubNav } from "@/components/ads/google/parts";
import { OfficeReportView } from "@/components/ads/google/office";
import { googleGuard } from "../../_guard";

export const dynamic = "force-dynamic";

/** One report of «Офис маркетологов» (progress while it works). Another business's report is «not found». */
export default async function GoogleOfficeReportPage({ params }: { params: Promise<{ id: string }> }) {
  const { s, specialist } = await googleGuard();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/iu.test(id)) notFound();
  const r = await getOffice(s, id).catch((e) => { if (e instanceof HttpError) return null; throw e; });
  if (!r) notFound();
  const ms = await marketingScope(s, r.business);
  return (
    <div className="page-wide" data-biz={r.business}>
      <MarketingHeader title="Отчёт офиса маркетологов" sub={<Link href={`/ads/google/office?biz=${r.business}`} className="text-primary hover:underline">← Все отчёты</Link>} ms={ms} />
      <GoogleSubNav q={{ biz: r.business }} on="office" specialist={specialist} />
      <OfficeReportView r={r} canRun={can(s, "ads.analyze", { business: r.business })} />
    </div>
  );
}
