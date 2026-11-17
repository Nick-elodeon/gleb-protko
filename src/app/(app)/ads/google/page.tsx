import Link from "next/link";
import { MarketingStub } from "@/components/marketing/stub-page";
import { NotConnected } from "@/components/ui/not-connected";

export const dynamic = "force-dynamic";

export default function Page({ searchParams }: { searchParams: Promise<{ biz?: string }> }) {
  return <MarketingStub searchParams={searchParams} flag="ads.google" perm="ads.read" title="Google"
    sub="Кампании, ключевые слова и поисковые запросы Google Ads."
    extra={<div className="mb-4"><NotConnected what="Google Ads" manualAction="расходы Google можно загрузить файлом на вкладке «Обзор»." href="/ads" hrefLabel="Открыть «Реклама»" /></div>}
    empty={{ title: "Кампаний пока нет", text: <>После подключения кабинета здесь появятся кампании, ключи и запросы. Пока смотрите вкладку <Link className="font-semibold text-primary" href="/ads">«Обзор»</Link>.</> }} />;
}
