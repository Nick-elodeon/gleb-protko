"use client";
/**
 * «Дизайн» window (SA carousel-template-gallery.tsx + carousel-unique-hero.tsx + use-unique-design.ts): a centred panel on a desktop,
 * a bottom sheet on a phone. «Уникальный» first (a live three-slide sample: cover, middle, closing), the style description with
 * suggestion chips, «Мои стили» (choose, rename, delete), then one live preview per ready look («Стиль бренда» and the templates).
 * «С фото / Без фото» switches every preview. Previews are the real layouts drawn in the browser: no AI, no pictures are made.
 * Arrows move between tiles, Escape closes, focus returns to the button that opened it.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import clsx from "clsx";
import { api, errorMessage } from "@/lib/api-client";
import { Dialog, ModalSheet } from "@/components/ui/dialog";
import { t } from "@/i18n";
import { templateLabel, suitLabel, chipWords } from "./labels";
import type { GalleryView, GalleryLook, PreviewKind } from "@/lib/content/carousel/gallery";
import { SlideArt } from "./slide-art";

export type DesignKey = string;
const STYLE_MAX = 200;
const NAME_MAX = 60;

/** SA rovingIndex: arrows and Home/End move the choice inside one radio group. */
export function rovingIndex(key: string, current: number, length: number): number | null {
  if (length < 1) return null;
  if (key === "ArrowRight" || key === "ArrowDown") return (current + 1) % length;
  if (key === "ArrowLeft" || key === "ArrowUp") return (current - 1 + length) % length;
  if (key === "Home") return 0;
  if (key === "End") return length - 1;
  return null;
}
const clean = (text: string) => text.replace(/[\u0000-\u001f\u007f]+/gu, " ").replace(/\s+/gu, " ").trim();
/** SA toggleChip: a chip word added to the description (or taken out again). */
export function toggleChip(text: string, chip: string): string {
  const parts = clean(text).split(/\s*,\s*/u).filter(Boolean);
  const i = parts.findIndex((p) => p.toLowerCase() === chip.toLowerCase());
  if (i >= 0) { parts.splice(i, 1); return parts.join(", "); }
  return [...parts, chip].join(", ").slice(0, STYLE_MAX);
}
const chipActive = (text: string, chip: string) => clean(text).split(/\s*,\s*/u).some((p) => p.toLowerCase() === chip.toLowerCase());

/** Name of a look for the pill and the footer. */
export function lookName(key: string, view: Pick<GalleryView, "saved"> | null): string {
  if (key === "unique") return t("content.dg.uniqueName");
  if (key === "style") return t("content.dg.styleName");
  if (key.startsWith("saved:")) return view?.saved.find((s) => s.key === key)?.name || t("content.dg.unnamed");
  return templateLabel(key);
}

/** Phone: a bottom sheet; desktop: a centred panel (SA dg-sheet). */
function useNarrow() {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 639px)");
    const on = () => setNarrow(mq.matches);
    on(); mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return narrow;
}

type Props = {
  open: boolean; onClose: () => void;
  business: "polar" | "homestory";
  /** With a post: the gallery of that carousel (its cover text, format and look); otherwise the studio's (sample text, chosen format). */
  postId?: string; format?: string; request?: string;
  value: DesignKey;
  /** Studio: remember the choice. Carousel: apply it as a new version (the caller redraws the slides). */
  onPick: (key: DesignKey, opts?: { name?: string }) => void;
  /** «Применить» instead of «Готово» (a carousel: the choice redraws every slide). */
  apply?: boolean; busy?: boolean;
};

export function DesignGallery({ open, onClose, business, postId, format, request, value, onPick, apply, busy }: Props) {
  const narrow = useNarrow();
  const [view, setView] = useState<GalleryView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [kind, setKind] = useState<PreviewKind>("P");
  const [sel, setSel] = useState<DesignKey>(value);
  const [text, setText] = useState<string | null>(null);
  const [acting, setActing] = useState<string | null>(null);
  const [note, setNote] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const radios = useRef<Array<HTMLButtonElement | null>>([]);
  const scope = useId().replace(/[^a-z0-9]/giu, "");

  const url = postId ? `/api/content/carousel/${postId}/design` : `/api/content/carousel/design?business=${business}&format=${encodeURIComponent(format ?? "4:5")}&request=${encodeURIComponent((request ?? "").slice(0, 300))}`;
  const load = useCallback(async () => {
    try { setErr(null); setView(await api<GalleryView>(url)); } catch (e) { setErr(errorMessage(e)); }
  }, [url]);
  useEffect(() => { if (open) { setSel(value); setNote(null); void load(); } }, [open, load, value]);

  const tiles = useMemo(() => view ? ["unique", ...view.saved.map((s) => s.key), "style", ...view.templates.map((x) => x.key)] : ["unique"], [view]);
  const index = Math.max(0, tiles.indexOf(sel));
  useEffect(() => { if (open && view) requestAnimationFrame(() => radios.current[index]?.focus()); }, [open, view]); // eslint-disable-line react-hooks/exhaustive-deps

  const post = async (body: Record<string, unknown>, ok: string) => {
    if (acting) return false;
    setActing(String(body.action)); setNote(null);
    try { await api("/api/content/carousel/design", { method: "POST", body: { business, ...body } }); setNote({ tone: "ok", text: ok }); await load(); return true; }
    catch (e) { setNote({ tone: "error", text: errorMessage(e) }); return false; }
    finally { setActing(null); }
  };

  const onTileKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const next = rovingIndex(e.key, i, tiles.length);
    if (next === null) return;
    e.preventDefault(); setSel(tiles[next]!); radios.current[next]?.focus();
  };
  const logo = view ? { key: view.brand.logoKey, url: view.brand.logoUrl } : undefined;
  const styleText = text ?? view?.styleText ?? "";
  const savedKey = view?.current?.savedHash ? `saved:${view.current.savedHash}` : null;
  const finish = () => { if (apply && sel === value) { onClose(); return; } onPick(sel, { name: lookName(sel, view) }); if (!apply) onClose(); };

  const tile = (look: GalleryLook, i: number, hint?: string) => {
    const checked = sel === look.key;
    return (
      <button key={look.key} ref={(el) => { radios.current[i] = el; }} type="button" role="radio" aria-checked={checked} tabIndex={checked ? 0 : -1}
        onKeyDown={(e) => onTileKey(e, i)} onClick={() => setSel(look.key)} data-testid={`dg-tile-${look.key}`}
        className={clsx("group relative flex flex-col gap-1.5 rounded-xl border p-1.5 text-left transition", checked ? "border-primary ring-2 ring-primary/40" : "border-line hover:border-ink-3")}>
        <SlideArt layout={look.slides[kind].cover} photo={kind === "P"} scope={`${scope}${i}${kind}`} logo={logo} />
        {checked && <span className="absolute right-2.5 top-2.5 grid h-6 w-6 place-items-center rounded-full bg-primary text-white" aria-hidden>✓</span>}
        <span className="px-1 text-sm font-semibold">{lookName(look.key, view)}{view?.auto.key === look.key && <span className="ml-1.5 rounded-full bg-primary/10 px-1.5 py-0.5 text-micro font-bold text-primary">{t("content.dg.forNext")}</span>}</span>
        {hint && <span className="px-1 pb-1 text-xs text-muted">{hint}</span>}
      </button>
    );
  };

  const body = (
    <div className="space-y-5" data-testid="design-gallery">
      <p className="text-sm text-muted">{t("content.dg.hint")}</p>
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-xl border border-line bg-stone-2 p-1" role="radiogroup" aria-label={t("content.dg.kindLabel")}>
          {(["P", "S"] as const).map((k) => (
            <button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => setKind(k)}
              className={clsx("min-h-[40px] rounded-lg px-4 text-sm font-semibold", kind === k ? "bg-white text-ink shadow-sm" : "text-muted")}>{k === "P" ? t("content.dg.withPhoto") : t("content.dg.noPhoto")}</button>
          ))}
        </div>
        {view && <span className="text-xs text-muted">{t("content.dg.formatNote", { format: view.format })}</span>}
      </div>
      {err && <p role="alert" className="text-sm font-semibold text-bad-text">{err} <button type="button" className="font-bold text-primary" onClick={() => void load()}>{t("content.dg.retry")}</button></p>}

      <div role="radiogroup" aria-label={t("content.dg.tiles")} className="space-y-5">
        {/* «Уникальный»: three-slide sample + style description + «Мои стили» */}
        <section className="grid gap-4 rounded-2xl border border-line p-3 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]" aria-labelledby={`${scope}-u`}>
          <button ref={(el) => { radios.current[0] = el; }} type="button" role="radio" aria-checked={sel === "unique"} tabIndex={sel === "unique" ? 0 : -1}
            onKeyDown={(e) => onTileKey(e, 0)} onClick={() => setSel("unique")} data-testid="dg-tile-unique"
            className={clsx("relative flex flex-col gap-2 rounded-xl border p-2 text-left", sel === "unique" ? "border-primary ring-2 ring-primary/40" : "border-line hover:border-ink-3")}>
            <span className="grid grid-cols-3 gap-1.5">
              {(["cover", "middle", "closing"] as const).map((s) => <SlideArt key={s} layout={view?.unique.slides[kind][s]} photo={kind === "P" && s !== "closing"} scope={`${scope}u${s}${kind}`} logo={logo} />)}
            </span>
            {sel === "unique" && <span className="absolute right-3 top-3 grid h-6 w-6 place-items-center rounded-full bg-primary text-white" aria-hidden>✓</span>}
            <span id={`${scope}-u`} className="text-sm font-semibold">{t("content.dg.uniqueName")} <span className="ml-1 rounded-full bg-primary/10 px-1.5 py-0.5 text-micro font-bold text-primary">{t("content.dg.uniqueBadge")}</span></span>
            <span className="text-xs text-muted">{view?.current?.unique && view.current.reroll !== undefined ? t("content.dg.uniqueNow", { n: view.current.reroll + 1 }) : t("content.dg.uniqueSub")}</span>
          </button>
          <div className="space-y-3 text-sm">
            <p className="text-muted">{t("content.dg.uniqueExplain")}</p>
            {postId && <button type="button" className="btn-ghost px-3 py-1.5 text-xs" disabled={busy} onClick={() => { onPick("reroll"); onClose(); }} data-testid="dg-reroll">{t("content.design.reroll")}</button>}
            <div>
              <label className="label" htmlFor={`${scope}-st`}>{t("content.dg.styleLabel")}</label>
              <textarea id={`${scope}-st`} className="input resize-y" rows={2} maxLength={STYLE_MAX} value={styleText} placeholder={t("content.dg.stylePlaceholder")} onChange={(e) => setText(e.target.value.slice(0, STYLE_MAX))} />
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                {chipWords().map((w) => { return <button key={w} type="button" aria-pressed={chipActive(styleText, w)} onClick={() => setText(toggleChip(styleText, w))} className={clsx("chip border px-2 py-1 text-xs", chipActive(styleText, w) ? "border-primary bg-primary/10 text-primary" : "border-line bg-white")}>{w}</button>; })}
                <span className="ml-auto text-xs text-muted tabular-nums">{t("content.dg.count", { used: styleText.length, max: STYLE_MAX })}</span>
              </div>
              <button type="button" className="btn-ghost mt-2 px-3 py-1.5 text-xs" disabled={Boolean(acting) || clean(styleText) === clean(view?.styleText ?? "")}
                onClick={() => void post({ action: "style-text", text: styleText }, t("content.dg.styleSaved")).then((ok) => { if (ok) setText(null); })}>{acting === "style-text" ? t("content.dg.saving") : t("content.dg.styleSave")}</button>
              <p className="mt-1 text-xs text-muted">{t("content.dg.styleFree")}</p>
            </div>
          </div>
          <div className="lg:col-span-2" role="group" aria-label={t("content.dg.myTitle")}>
            <div className="flex items-center justify-between"><h3 className="text-sm font-bold">{t("content.dg.myTitle")}</h3>{view && view.saved.length > 0 && <span className="text-xs text-muted">{t("content.dg.count", { used: view.saved.length, max: view.stylesMax })}</span>}</div>
            {!view || view.saved.length === 0 ? <p className="mt-1 text-xs text-muted">{t("content.dg.myEmpty")}</p> : (
              <>
                <p className="mt-1 text-xs text-muted">{t("content.dg.myHint")}</p>
                <ul className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6">
                  {view.saved.map((s, j) => <SavedTile key={s.key} look={s} index={1 + j} checked={sel === s.key} inUse={view.auto.key === s.key} isThis={savedKey === s.key} kind={kind} scope={scope} logo={logo} busy={Boolean(acting)}
                    register={(el) => { radios.current[1 + j] = el; }} onKey={onTileKey} onSelect={() => setSel(s.key)}
                    onRename={(name) => void post({ action: "rename", hash: s.hash, name }, t("content.dg.renamed"))}
                    onRemove={() => void post({ action: "remove", hash: s.hash }, t("content.dg.removed")).then((ok) => { if (ok && sel === s.key) setSel("unique"); })} />)}
                </ul>
              </>
            )}
          </div>
        </section>

        <section aria-labelledby={`${scope}-r`}>
          <h3 id={`${scope}-r`} className="text-sm font-bold">{t("content.dg.readyTitle")}</h3>
          <p className="text-xs text-muted">{t("content.dg.readyHint")}</p>
          <div className="mt-2 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
            {view ? [view.style, ...view.templates].map((look, j) => tile(look, 1 + view.saved.length + j, suitLabel(look.key)))
              : Array.from({ length: 5 }, (_, j) => <span key={j} className="aspect-[4/5] animate-pulse rounded-xl bg-stone-2" />)}
          </div>
        </section>
      </div>
      {note && <p role={note.tone === "error" ? "alert" : "status"} className={clsx("text-sm font-semibold", note.tone === "error" ? "text-bad-text" : "text-ok-text")}>{note.text}</p>}
    </div>
  );

  const footer = (
    <>
      <span className="mr-auto self-center text-sm" aria-live="polite"><span className="text-muted">{t("content.dg.selected")}:</span> <b>{lookName(sel, view)}</b></span>
      {view && (view as GalleryView & { canSet?: boolean }).canSet && view.auto.key !== sel && sel !== "reroll" && (
        <button type="button" className="btn-ghost" disabled={Boolean(acting) || busy} title={t("content.design.pinHint")}
          onClick={() => void post({ action: "default", choice: sel }, t("content.dg.pinnedNext"))} data-testid="dg-pin">{t("content.dg.useNext")}</button>
      )}
      <button type="button" className="btn-primary" disabled={busy} onClick={finish} data-testid="dg-done">{apply && sel !== value ? t("content.dg.apply") : t("content.dg.done")}</button>
    </>
  );
  if (narrow) return <ModalSheet open={open} onClose={onClose} title={t("content.dg.title")} footer={footer}>{body}</ModalSheet>;
  return <Dialog open={open} onClose={onClose} title={t("content.dg.title")} footer={footer} className="!max-w-6xl">{body}</Dialog>;
}

function SavedTile({ look, index, checked, inUse, isThis, kind, scope, logo, busy, register, onKey, onSelect, onRename, onRemove }: {
  look: GalleryLook & { hash: string }; index: number; checked: boolean; inUse: boolean; isThis: boolean; kind: PreviewKind; scope: string; logo?: { key: string | null; url: string | null }; busy: boolean;
  register: (el: HTMLButtonElement | null) => void; onKey: (e: KeyboardEvent<HTMLButtonElement>, i: number) => void; onSelect: () => void; onRename: (name: string) => void; onRemove: () => void;
}) {
  const [mode, setMode] = useState<"view" | "rename" | "remove">("view");
  const [draft, setDraft] = useState(look.name);
  const name = look.name || t("content.dg.unnamed");
  return (
    <li className={clsx("relative rounded-xl border p-1", checked ? "border-primary ring-2 ring-primary/40" : "border-line")}>
      <button ref={register} type="button" role="radio" aria-checked={checked} tabIndex={checked ? 0 : -1} onKeyDown={(e) => onKey(e, index)} onClick={onSelect}
        aria-label={t("content.dg.pickStyle", { name })} className="block w-full text-left" data-testid={`dg-tile-${look.key}`}>
        <SlideArt layout={look.slides[kind].cover} photo={kind === "P"} scope={`${scope}m${look.hash.slice(0, 6)}${kind}`} logo={logo} />
        <span className="mt-1 block truncate px-0.5 text-xs font-semibold">{name}</span>
        {inUse && <span className="block px-0.5 text-micro text-primary">{t("content.dg.inUse")}</span>}
        {isThis && <span className="block px-0.5 text-micro text-muted">{t("content.dg.isThis")}</span>}
      </button>
      {mode === "view" && (
        <div className="mt-1 flex gap-1">
          <button type="button" className="btn-quiet min-h-[32px] px-2 text-xs" disabled={busy} aria-label={t("content.dg.rename", { name })} onClick={() => { setDraft(look.name); setMode("rename"); }}>✎</button>
          <button type="button" className="btn-quiet min-h-[32px] px-2 text-xs" disabled={busy} aria-label={t("content.dg.remove", { name })} onClick={() => setMode("remove")}>🗑</button>
        </div>
      )}
      {mode === "rename" && (
        <form className="mt-1 space-y-1" onSubmit={(e) => { e.preventDefault(); if (clean(draft)) { onRename(clean(draft).slice(0, NAME_MAX)); setMode("view"); } }}>
          <input aria-label={t("content.dg.renameLabel")} className="input py-1 text-xs" value={draft} maxLength={NAME_MAX} autoFocus onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setMode("view"); } }} />
          <div className="flex gap-1"><button type="submit" className="btn-primary px-2 py-1 text-xs" disabled={!clean(draft)}>{t("content.dg.renameSave")}</button><button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => setMode("view")}>{t("content.common.otmena")}</button></div>
        </form>
      )}
      {mode === "remove" && (
        <div className="mt-1 space-y-1" role="alertdialog" aria-label={t("content.dg.removeAsk", { name })}>
          <p className="text-xs">{t("content.dg.removeAsk", { name })}</p>
          <div className="flex gap-1"><button type="button" className="btn-danger px-2 py-1 text-xs" onClick={() => { onRemove(); setMode("view"); }}>{t("content.dg.removeYes")}</button><button type="button" className="btn-ghost px-2 py-1 text-xs" autoFocus onClick={() => setMode("view")}>{t("content.dg.removeNo")}</button></div>
        </div>
      )}
    </li>
  );
}
