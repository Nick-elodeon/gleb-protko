import { notFound } from "next/navigation";
import Link from "next/link";
import { InfoTip } from "@/components/ui/info-tip";
import { guardNav } from "@/lib/page-guard";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { BIZ, getScope, scopeBiz } from "@/lib/scope";
import { listProjects, projectDefaults, stylePackFor } from "@/lib/video-editor/service";
import { EmptyState } from "@/components/ui/empty-state";
import { fmtDateTime } from "@/components/ui/datetime";
import { VideoStart } from "./start";
import { VideoScreen } from "./video-screen";
import { ArchiveButton } from "./archive-button";
import { getBrand } from "@/lib/posts";
import { recentVideoMaterials } from "@/lib/video-editor/from-materials";
import { speechWordCounts } from "@/lib/video-editor/speech-store";
import { captionLangFromLink, speechLangFromLink } from "@/lib/video-editor/new-video";
import { t } from "@/i18n";
import { summaryOf } from "@/lib/content/brand-card";

export const dynamic = "force-dynamic";

export default async function VideoPage({ searchParams }: { searchParams: Promise<{ asset?: string; at?: string; biz?: string; lang?: string; capLang?: string; speechLang?: string; brief?: string; archived?: string; mode?: string; old?: string }> }) {
  const sp = await searchParams;
  const s = await guardNav("content");
  const flags = await loadFeatureFlags();
  if (flags["content.video"] !== true) notFound();
  const scope = await getScope();
  const businesses = scopeBiz(scope).filter((b) => s.businesses.includes(b) && can(s, "content.write", { business: b }));
  // «Архив» (P2-14): archived projects are listed on their own tab and can be put back
  const archived = sp.archived === "1";
  const projects = (await listProjects(s, { business: scope === "all" ? null : scope, includeArchived: archived })).filter((p) => (p.status === "archived") === archived);
  // The ONE screen «Видео» is the page. A link with content from Студия / Материалы (`?asset=…&brief=…`) or `?old=1` still opens the
  // earlier start screen (prefilled), which hands over to the editor as before.
  const linked = sp.old === "1" || !!(sp.asset || sp.brief || sp.capLang || sp.speechLang || sp.lang);
  const languages = Object.fromEntries(await Promise.all(businesses.map(async (b) => [b, (await getBrand(b)).defaultLanguages[0] ?? "ru"] as const)));
  const defaults = linked ? Object.fromEntries(await Promise.all(businesses.map(async (b) => [b, { ...(await projectDefaults(b)), label: (await stylePackFor(b)).pack.label }] as const))) : {};
  const styles = linked ? {} : Object.fromEntries(await Promise.all(businesses.map(async (b) => [b, summaryOf((await stylePackFor(b)).pack)] as const)));
  const writable = new Set(businesses);
  const materials = linked && businesses.length ? await recentVideoMaterials(s, 300) : [];
  const speech = linked ? await speechWordCounts(materials.map((m) => m.assetId)).catch(() => new Map<string, number>()) : new Map<string, number>();
  return (
    <div className="space-y-5">
      {businesses.length > 0 && !linked ? (
        <VideoScreen businesses={businesses.map((b) => ({ id: b, name: BIZ[b].short }))} languages={languages} styles={styles} preferred={sp.mode === "captions" || sp.mode === "montage" ? sp.mode : null} />
      ) : businesses.length > 0 ? (
        <VideoStart businesses={businesses.map((b) => ({ id: b, name: BIZ[b].short }))} defaults={defaults} languages={languages}
          materials={materials.map((m) => ({ id: m.id, assetId: m.assetId, name: m.title || m.name || "видео", bytes: m.bytes, durationSec: m.durationSec, business: m.business, createdAt: m.createdAt.toISOString(), speechWords: speech.get(m.assetId), ...(m.lost ? { lost: true } : {}) }))}
          pre={{ assets: (sp.asset ?? "").split(",").filter(Boolean), biz: sp.biz, capLang: captionLangFromLink(sp), speechLang: speechLangFromLink(sp), brief: sp.brief, mode: sp.mode === "captions" || sp.mode === "montage" ? sp.mode : undefined }} />
      ) : (
        <div className="card p-4 text-sm text-muted">Создавать ролики может менеджер, владелец и SMM. Ваши проекты ниже можно только смотреть.</div>
      )}
      {linked && (
        <p className="text-sm text-muted" data-testid="video-intro">
          Монтаж ролика: речь в текст, вырезы, титры, музыка
          <InfoTip text={t("montage.start.wp1.whereVideo")} label="Куда идёт видео" />
        </p>
      )}
      <Link href="/content/video/music" className="card flex items-center justify-between gap-3 p-4 hover:bg-stone-2" data-testid="video-music">
        <span><span className="block font-bold">Музыка</span><span className="block text-sm text-muted">Библиотека треков бизнеса и основной трек для новых роликов</span></span>
        <span className="btn-ghost shrink-0">Открыть</span>
      </Link>
      {businesses.length > 0 && flags["content.remix"] === true && (
        <Link href="/content/video/remix" className="card flex items-center justify-between gap-3 p-4 hover:bg-stone-2" data-testid="video-remix">
          <span><span className="block font-bold">Ремикс</span><span className="block text-sm text-muted">Своё видео → две-три разные версии-черновика</span></span>
          <span className="btn-ghost shrink-0">Открыть</span>
        </Link>
      )}
      <div>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h2 className="h2 flex-1">{archived ? t("montage.start.wp1.archiveTitle") : "Проекты"}</h2>
          <nav className="inline-flex overflow-hidden rounded-full border border-line text-sm" aria-label={t("montage.start.wp1.projectsTabs")} data-testid="video-projects-tabs">
            <Link href="/content/video" aria-current={!archived ? "page" : undefined} className={`min-h-[36px] px-3 py-1.5 font-semibold ${!archived ? "bg-ink text-white" : "bg-white text-muted hover:bg-stone"}`}>{t("montage.start.wp1.tabActive")}</Link>
            <Link href="/content/video?archived=1" aria-current={archived ? "page" : undefined} className={`min-h-[36px] px-3 py-1.5 font-semibold ${archived ? "bg-ink text-white" : "bg-white text-muted hover:bg-stone"}`} data-testid="video-archive-tab">{t("montage.start.wp1.tabArchive")}</Link>
          </nav>
        </div>
        {projects.length === 0 ? (
          archived ? <EmptyState type="first" title={t("montage.start.wp1.archiveEmpty")} text={t("montage.start.wp1.archiveEmptyText")} bare className="card" />
            : <EmptyState type="first" title="Роликов пока нет" text="Выберите видеофайл выше: проект появится здесь, версии сохраняются автоматически." bare className="card" />
        ) : (
          <ul className="card divide-y divide-line" data-testid="video-projects">
            {projects.map((p) => (
              <li key={p.id} className={`rail rail-${p.business} flex flex-wrap items-center gap-3 px-4 py-3`}>
                <Link href={`/content/video/${p.id}`} className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold text-ink">{p.title}</div>
                  <div className="mt-0.5 text-xs text-muted">
                    {BIZ[p.business].short} · версия {p.currentVersion} · {p.durationSec ? `${Math.round(p.durationSec)} с` : "—"} · {fmtDateTime(p.updatedAt)}
                  </div>
                </Link>
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  {p.exportAssetId && <span className={`chip ${p.exportedVersion === p.currentVersion ? "bg-ok/10 text-ok-text" : "bg-warn/10 text-warn-text"}`}>{p.exportedVersion === p.currentVersion ? "Ролик актуален" : "Ролик устарел"}</span>}
                  {p.postId && <Link href={`/content/posts/${p.postId}`} className="chip bg-stone text-ink">Reels-пост</Link>}
                  {writable.has(p.business) && <ArchiveButton id={p.id} archived={archived} />}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
