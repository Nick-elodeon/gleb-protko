import Link from "next/link";
import { redirect } from "next/navigation";
import { and, desc, eq, inArray } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { db, schema } from "@/lib/db";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { marketingScope } from "@/lib/marketing/scope";
import { MarketingHeader } from "@/components/marketing/header";
import { LaunchForm, LaunchList, type LaunchRowView, type LaunchSetup } from "@/components/marketing/launch-form";
import { accountsOf, canWrite, listLaunches, pagesOf } from "@/lib/ads/launch/service";
import { capsStatus, TARGETS_HREF } from "@/lib/ads/actions/caps";
import { isStopped } from "@/lib/ads/actions/killswitch";
import { listAdDrafts } from "@/lib/marketing/ad-drafts";
import { BIZ } from "@/lib/scope";
import { ymd } from "@/lib/time";
import { eur, LAUNCH_OBJECTIVES } from "@/lib/ads/launch/model";

export const dynamic = "force-dynamic";

const STATUS: Record<string, string> = {
  draft: "Черновик", pending_create: "Ждёт решения: создать на паузе", creating: "Создаём в кабинете…", created: "Создано на паузе", create_failed: "Не создано",
  create_unknown: "Неизвестно, создано ли: проверьте кабинет", pending_launch: "Ждёт решения: запустить", launching: "Включаем…", active: "Идёт", launch_failed: "Не включено",
  launch_unknown: "Неизвестно, включилось ли: проверьте кабинет", paused: "На паузе",
};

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
  for (const b of biz) {
    const accounts = await accountsOf(b);
    const pg = await pagesOf(b);
    const caps = await capsStatus(b);
    const stopped = await isStopped(b);
    const accs = await Promise.all(accounts.map(async (a) => ({ id: a.externalId, name: a.name, currency: a.currency, mode: a.mutationsMode, isTest: a.isTest, write: await canWrite(a), payer: a.payerEntity ?? "" })));
    const posts = await db().select({ id: schema.posts.id, brief: schema.posts.brief, caption: schema.posts.caption, assets: schema.posts.outputAssetIds, cover: schema.posts.coverAssetId })
      .from(schema.posts).where(eq(schema.posts.business, b)).orderBy(desc(schema.posts.updatedAt)).limit(40);
    const ids = [...new Set(posts.flatMap((p) => [...p.assets, ...(p.cover ? [p.cover] : [])]))];
    const assets = ids.length ? await db().select({ id: schema.assets.id, key: schema.assets.storageKey, mime: schema.assets.mime }).from(schema.assets).where(and(inArray(schema.assets.id, ids))) : [];
    const img = new Map(assets.filter((a) => /^image\/(jpeg|png|webp)$/i.test(a.mime)).map((a) => [a.id, a.key]));
    const postViews = posts.map((p) => ({ id: p.id, title: (p.brief || p.caption).replace(/\s+/g, " ").slice(0, 70) || "Без названия", caption: p.caption.slice(0, 2000), images: [...p.assets, ...(p.cover ? [p.cover] : [])].filter((x) => img.has(x)).slice(0, 10).map((x) => ({ id: x, key: img.get(x)! })) })).filter((p) => p.images.length > 0);
    const drafts = (await listAdDrafts(s, [b])).filter((d) => d.platform === "meta").map((d) => ({ id: d.id, postId: d.postId, campaignName: d.campaignName, headline: d.headline, primaryText: d.primaryText, cta: d.cta, link: d.landingUrl, ready: d.status === "ready" }));
    const setup: LaunchSetup = {
      business: b, name: BIZ[b]?.name ?? b, actionsOn: flags["ads.actions"] === true, stopped, accounts: accs, page: pg.pageName ?? pg.pageId, instagram: pg.instagramName ?? pg.instagramUserId,
      caps: caps.ok ? `Потолок в день ${eur(caps.dailyCents!)}, бюджет на месяц ${eur(caps.monthlyCents!)}` : null, capsHref: TARGETS_HREF(b), isOwner: s.role === "owner",
    };
    const rows: LaunchRowView[] = launches.filter((l) => l.business === b).map((l) => ({
      id: l.id, status: l.status, statusText: STATUS[l.status] ?? l.status, name: l.spec.campaignName, objective: LAUNCH_OBJECTIVES[l.spec.objective]?.label ?? l.spec.objective,
      daily: eur(l.spec.dailyBudgetCents), max: eur(l.maxSpendCents), dates: `${l.spec.startDate} — ${l.spec.endDate}`, text: l.spec.primaryText.slice(0, 160), link: l.spec.link,
      error: l.errorRedacted, isTest: l.isTest, campaignId: l.campaignId, steps: l.steps.slice(-6).map((x) => `${x.at.slice(0, 16).replace("T", " ")} · ${x.step}${x.ok ? "" : " — ошибка"}${x.message ? `: ${x.message}` : ""}`),
    }));
    sections.push({ setup, posts: postViews, drafts, rows });
  }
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

