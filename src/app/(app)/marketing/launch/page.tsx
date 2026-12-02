import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { marketingScope } from "@/lib/marketing/scope";
import { MarketingHeader } from "@/components/marketing/header";
import { LaunchForm, LaunchList } from "@/components/marketing/launch-form";
import { listLaunches } from "@/lib/ads/launch/service";
import { loadLaunchSection } from "@/lib/ads/launch/view";
import { ymd } from "@/lib/time";

export const dynamic = "force-dynamic";


/** «Запуск рекламы» (перенос из Social Assist): реклама Meta из готового поста или черновика объявления. Всё через «Решения»: создать на паузе → запустить. */
export default async function LaunchPage({ searchParams }: { searchParams: Promise<{ biz?: string; draft?: string; post?: string }> }) {
  const s = await getSession();
  if (!s) redirect("/login");
  const sp = await searchParams;
  const ms = await marketingScope(s, sp.biz);
  const biz = ms.biz.filter((b) => s.businesses.includes(b) && can(s, "ads.propose", { business: b }));
  if (!biz.length) redirect("/marketing");
  const flags = await loadFeatureFlags();
  const today = ymd(new Date());
  const launches = await listLaunches(s, biz);
  const sections = [];
  for (const b of biz) sections.push(await loadLaunchSection(s, b, launches, flags["ads.actions"] === true));
  return (
    <>
      <MarketingHeader ms={ms} title="Запуск рекламы" sub="Реклама в Meta из готового поста. Сначала создаём на паузе, потом вы отдельно нажимаете «Запустить»." actions={<Link href="/decisions" className="btn-ghost">Решения</Link>} />
      <div className="space-y-8">
        {sections.map((x) => (
          <section key={x.setup.business} aria-label={x.setup.name} className="space-y-3">
            {sections.length > 1 && <h2 className="h2">{x.setup.name}</h2>}
            <LaunchList rows={x.rows} />
            <LaunchForm setup={x.setup} posts={x.posts} drafts={x.drafts} today={today} preDraft={sp.draft ?? null} prePost={sp.post ?? null} />
          </section>
        ))}
      </div>
    </>
  );
}

