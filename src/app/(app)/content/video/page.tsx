import { notFound } from "next/navigation";
import Link from "next/link";
import { InfoTip } from "@/components/ui/info-tip";
import { guardNav } from "@/lib/page-guard";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { BIZ, getScope, scopeBiz } from "@/lib/scope";
import { listProjects, projectDefaults, stylePackFor } from "@/lib/video-editor/service";
import { VIDEO_LIMITS } from "@/lib/video-editor/limits";
import { EmptyState } from "@/components/ui/empty-state";
import { fmtDateTime } from "@/components/ui/datetime";
import { VideoStart } from "./start";
import { ArchiveButton } from "./archive-button";
import { FromMaterials } from "./from-materials";
import { getBrand } from "@/lib/posts";
import { FROM_MATERIALS, recentVideoMaterials } from "@/lib/video-editor/from-materials";

export const dynamic = "force-dynamic";

export default async function VideoPage({ searchParams }: { searchParams: Promise<{ asset?: string; at?: string; biz?: string; lang?: string; brief?: string }> }) {
  const sp = await searchParams;
  const s = await guardNav("content");
  const flags = await loadFeatureFlags();
  if (flags["content.video"] !== true) notFound();
  const scope = await getScope();
  const businesses = scopeBiz(scope).filter((b) => s.businesses.includes(b) && can(s, "content.write", { business: b }));
  const projects = await listProjects(s, { business: scope === "all" ? null : scope });
  const defaults = Object.fromEntries(await Promise.all(businesses.map(async (b) => [b, { ...(await projectDefaults(b)), label: (await stylePackFor(b)).pack.label }] as const)));
  const writable = new Set(businesses);
  // The speech language follows the brand (the first of its languages), not a fixed «lv».
  const languages = Object.fromEntries(await Promise.all(businesses.map(async (b) => [b, (await getBrand(b)).defaultLanguages[0] ?? "ru"] as const)));
  const materials = businesses.length ? await recentVideoMaterials(s, 300) : [];
  return (
    <div className="space-y-5">
      {businesses.length > 0 ? (
        <VideoStart businesses={businesses.map((b) => ({ id: b, name: BIZ[b].short }))} defaults={defaults} languages={languages} limits={{ files: VIDEO_LIMITS.maxFiles, mb: VIDEO_LIMITS.maxBytes / 1048576, seconds: VIDEO_LIMITS.maxTotalSeconds }} />
      ) : (
        <div className="card p-4 text-sm text-muted">Создавать ролики может менеджер, владелец и SMM. Ваши проекты ниже можно только смотреть.</div>
      )}
      <p className="text-sm text-muted" data-testid="video-intro">
        Монтаж ролика: речь в текст, вырезы, титры, музыка
        <InfoTip text="Видео остаётся на этом компьютере и никуда не отправляется, пока вы сами не нажмёте «Отправить в пост»." label="Куда идёт видео" />
      </p>
      {businesses.length > 0 && (
        <FromMaterials businesses={businesses.map((b) => ({ id: b, name: BIZ[b].short }))} languages={languages} preselectAsset={sp.asset} preBusiness={sp.biz} preLang={sp.lang === "lv" || sp.lang === "ru" || sp.lang === "en" ? sp.lang : undefined} preBrief={sp.brief} maxClips={FROM_MATERIALS.maxClips}
          materials={materials.map((m) => ({ id: m.id, assetId: m.assetId, name: m.title || m.name || "видео", bytes: m.bytes, durationSec: m.durationSec, business: m.business, createdAt: m.createdAt.toISOString() }))} />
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
        <h2 className="h2 mb-2">Проекты</h2>
        {projects.length === 0 ? (
          <EmptyState type="first" title="Роликов пока нет" text="Выберите видеофайл выше: проект появится здесь, версии сохраняются автоматически." bare className="card" />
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
                  {writable.has(p.business) && <ArchiveButton id={p.id} />}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
