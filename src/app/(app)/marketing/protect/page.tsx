import { MarketingStub } from "@/components/marketing/stub-page";

export const dynamic = "force-dynamic";

export default function Page({ searchParams }: { searchParams: Promise<{ biz?: string }> }) {
  return <MarketingStub searchParams={searchParams} flag="ads.protection" perm="ads.killswitch.set" title="Защита бюджета"
    sub="Тревоги по аномальному расходу и аварийный стоп."
    empty={{ title: "Защита пока не настроена", text: "Когда подключится рекламный кабинет, здесь будут тревоги по расходу без заявок и кнопка аварийной остановки. Пока ничего не отслеживается." }} />;
}
