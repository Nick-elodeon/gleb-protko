import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { marketingScope } from "@/lib/marketing/scope";
import { listMaterials, poolCount, poolMonths, type PoolFilters } from "@/lib/pool/query";
import { monthLabel, monthRange } from "@/lib/ui/date-groups";
import { botApiStatus } from "@/lib/pool/botapi-health";
import { PageHeader } from "@/components/ui";
import { EmptyState } from "@/components/ui/empty-state";
import { env } from "@/lib/env";
import { PoolGrid } from "./pool-grid";
import { PoolUploadPanel } from "./upload-panel";
import { t } from "@/i18n";
import { initLocale } from "@/i18n/server";

export const dynamic = "force-dynamic";

type SP = { sort?: string; month?: string; biz?: string; tab?: string; kind?: string; people?: string; rights?: string; q?: string; business?: string; unused?: string; collection?: string };
// round 6: the tab is «Всё · 66»; the kind chips say «Все типы · Фото · Видео» — no second «Всё» next to it
const TABS = [["inbox", () => t("content.pool.tab.all")], ["archive", () => t("content.pool.tab.archive")], ["bot", () => t("content.pool.tab.bot")]] as const;

export default async function PoolPage({ searchParams }: { searchParams: Promise<SP> }) {
  await initLocale();
  const s = await getSession();
  if (!s) redirect("/login");
  if (s.features?.["marketing.pool"] !== true || !can(s, "pool.read", { type: "material", business: null })) redirect("/marketing");
  const sp = await searchParams;
  // Бизнес — из общего переключателя в шапке (cookie), как на остальных страницах «Контента»; своего широкого переключателя здесь нет.
  const ms = await marketingScope(s, undefined);
  const tab = TABS.some(([k]) => k === sp.tab) ? sp.tab! : "inbox";
  const f: PoolFilters = {
    biz: ms.biz, state: tab === "archive" ? "archived" : null,
    kind: (["photo", "video", "voice", "text"] as const).find((k) => k === sp.kind) ?? null,
    people: (["unknown", "none", "present"] as const).find((k) => k === sp.people) ?? null,
    rights: (["own", "third_party", "unknown"] as const).find((k) => k === sp.rights) ?? null,
    business: (["polar", "homestory", "common"] as const).find((k) => k === sp.business) ?? null,
    q: sp.q ?? null, unused: sp.unused === "1", collectionId: sp.collection ?? null,
    sort: sp.sort === "added" ? "added" : "captured",
  };
  const mr = sp.month ? monthRange(sp.month) : null;
  if (mr) { f.from = mr.from; f.to = mr.to; }
  // round 3: «Все · N» follows the filter on screen (kind, search, month…), the same rows as the grid and the months
  const allCount = await poolCount(s, { ...f, state: null });
  const href = (t: string) => `/content/pool?tab=${t}`;
  const canWrite = can(s, "pool.write", { type: "material", business: null });
  const canConsent = can(s, "pool.consent");
  const bot = tab === "bot" ? await botApiStatus() : null;
  const page = tab === "bot" ? null : await listMaterials(s, f);
  const months = tab === "bot" ? [] : await poolMonths(s, f);
  // links keep the other filters and change one
  const withParam = (k: string, v: string | null) => {
    const q = new URLSearchParams(Object.entries(sp).filter(([kk, vv]) => vv && kk !== k) as [string, string][]);
    if (v) q.set(k, v);
    const str = q.toString();
    return `/content/pool${str ? `?${str}` : ""}`;
  };
  const chip = (on: boolean) => `whitespace-nowrap rounded-full px-3 py-1 text-sm ${on ? "bg-ink text-white" : "bg-white text-ink-2 ring-1 ring-line hover:bg-stone-2"}`;
  const botName = env().TELEGRAM_BOT_USERNAME;
  return (
    <div className="page-wide">
      <PageHeader title="Фото и видео" sub="Фото, видео, голос и заметки приходят из Telegram-бота. Можно и загрузить с компьютера или телефона — кнопка ниже." />
      <nav className="mb-4 flex gap-1 overflow-x-auto" aria-label={t("content.pool.tabsAria")}>
        {TABS.map(([k, label]) => (
          <Link key={k} href={href(k)} aria-current={tab === k ? "page" : undefined}
            className={`whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-semibold ${tab === k ? "bg-primary text-white" : "bg-white text-muted ring-1 ring-line"}`}>
            {label()}{k === "inbox" ? ` · ${allCount}` : ""}
          </Link>
        ))}
      </nav>
      {/* round 6: the upload block is above the filters — never between the filters and what they show */}
      {canWrite && ms.biz.length > 0 && <PoolUploadPanel businesses={ms.biz} initial={ms.biz[0] ?? null} />}
      {tab !== "bot" && (
        // round 2: search by a word (texts and tags) and «Всё / Фото / Видео»; the other filters stay as they are
        <div className="mb-3 flex flex-wrap items-center gap-2" data-testid="pool-search">
          <form method="get" action="/content/pool" role="search" className="flex min-w-[min(100%,320px)] flex-1 gap-2">
            {Object.entries(sp).filter(([k, v]) => v && k !== "q").map(([k, v]) => <input key={k} type="hidden" name={k} value={String(v)} />)}
            {/* round 3: «Сбросить поиск» sits inside the field (×), so the «Всё / Фото / Видео» buttons never move */}
            <span className="relative min-w-0 flex-1">
              <input type="search" name="q" defaultValue={sp.q ?? ""} placeholder={t("content.pool.searchPh")} aria-label={t("content.pool.searchPh")} className="input w-full pr-10" maxLength={100} />
              {sp.q && <Link href={withParam("q", null)} aria-label={t("content.pool.searchReset")} title={t("content.pool.searchReset")} data-testid="pool-search-reset" className="absolute inset-y-0 right-1 my-auto flex h-8 w-8 items-center justify-center rounded-full text-lg leading-none text-muted hover:bg-stone-2 hover:text-ink">×</Link>}
            </span>
            <button type="submit" className="btn-ghost shrink-0">{t("content.pool.searchGo")}</button>
          </form>
          <div className="flex gap-1.5" role="group" aria-label={t("content.pool.kindGroup")}>
            {([[null, t("content.pool.kind.any")], ["photo", t("content.pool.kind.photo")], ["video", t("content.pool.kind.video")]] as const).map(([k, label]) => (
              <Link key={k ?? "all"} href={withParam("kind", k)} className={chip((f.kind ?? null) === k)} aria-current={(f.kind ?? null) === k ? "true" : undefined} data-testid={`pool-kind-${k ?? "all"}`}>{label}</Link>
            ))}
          </div>
        </div>
      )}
      {tab !== "bot" && (months.length > 0 || mr) && (
        <div className="mb-4 space-y-2">
          <div className="flex flex-wrap items-center gap-1.5 text-sm" role="group" aria-label="По какой дате">
            <Link href={withParam("sort", null)} className={chip(f.sort !== "added")} aria-current={f.sort !== "added" ? "true" : undefined}>По дате съёмки</Link>
            <Link href={withParam("sort", "added")} className={chip(f.sort === "added")} aria-current={f.sort === "added" ? "true" : undefined}>По дате загрузки</Link>
          </div>
          <nav className="flex gap-1.5 overflow-x-auto pb-1" aria-label="Месяцы">
            <Link href={withParam("month", null)} className={chip(!mr)}>Все месяцы</Link>
            {months.map((m) => (
              <Link key={m.month} href={withParam("month", m.month)} className={chip(sp.month === m.month)} aria-current={sp.month === m.month ? "true" : undefined}>
                {monthLabel(m.month)} <span className="opacity-60">{m.n}</span>
              </Link>
            ))}
          </nav>
        </div>
      )}
      {bot ? (
        <div className="card space-y-2 p-4 text-sm">
          {bot.mode === "cloud" ? (
            <>
              <div className="font-bold">Фото и видео приходят через бота</div>
              <p className="text-muted">Через бота можно слать видео до 2 ГБ</p>
            </>
          ) : (
            <>
              <div className="font-bold">Свой сервер бота: {bot.reachable ? "отвечает" : "не отвечает"}{bot.username ? ` (@${bot.username})` : ""}</div>
              {bot.volume ? <p>Диск: занято {bot.volume.usedPct}%, файлов на сервере {bot.volume.files}. Тревога при 80%.</p> : <p className="text-muted">Файловая служба не настроена или не отвечает.</p>}
              {bot.problem && <p className="text-warn-text">{bot.problem}</p>}
            </>
          )}
          <p className="text-muted">Фото лучше слать «как файл»: так качество выше. Альбом — одна съёмка.</p>
        </div>
      ) : page && page.items.length === 0 ? (
        <EmptyState type="first" title={sp.q || sp.kind ? "Ничего не нашлось" : "Фото и видео пока нет"}
          text={<>Пришлите фото или видео боту в Telegram{botName ? <> (<a className="font-bold text-primary" href={`https://t.me/${botName}`}>@{botName}</a>)</> : ""}. Альбом станет одной съёмкой, подпись — описанием.</>} />
      ) : page ? (
        // round 3: a new filter (Всё / Фото / Видео after a search) is a new list: the grid starts again from the server rows (it kept the old ones)
        <PoolGrid key={JSON.stringify(sp)} initial={page.items} nextCursor={page.nextCursor} query={Object.fromEntries(Object.entries(sp).filter(([k, v]) => v && k !== "biz") as [string, string][])} canWrite={canWrite} canConsent={canConsent} tab={tab} />
      ) : null}
    </div>
  );
}
