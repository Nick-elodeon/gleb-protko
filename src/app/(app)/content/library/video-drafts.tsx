"use client";
/**
 * Library «Видео» (owner 09.12): montage projects not attached to a post are drafts too — the owner must find them here, open,
 * edit and export/publish; a project that already belongs to a post shows as that post's card below.
 * Each card carries `returnTo` = this Library view with its filters (P0-5): «← Библиотека» in the editor comes back here.
 * Loading and a failed load are shown (P1-16): the drafts never vanish silently.
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { t } from "@/i18n";
import { Icon } from "@/components/ui";
import { ConfirmDialog } from "@/components/ui/confirm";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { api, errorMessage } from "@/lib/api-client";
import { withReturnTo } from "@/lib/ui/return-to";
import { cardActions } from "@/lib/content/d/library-status";
import { CardMenu, type MenuItem } from "./card-menu";
import { clipLength } from "./library-types";

type P = { id: string; business: string; title: string; postId: string | null; durationSec: number; exportedAt: string | null; updatedAt: string; exportUrl?: string | null };
export type VideoDraftProject = P;

/** Poster of a montage project (owner 13.12): a frame of its export, else its source's pool thumbnail; the icon when there is none. */
function Poster({ id, v }: { id: string; v: string }) {
  const [bad, setBad] = useState(false);
  return bad ? <div className="flex h-full items-center justify-center text-muted"><Icon name="reel" className="h-8 w-8" /></div>
    : <img src={`/api/content/library/poster?project=${id}&v=${encodeURIComponent(v)}`} alt="" loading="lazy" decoding="async" onError={() => setBad(true)} className="h-full w-full object-cover" data-testid="video-poster" />;
}

/**
 * `projects` (WP-4): the Library already read `/api/video/projects` — pass the list (null while loading) and nothing is fetched twice;
 * without it the component reads the list itself and shows its own loading/failed states (WP-2, P1-16).
 * `writable` = businesses with content.write: only they get «Дублировать», «В архив», «Удалить»; `onChanged` re-reads the list.
 */
export function VideoDrafts({ biz, projects, writable = [], onChanged }: { biz: string; projects?: P[] | null; writable?: string[]; onChanged?: () => void }) {
  const [own, setList] = useState<P[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [del, setDel] = useState<P | null>(null);
  const toast = useToast();
  const router = useRouter();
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
  const refresh = () => { if (given) onChanged?.(); else load(); };
  const patch = (id: string, body: Record<string, unknown>) => api(`/api/video/projects/${id}`, { method: "PATCH", body });
  async function run(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try { await fn(); } catch (e) { toast.error(e); } finally { setBusy(false); refresh(); }
  }
  const archive = (p: P) => run(async () => {
    await patch(p.id, { archived: true });
    toast.undo(t("content.libMenu.archived", { title: p.title }), async () => { await patch(p.id, { archived: false }); refresh(); }, 10_000);
  });
  const remove = (p: P) => run(async () => {
    await patch(p.id, { deleted: true });
    toast.undo(t("content.libMenu.deleted", { title: p.title }), async () => { await patch(p.id, { deleted: false }); refresh(); }, 10_000);
    setDel(null);
  });
  const duplicate = (p: P) => run(async () => {
    const r = await api<{ id: string }>(`/api/video/projects/${p.id}`, { method: "POST", body: { action: "duplicate" } });
    toast.ok(t("content.libMenu.duplicated"));
    router.push(withReturnTo(`/content/video/${r.id}`, here));
  });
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
  const menuOf = (p: P, href: string): MenuItem[] => cardActions({ canWrite: writable.includes(p.business), deletable: true, archived: false, canEdit: true, canDuplicate: true, canDownload: !!p.exportUrl })
    .filter((a) => a !== "open")
    .map((a): MenuItem => a === "edit" ? { key: a, label: t("content.libMenu.openMontage"), href }
      : a === "duplicate" ? { key: a, label: t("content.libMenu.duplicate"), onSelect: () => void duplicate(p) }
      : a === "download" ? { key: a, label: t("content.libMenu.download"), href: p.exportUrl!, download: true }
      : a === "delete" ? { key: a, label: t("content.libMenu.delete"), onSelect: () => setDel(p), danger: true }
      : { key: a, label: t("content.libMenu.archive"), onSelect: () => void archive(p) });
  return (
    <section className="space-y-2" data-testid="library-video-drafts">
      <h2 className="h2">{t("content.libraryView.videoInWork")}</h2>
      <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-4">
        {list.slice(0, 30).map((p) => {
          const href = withReturnTo(`/content/video/${p.id}`, here);
          const len = clipLength(p.durationSec);
          // «Открыть» of a montage draft IS the editor: the first item of the menu opens it
          const items: MenuItem[] = [{ key: "open", label: t("content.libMenu.open"), href }, ...menuOf(p, href).filter((m) => m.key !== "edit")];
          return (
            <li key={p.id}>
              <article className="card relative" data-testid="library-video-card">
                <div className="relative aspect-square overflow-hidden rounded-t-[inherit] bg-stone-2">
                  <Poster id={p.id} v={p.exportedAt ?? p.updatedAt} />
                  <Link href={href} className="absolute inset-0" aria-label={`${t("content.libMenu.openMontage")}: ${p.title}`} />
                  {len && <span className="pointer-events-none absolute bottom-2 left-2 rounded-full bg-ink/70 px-2 py-0.5 text-micro font-semibold tabular-nums text-white" aria-label={t("content.libMenu.duration", { len })} data-testid="video-duration">▶ {len}</span>}
                </div>
                <div className="absolute right-2 top-2 z-10"><CardMenu items={items} title={p.title} disabled={busy} /></div>
                <div className="min-w-0 space-y-1 p-2.5 text-sm">
                  <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted"><span translate="no">{p.business === "polar" ? "Polar" : "HomeStory"}</span><span className="ml-auto">{date(p.updatedAt)}</span></span>
                  <Link href={href} className="line-clamp-2 block break-words font-semibold leading-snug hover:underline" translate="no">{p.title}</Link>
                  <div className="pt-1"><StatusPill tone={p.exportedAt ? "done" : "neutral"}>{p.exportedAt ? t("content.libraryView.videoExported") : t("content.libraryView.videoDraft")}</StatusPill></div>
                </div>
              </article>
            </li>
          );
        })}
      </ul>
      <ConfirmDialog open={!!del} onClose={() => setDel(null)} danger busy={busy} title={t("content.libMenu.deleteTitle", { title: del?.title ?? "" })} description={t("content.libMenu.deleteVideoText")} confirmLabel={t("content.libMenu.delete")}
        onConfirm={() => del ? remove(del) : undefined} />
    </section>
  );
}
