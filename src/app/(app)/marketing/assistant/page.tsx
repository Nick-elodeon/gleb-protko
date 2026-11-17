import { MarketingStub } from "@/components/marketing/stub-page";

export const dynamic = "force-dynamic";

export default function Page({ searchParams }: { searchParams: Promise<{ biz?: string }> }) {
  return <MarketingStub searchParams={searchParams} flag="marketing.assistant" perm="marketing.assistant.chat" title="Ассистент"
    sub="Советы по рекламе и контенту: вы решаете, ассистент подсказывает."
    empty={{ title: "Советов пока нет", text: "Здесь появятся карточки: что отключить, что поднять, на что обратить внимание. Они строятся по данным рекламы, поэтому сначала подключите кабинет или загрузите отчёт." }} />;
}
