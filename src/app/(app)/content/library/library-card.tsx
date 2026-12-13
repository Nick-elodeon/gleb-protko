"use client";
import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import clsx from "clsx";
import { t } from "@/i18n";
import { Icon } from "@/components/ui";
import { StatusPill } from "@/components/ui/status-pill";
import { canMakeAnother, cardActions } from "@/lib/content/d/library-status";
import { CardMenu, type MenuItem } from "./card-menu";
import { withReturnTo } from "@/lib/ui/return-to";
import { bizName, clipLength, formatLabel, statusLabel, statusTone, titleOf, type Item, type Layout } from "./library-types";

const dm = new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Riga", day: "numeric", month: "short" });

/** Превью с запасным значком: файл может быть недоступен (удалён, не донесён) — пустая рамка с битой иконкой не нужна. */
function Thumb({ src, format }: { src: string | null; format: Item["format"] }) {
  const [bad, setBad] = useState(false);
  return src && !bad ? <img src={src} alt="" loading="lazy" onError={() => setBad(true)} className="h-full w-full object-cover" /> : <div className="flex h-full items-center justify-center text-muted"><Icon name={format} className="h-8 w-8" /></div>;
}

/** «создаётся N%»: карточка без слайдов показывает ход работы, а не пустую рамку. Без числа (нет событий) — полоска «готовится». */
export function BuildProgress({ percent, compact }: { percent: number | null; compact?: boolean }) {
  return (
    <div className={clsx("flex w-full flex-col items-center justify-center gap-2 px-3 text-center", compact ? "text-xs" : "text-sm")} data-testid="build-progress">
      <span className="font-semibold">{percent === null ? t("content.libraryView.sozdayotsya") : t("content.libraryView.sozdayotsyaPct", { n: percent })}</span>
      <span className="h-1.5 w-full max-w-[160px] overflow-hidden rounded-full bg-stone-2" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined} aria-label={t("content.libraryView.sozdayotsya")}>
        <span className={clsx("block h-full rounded-full bg-primary transition-all", percent === null && "w-1/3 animate-pulse")} style={percent === null ? undefined : { width: `${Math.max(6, percent)}%` }} />
      </span>
      <span className="text-muted">{t("content.libraryView.otkroyteKartochku")}</span>
    </div>
  );
}

/** Запрос под названием: только если говорит больше названия; свёрнут до 3 строк, «Показать полностью» (SA ExpandableCarouselBrief). */
function ExpandableBrief({ item }: { item: Item }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false), [overflows, setOverflows] = useState(false);
  const id = useId();
  const squash = (v: string) => v.replace(/\s+/gu, " ").trim().toLowerCase();
  const same = squash(item.brief) === squash(titleOf(item)) || !item.brief.trim();
  useEffect(() => {
    const el = ref.current;
    if (!el || expanded || same) return;
    const measure = () => setOverflows(el.scrollHeight > el.clientHeight + 1);
    measure();
    const ro = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    ro?.observe(el); window.addEventListener("resize", measure);
    return () => { ro?.disconnect(); window.removeEventListener("resize", measure); };
  }, [item.brief, expanded, same]);
  if (same) return null;
  return (
    <div>
      <p id={id} ref={ref} translate="no" className={clsx("whitespace-pre-line text-xs text-muted", !expanded && "line-clamp-3")}>{item.brief}</p>
      {(overflows || expanded) && <button type="button" className="mt-0.5 text-xs font-semibold text-primary" aria-controls={id} aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>{expanded ? t("content.libraryView.svernutOpisanie") : t("content.libraryView.pokazatPolnostyu")}</button>}
    </div>
  );
}

export type CardProps = {
  item: Item; layout: Layout; selecting: boolean; picked: boolean; canWrite: boolean; busy: boolean; returnTo: string; tagNames: string[]; percent: number | null;
  onPick: () => void; onFavorite: () => void; onDelete: () => void; onAnother: () => void; onArchive: (on: boolean) => void;
};

/** The «⋯» items of a post card: what the card can do for this person (published → «В архив» only, never «Удалить»). */
export function postMenu(item: Item, o: { canWrite: boolean; href: string; another: boolean; returnTo: string; onAnother: () => void; onArchive: (on: boolean) => void; onDelete: () => void }): MenuItem[] {
  const editHref = item.format === "carousel" && item.hasOutput ? withReturnTo(`/content/posts/${item.id}/editor`, o.returnTo)
    : item.video?.projectId ? withReturnTo(`/content/video/${item.video.projectId}`, o.returnTo) : null;
  const download = item.video?.download ?? (item.format === "carousel" && item.hasOutput && o.canWrite ? `/api/content/carousel/${item.id}/export?kind=zip` : null);
  const acts = cardActions({ canWrite: o.canWrite, deletable: item.deletable, archived: item.archived, canEdit: !!editHref, canDuplicate: o.another, canDownload: !!download });
  return acts.map((a): MenuItem => {
    switch (a) {
      case "open": return { key: a, label: t("content.libMenu.open"), href: o.href };
      case "edit": return { key: a, label: item.format === "reel" ? t("content.libMenu.openMontage") : t("content.libMenu.openEditor"), href: editHref! };
      case "duplicate": return { key: a, label: t("content.libraryView.sdelatEschyoOdnuTakuyu"), onSelect: o.onAnother };
      case "download": return { key: a, label: item.video?.download ? t("content.libMenu.download") : t("content.libMenu.downloadZip"), href: download!, download: true };
      case "archive": return { key: a, label: t("content.libMenu.archive"), onSelect: () => o.onArchive(true) };
      case "unarchive": return { key: a, label: t("content.libMenu.unarchive"), onSelect: () => o.onArchive(false) };
      case "delete": return { key: a, label: t("content.libMenu.delete"), onSelect: o.onDelete, danger: true };
    }
  });
}

export function LibraryCard({ item, layout, selecting, picked, canWrite, busy, returnTo, tagNames, percent, onPick, onFavorite, onDelete, onAnother, onArchive }: CardProps) {
  const title = titleOf(item);
  const href = withReturnTo(`/content/posts/${item.id}`, returnTo);
  const generating = item.shown === "generating";
  const failedToCreate = item.shown === "creation_failed";
  const another = canMakeAnother({ format: item.format, status: item.status, shown: item.shown, brief: item.brief, hasOutput: item.hasOutput });
  const menu = postMenu(item, { canWrite, href, another, returnTo, onAnother, onArchive, onDelete });
  const len = clipLength(item.video?.durationSec);
  return (
    <article data-selected={picked} data-view={layout} data-testid="library-card"
      className={clsx("card relative", layout === "list" && "flex flex-row items-stretch", picked && "border-primary ring-2 ring-primary/20")}>
      <div className={clsx("relative overflow-hidden bg-stone-2", layout === "grid" ? "aspect-square rounded-t-[inherit]" : "w-28 shrink-0 rounded-l-[inherit] sm:w-36")}>
        {generating && !item.thumb ? <div className="flex h-full items-center justify-center"><BuildProgress percent={percent ?? item.progress} compact /></div>
          : failedToCreate && !item.thumb ? <div className="flex h-full items-center justify-center px-2 text-center text-xs text-bad-text">{t("content.libraryView.karuselNeSozdalas")}</div>
          : <Thumb src={item.thumb ? `/api/files/${item.thumb}` : item.video?.poster ?? null} format={item.format} />}
        {selecting && canWrite && <label className="absolute left-2 top-2 z-10 flex h-9 w-9 items-center justify-center rounded-full bg-white/90"><input type="checkbox" className="h-5 w-5" checked={picked} disabled={busy} onChange={onPick} aria-label={`${t("content.libraryView.vybratPost")}: ${title}`} /></label>}
        <Link href={href} className="absolute inset-0" aria-label={`${t("content.libraryView.otkryt")}: ${title}`} tabIndex={selecting ? -1 : 0} onClick={(e) => { if (selecting) { e.preventDefault(); if (canWrite) onPick(); } }} />
        {len && <span className="pointer-events-none absolute bottom-2 left-2 rounded-full bg-ink/70 px-2 py-0.5 text-micro font-semibold tabular-nums text-white" aria-label={t("content.libMenu.duration", { len })} data-testid="video-duration">▶ {len}</span>}
        {item.format !== "reel" && item.assetCount > 1 && <span className="pointer-events-none absolute bottom-2 left-2 rounded-full bg-ink/70 px-2 py-0.5 text-micro font-semibold text-white">{t("content.libraryView.slaydov", { n: item.assetCount })}</span>}
      </div>
      {!selecting && <div className="absolute right-2 top-2 z-10"><CardMenu items={menu} title={title} disabled={busy} /></div>}
      <div className="min-w-0 flex-1 space-y-1 p-2.5 text-sm">
        <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted"><span translate="no">{bizName(item.business)}</span><span>·</span><span>{formatLabel(item.format)}</span><span className="ml-auto">{dm.format(new Date(item.at))}</span></span>
        <Link href={href} className="line-clamp-2 block font-semibold leading-snug hover:underline" translate="no" tabIndex={selecting ? -1 : 0} onClick={(e) => { if (selecting) { e.preventDefault(); if (canWrite) onPick(); } }}>{title}</Link>
        <ExpandableBrief item={item} />
        {tagNames.length > 0 && <ul className="flex flex-wrap gap-1" aria-label={t("content.libraryView.tegi")}>{tagNames.slice(0, 4).map((n) => <li key={n} className="chip bg-stone-2 text-muted" translate="no">{n}</li>)}</ul>}
        {item.insights && <span className="block text-xs text-muted">{t("content.libraryView.ohvat", { reach: item.insights.reach, saves: item.insights.saves })}</span>}
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          <StatusPill tone={statusTone(item.shown)}>{generating && (percent ?? item.progress) !== null ? `${statusLabel(item.shown)} ${percent ?? item.progress}%` : statusLabel(item.shown)}</StatusPill>
          {generating && <Link className="btn-ghost px-2.5 py-1 text-xs" href={href}>{t("content.libraryView.smotretHod")}</Link>}
          {failedToCreate && canWrite && <Link className="btn-ghost px-2.5 py-1 text-xs" href={href}>{t("content.libraryView.povtoritZapros")}</Link>}
          {another && canWrite && <button type="button" className="btn-ghost px-2.5 py-1 text-xs" disabled={busy} onClick={onAnother} data-make-another>{t("content.libraryView.sdelatEschyoOdnuTakuyu")}</button>}
          <span className="ml-auto flex items-center gap-1">
            <button type="button" className={clsx("flex h-8 w-8 items-center justify-center rounded-full text-lg", item.favorite ? "text-warn-text" : "text-muted hover:text-ink")} disabled={busy} aria-pressed={item.favorite}
              aria-label={`${item.favorite ? t("content.libraryView.ubratIzIzbrannogo") : t("content.libraryView.dobavitVIzbrannoe")}: ${title}`} title={item.favorite ? t("content.libraryView.ubratIzIzbrannogo") : t("content.libraryView.dobavitVIzbrannoe")} onClick={onFavorite}>{item.favorite ? "★" : "☆"}</button>
          </span>
        </div>
      </div>
    </article>
  );
}
