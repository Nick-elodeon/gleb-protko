"use client";
/**
 * Library «Видео» (owner 09.12): montage projects not attached to a post are drafts too — the owner must find them here, open,
 * edit and export/publish; a project that already belongs to a post shows as that post's card below.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { t } from "@/i18n";
import { api } from "@/lib/api-client";

type P = { id: string; business: string; title: string; postId: string | null; durationSec: number; exportedAt: string | null; updatedAt: string };
export type VideoDraftProject = P;

/** `projects` (WP-4): the Library already read `/api/video/projects` — pass the list (null while loading) and nothing is fetched twice. */
export function VideoDrafts({ biz, projects }: { biz: string; projects?: P[] | null }) {
  const [own, setList] = useState<P[] | null>(null);
  const given = projects !== undefined;
  useEffect(() => {
    if (given) return;
    api<{ projects: P[] }>("/api/video/projects").then((r) => setList(r.projects.filter((p) => !p.postId && (!biz || p.business === biz)))).catch(() => setList([]));
  }, [biz, given]);
  const list = given ? (projects ?? null)?.filter((p) => !p.postId && (!biz || p.business === biz)) ?? null : own;
  if (!list?.length) return null;
  const date = (iso: string) => new Date(iso).toLocaleDateString("ru-RU", { day: "numeric", month: "short" });
  const len = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
  return (
    <section className="space-y-2" data-testid="library-video-drafts">
      <h2 className="h2">{t("content.libraryView.videoInWork")}</h2>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {list.slice(0, 30).map((p) => (
          <Link key={p.id} href={`/content/video/${p.id}`} className="card flex flex-col gap-1 p-3 text-sm hover:border-primary">
            <span className="text-xs text-muted">{p.business === "polar" ? "Polar" : "HomeStory"} · {len(p.durationSec)} · {date(p.updatedAt)}</span>
            <span className="line-clamp-2 font-semibold" translate="no">{p.title}</span>
            <span className="text-xs text-muted">{p.exportedAt ? t("content.libraryView.videoExported") : t("content.libraryView.videoDraft")}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}
