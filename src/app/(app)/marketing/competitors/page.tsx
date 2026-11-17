import { MarketingStub } from "@/components/marketing/stub-page";

export const dynamic = "force-dynamic";

export default function Page({ searchParams }: { searchParams: Promise<{ biz?: string }> }) {
  return <MarketingStub searchParams={searchParams} flag="ads.competitors" perm="competitors.run" title="Конкуренты"
    sub="Кто рекламируется по вашим ключевым словам и что они показывают."
    empty={{ title: "Конкурентов пока нет", text: "Добавьте сайты конкурентов и ключевые слова: здесь появится лента находок. Проверка выдачи тратит деньги на поставщика данных, поэтому запускается только вручную." }} />;
}
