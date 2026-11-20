import Link from "next/link";
import { redirect } from "next/navigation";
import { redirectUnlessSpecialist } from "@/lib/ads/specialist";
import clsx from "clsx";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { marketingScope } from "@/lib/marketing/scope";
import { MarketingHeader } from "@/components/marketing/header";
import { accessOf } from "@/lib/ads/google-view";
import { KW_VIEWS, loadAccountKeywords, loadKeywordsScreen, type KwView } from "@/lib/kw/view";
import { GoogleSubNav, chip, ghref, type GQ } from "@/components/ads/google/parts";
import { AccountKeywords, KeywordsBusiness } from "@/components/ads/google/kw-view";

export const dynamic = "force-dynamic";

/**
 * «Google → Ключевые слова» (M2-4, D.1): `?v=core` is the semantic core of the research (clusters × LV/RU/EN, Keyword Planner volumes as ranges,
 * demand gaps, ideas, starter negative lists as «предложено», language check); `?v=account` are the keywords of the cabinet with Quality Score.
 * Order: session → flag (`ads.keywords` or `ads.google`) → right (`ads.read` or `kw.write`) → scope.
 */
export default async function KeywordsPage({ searchParams }: { searchParams: Promise<GQ> }) {
  const s = await getSession();
  if (!s) redirect("/login");
  if (s.features?.["ads.keywords"] !== true && s.features?.["ads.google"] !== true) redirect("/marketing");
  const access = accessOf(s);
  if (!access.full && !can(s, "kw.write")) redirect("/marketing");
  await redirectUnlessSpecialist(s, "/ads/google");
  const sp = await searchParams;
  const ms = await marketingScope(s, sp.biz);
  const view: KwView = (KW_VIEWS as readonly string[]).includes(sp.v ?? "") ? (sp.v as KwView) : "core";
  const q: GQ = { biz: sp.biz, v: sp.v, f: sp.f, lang: sp.lang };
  const body = view === "account"
    ? <AccountKeywords rows={await loadAccountKeywords(s, ms)} money={access.money} />
    : (await loadKeywordsScreen(s, ms, { lang: sp.lang, f: sp.f })).map((b) => <KeywordsBusiness key={b.business} b={b} q={q} money={access.money} canManage={can(s, "ads.propose", { business: b.business })} canIdea={can(s, "kw.write", { business: b.business })} />);
  return (
    <div className="page-wide" data-biz={ms.scope}>
      <MarketingHeader title="Ключевые слова" sub="Ядро запросов, объёмы Keyword Planner и качество ключей. Только чтение." ms={ms} />
      <GoogleSubNav q={q} on="keywords" />
      <nav aria-label="Вид" className="-mx-4 mb-3 flex gap-1.5 overflow-x-auto px-4 md:mx-0 md:px-0">
        {([["core", "Ядро"], ["account", "В аккаунте и Quality Score"]] as const).map(([k, l]) => <Link key={k} href={ghref("/ads/google/keywords", { biz: sp.biz }, { v: k }, { v: "core" })} aria-current={view === k ? "page" : undefined} className={clsx(chip(view === k), "text-xs sm:text-sm")}>{l}</Link>)}
      </nav>
      {body}
    </div>
  );
}
