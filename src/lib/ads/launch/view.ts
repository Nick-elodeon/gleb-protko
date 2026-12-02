/** Данные раздела «Новая кампания» для одного бизнеса (страница «Запуск рекламы» и вкладка экрана «Реклама»). Никаких ключей доступа наружу. */
import { and, desc, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AdsLaunch, Business } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import type { LaunchRowView, LaunchSetup } from "@/components/marketing/launch-form";
import { accountsOf, canWrite, pagesOf } from "./service";
import { capsStatus, TARGETS_HREF } from "../actions/caps";
import { isStopped } from "../actions/killswitch";
import { listAdDrafts } from "@/lib/marketing/ad-drafts";
import { BIZ } from "@/lib/scope";
import { eur, LAUNCH_OBJECTIVES } from "./model";

export const LAUNCH_STATUS: Record<string, string> = {
  draft: "Черновик", pending_create: "Ждёт решения: создать на паузе", creating: "Создаём в кабинете…", created: "Создано на паузе", create_failed: "Не создано",
  create_unknown: "Неизвестно, создано ли: проверьте кабинет", pending_launch: "Ждёт решения: запустить", launching: "Включаем…", active: "Идёт", launch_failed: "Не включено",
  launch_unknown: "Неизвестно, включилось ли: проверьте кабинет", paused: "На паузе",
};

export type LaunchSection = { setup: LaunchSetup; posts: { id: string; title: string; caption: string; images: { id: string; key: string }[] }[]; drafts: { id: string; postId: string | null; campaignName: string; headline: string; primaryText: string; cta: string; link: string; ready: boolean }[]; rows: LaunchRowView[] };

export async function loadLaunchSection(s: Session, b: Business, launches: AdsLaunch[], actionsOn: boolean): Promise<LaunchSection> {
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
    business: b, name: BIZ[b]?.name ?? b, actionsOn: actionsOn, stopped, accounts: accs, page: pg.pageName ?? pg.pageId, instagram: pg.instagramName ?? pg.instagramUserId,
    caps: caps.ok ? `Потолок в день ${eur(caps.dailyCents!)}, бюджет на месяц ${eur(caps.monthlyCents!)}` : null, capsHref: TARGETS_HREF(b), isOwner: s.role === "owner",
  };
  const rows: LaunchRowView[] = launches.filter((l) => l.business === b).map((l) => ({
    id: l.id, status: l.status, statusText: LAUNCH_STATUS[l.status] ?? l.status, name: l.spec.campaignName, objective: LAUNCH_OBJECTIVES[l.spec.objective]?.label ?? l.spec.objective,
    daily: eur(l.spec.dailyBudgetCents), max: eur(l.maxSpendCents), dates: `${l.spec.startDate} — ${l.spec.endDate}`, text: l.spec.primaryText.slice(0, 160), link: l.spec.link,
    error: l.errorRedacted, isTest: l.isTest, campaignId: l.campaignId, steps: l.steps.slice(-6).map((x) => `${x.at.slice(0, 16).replace("T", " ")} · ${x.step}${x.ok ? "" : " — ошибка"}${x.message ? `: ${x.message}` : ""}`),
  }));
  return { setup, posts: postViews, drafts, rows };
}
