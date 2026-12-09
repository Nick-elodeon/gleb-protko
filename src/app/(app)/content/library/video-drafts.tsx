"use client";
/**
 * Library «Видео» (owner 09.12): montage projects not attached to a post are drafts too — the owner must find them here, open,
 * edit and export/publish; a project that already belongs to a post shows as that post's card below.
 * Each card carries `returnTo` = this Library view with its filters (P0-5): «← Библиотека» in the editor comes back here.
 * Loading and a failed load are shown (P1-16): the drafts never vanish silently.
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { t } from "@/i18n";
import { api, errorMessage } from "@/lib/api-client";
import { withReturnTo } from "@/lib/ui/return-to";

type P = { id: string; business: string; title: string; postId: string | null; durationSec: number; exportedAt: string | null; updatedAt: string };
export type VideoDraftProject = P;

/**
 * `projects` (WP-4): the Library already read `/api/video/projects` — pass the list (null while loading) and nothing is fetched twice;
 * without it the component reads the list itself and shows its own loading/failed states (WP-2, P1-16).
 */
export function VideoDrafts({ biz, projects }: { biz: string; projects?: P[] | null }) {
  const [own, setList] = useState<P[] | null>(null);
  const [error, setError] = useState("");
  const given = projects !== undefined;
  const pathname = usePathname();
  const sp = useSearchParams();
  const here = `${pathname}${sp.toString() ? `?${sp.toString()}` : ""}`;
  const load = useCallback(() => {
    if (given) return;
    setError(""); setList(null);
    api<{ projects: P[] }>("/api/video/projects")
      .then((r) => setList(r.projects.filter((p) => !p.postId && (!biz || p.business === biz))))
      .catch((e) => { setList([]); setError(errorMessage(e)); });
  }, [biz, given]);
  useEffect(() => { load(); }, [load]);
  const list = given ? (projects ?? null)?.filter((p) => !p.postId && (!biz || p.business === biz)) ?? null : own;
  if (error) return (
    <section className="card flex flex-wrap items-center gap-2 p-3 text-sm" role="alert" data-testid="library-video-drafts-error">
      <span className="flex-1">{t("montage.editor.wp2.drafts.failed", { why: error })}</span>
      <button type="button" className="btn-ghost min-h-[40px]" onClick={load} data-testid="library-video-drafts-retry">{t("montage.editor.wp2.drafts.retry")}</button>
    </section>
  );
  if (!list) return <p className="text-sm text-muted" role="status" data-testid="library-video-drafts-loading">{t("montage.editor.wp2.drafts.loading")}</p>;
  if (!list.length) return null;
  const date = (iso: string) => new Date(iso).toLocaleDateString("ru-RU", { day: "numeric", month: "short" });
  const len = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
  return (
    <section className="space-y-2" data-testid="library-video-drafts">
      <h2 className="h2">{t("content.libraryView.videoInWork")}</h2>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {list.slice(0, 30).map((p) => (
          <Link key={p.id} href={withReturnTo(`/content/video/${p.id}`, here)} className="card flex flex-col gap-1 p-3 text-sm hover:border-primary">
            <span className="text-xs text-muted">{p.business === "polar" ? "Polar" : "HomeStory"} · {len(p.durationSec)} · {date(p.updatedAt)}</span>
            <span className="line-clamp-2 break-words font-semibold" translate="no">{p.title}</span>
            <span className="text-xs text-muted">{p.exportedAt ? t("content.libraryView.videoExported") : t("content.libraryView.videoDraft")}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}
