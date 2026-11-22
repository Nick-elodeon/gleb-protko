import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { marketingScope } from "@/lib/marketing/scope";
import { listMaterials, poolCounts, type PoolFilters } from "@/lib/pool/query";
import { botApiStatus } from "@/lib/pool/botapi-health";
import { PageHeader } from "@/components/ui";
import { EmptyState } from "@/components/ui/empty-state";
import { env } from "@/lib/env";
import { PoolGrid } from "./pool-grid";
import { PoolUploadPanel } from "./upload-panel";

export const dynamic = "force-dynamic";

type SP = { biz?: string; tab?: string; kind?: string; people?: string; rights?: string; q?: string; business?: string; unused?: string; collection?: string };
const TABS = [["inbox", "Все"], ["archive", "Архив"], ["bot", "Бот"]] as const;

export default async function PoolPage({ searchParams }: { searchParams: Promise<SP> }) {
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
  };
  const counts = await poolCounts(s, ms.biz);
  const href = (t: string) => `/content/pool?tab=${t}`;
  const canWrite = can(s, "pool.write", { type: "material", business: null });
  const canConsent = can(s, "pool.consent");
  const bot = tab === "bot" ? await botApiStatus() : null;
  const page = tab === "bot" ? null : await listMaterials(s, f);
  const botName = env().TELEGRAM_BOT_USERNAME;
  return (
    <div className="page-wide">
      <PageHeader title="Материалы" sub="Фото, видео, голос и заметки приходят из Telegram-бота; с компьютера и телефона можно загрузить здесь (запасной путь)." />
      <nav className="mb-4 flex gap-1 overflow-x-auto" aria-label="Разделы материалов">
        {TABS.map(([k, label]) => (
          <Link key={k} href={href(k)} aria-current={tab === k ? "page" : undefined}
            className={`whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-semibold ${tab === k ? "bg-primary text-white" : "bg-white text-muted ring-1 ring-line"}`}>
            {label}{k === "inbox" ? ` · ${counts.inbox + counts.needs + counts.ready}` : ""}
          </Link>
        ))}
      </nav>
      {canWrite && ms.biz.length > 0 && <PoolUploadPanel businesses={ms.biz} initial={ms.biz[0] ?? null} />}
      {bot ? (
        <div className="card space-y-2 p-4 text-sm">
          {bot.mode === "cloud" ? (
            <>
              <div className="font-bold">Бот работает через облако Telegram</div>
              <p className="text-muted">Файлы до 20 МБ. Для больших видео настройщик подключает отдельный сервер.</p>
            </>
          ) : (
            <>
              <div className="font-bold">Свой Bot API сервер: {bot.reachable ? "отвечает" : "не отвечает"}{bot.username ? ` (@${bot.username})` : ""}</div>
              {bot.volume ? <p>Диск: занято {bot.volume.usedPct}%, файлов на сервере {bot.volume.files}. Тревога при 80%.</p> : <p className="text-muted">Файловая служба не настроена или не отвечает.</p>}
              {bot.problem && <p className="text-warn-text">{bot.problem}</p>}
            </>
          )}
          <p className="text-muted">Фото лучше слать «как файл»: так качество выше. Альбом — одна съёмка.</p>
        </div>
      ) : page && page.items.length === 0 ? (
        <EmptyState type="first" title="Материалов пока нет"
          text={<>Пришлите фото или видео боту в Telegram{botName ? <> (<a className="font-bold text-primary" href={`https://t.me/${botName}`}>@{botName}</a>)</> : ""}. Альбом станет одной съёмкой, подпись — описанием.</>} />
      ) : page ? (
        <PoolGrid initial={page.items} nextCursor={page.nextCursor} query={Object.fromEntries(Object.entries(sp).filter(([k, v]) => v && k !== "biz") as [string, string][])} canWrite={canWrite} canConsent={canConsent} tab={tab} />
      ) : null}
    </div>
  );
}
