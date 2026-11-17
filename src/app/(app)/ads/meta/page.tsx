import Link from "next/link";
import { MarketingStub } from "@/components/marketing/stub-page";
import { NotConnected } from "@/components/ui/not-connected";

export const dynamic = "force-dynamic";

export default function Page({ searchParams }: { searchParams: Promise<{ biz?: string }> }) {
  return <MarketingStub searchParams={searchParams} flag="ads.meta" perm="ads.read" title="Meta"
    sub="Кампании, группы и объявления из рекламного кабинета."
    extra={<div className="mb-4"><NotConnected what="Рекламный кабинет Meta" manualAction="загрузите отчёт из Ads Manager на вкладке «Обзор», цифры появятся в сводке." href="/ads" hrefLabel="Открыть «Реклама»" /></div>}
    empty={{ title: "Кампаний пока нет", text: <>После подключения кабинета здесь будет дерево кампаний со светофором. Данные из файла видны во вкладке <Link className="font-semibold text-primary" href="/ads">«Обзор»</Link>.</> }} />;
}
