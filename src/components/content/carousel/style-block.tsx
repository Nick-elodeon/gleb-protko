"use client";
/**
 * «Стиль этой карусели» (SA carousel-style-block.tsx): under a carousel made in its own look. «Сохранить стиль» keeps the look under a
 * name in «Мои стили»; once saved, «Использовать для следующих каруселей» makes it the look of every next carousel. «Доработать» shows
 * two or three variants of this look (only the asked axes change), drawn on this carousel's own cover: save one as a style or apply it
 * to this carousel as a new version (text and pictures stay). Variants are laid out by the server's layout engine: no AI.
 */
import { useEffect, useId, useState } from "react";
import clsx from "clsx";
import { api, errorMessage } from "@/lib/api-client";
import { t } from "@/i18n";
import { axisLabel } from "./labels";
import type { GalleryView, PreviewKind, PreviewSlide } from "@/lib/content/carousel/gallery";
import type { SlideLayout } from "@/lib/content-core/carousel-layout";
import type { Dna } from "@/lib/content-core/carousel-design/dna/types";
import { SlideArt } from "./slide-art";

const AXES = ["colors", "layout", "photo"] as const;
type Variant = { dna: Dna; slides: Record<PreviewKind, Partial<Record<PreviewSlide, SlideLayout>>> };
type Note = { tone: "ok" | "error"; text: string } | null;

export function StyleBlock({ postId, business, version, coverUrl, canRestyle, onApply }: {
  postId: string; business: "polar" | "homestory"; version: number; coverUrl: string | null; canRestyle: boolean;
  /** Apply a variant as a new version (the workspace runs it and shows its progress). */
  onApply: (dna: Dna) => Promise<boolean>;
}) {
  const [view, setView] = useState<GalleryView | null>(null);
  const [mode, setMode] = useState<"idle" | "naming" | "refine">("idle");
  const [naming, setNaming] = useState<{ dna: Dna; name: string } | null>(null);
  const [busy, setBusy] = useState<"save" | "apply" | "show" | "next" | null>(null);
  const [note, setNote] = useState<Note>(null);
  const [text, setText] = useState("");
  const [chips, setChips] = useState<string[]>([]);
  const [variants, setVariants] = useState<Variant[] | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const scope = useId().replace(/[^a-z0-9]/giu, "");
  const nameId = useId(), changeId = useId();

  const load = async () => { try { setView(await api<GalleryView>(`/api/content/carousel/${postId}/design`)); } catch { setView(null); } };
  useEffect(() => { void load(); }, [postId, version]); // eslint-disable-line react-hooks/exhaustive-deps

  const cur = view?.current;
  if (!view || !cur?.unique || !cur.dna) return null;
  const saved = cur.savedHash ? view.saved.find((s) => s.hash === cur.savedHash) : null;
  const logo = { key: view.brand.logoKey, url: view.brand.logoUrl };
  const savedName = saved?.name || t("content.dg.unnamed");

  const save = async () => {
    if (!naming || busy) return;
    setBusy("save"); setNote(null);
    try {
      const r = await api<{ saved: { hash: string; name: string } }>("/api/content/carousel/design", { method: "POST", body: { business, action: "save", dna: naming.dna, name: naming.name } });
      setNote({ tone: "ok", text: t("content.cs.savedOk", { name: r.saved.name }) }); setNaming(null); setMode(variants ? "refine" : "idle"); await load();
    } catch (e) { setNote({ tone: "error", text: errorMessage(e) }); }
    setBusy(null);
  };
  const useNext = async () => {
    if (!saved || busy) return;
    setBusy("next"); setNote(null);
    try { await api("/api/content/carousel/design", { method: "POST", body: { business, action: "default", choice: saved.key } }); setNote({ tone: "ok", text: t("content.cs.useNextDone") }); await load(); }
    catch (e) { setNote({ tone: "error", text: errorMessage(e) }); }
    setBusy(null);
  };
  const show = async () => {
    setBusy("show"); setNote(null);
    try {
      const r = await api<{ variants: Variant[] }>(`/api/content/carousel/${postId}/design`, { method: "POST", body: { action: "variants", text, chips } });
      setVariants(r.variants); setPicked(null);
      if (!r.variants.length) setNote({ tone: "error", text: t("content.cs.none") });
    } catch (e) { setNote({ tone: "error", text: errorMessage(e) }); }
    setBusy(null);
  };
  const chosen = variants?.find((v) => v.dna.hash === picked);
  const apply = async () => {
    if (!chosen || busy || !canRestyle) return;
    setBusy("apply"); setNote(null);
    const ok = await onApply(chosen.dna);
    setBusy(null);
    if (ok) { setNote({ tone: "ok", text: t("content.cs.applied") }); setVariants(null); setMode("idle"); }
  };
  const startNaming = (dna: Dna) => { setNote(null); setNaming({ dna, name: "" }); setMode("naming"); };

  return (
    <section className="space-y-2 rounded-xl border border-line p-3 text-sm" data-testid="style-block" aria-labelledby={`${scope}-t`}>
      <h3 id={`${scope}-t`} className="font-bold">✦ {t("content.cs.title")}</h3>
      {saved ? <p className="text-ok-text">✓ {t("content.cs.saved", { name: savedName })}</p> : <p className="text-muted">{t("content.cs.lead")}</p>}
      {mode !== "naming" && (
        <div className="flex flex-wrap gap-2">
          {saved
            ? <button type="button" className="btn-ghost px-3 py-1.5 text-xs" disabled={Boolean(busy) || view.auto.key === saved.key} onClick={() => void useNext()}>{view.auto.key === saved.key ? t("content.dg.inUse") : t("content.cs.useNext")}</button>
            : <button type="button" className="btn-ghost px-3 py-1.5 text-xs" disabled={Boolean(busy)} onClick={() => startNaming(cur.dna!)} data-testid="cs-save">{t("content.cs.save")}</button>}
          <button type="button" className="btn-ghost px-3 py-1.5 text-xs" aria-expanded={mode === "refine"} onClick={() => { setNote(null); setMode(mode === "refine" ? "idle" : "refine"); }} data-testid="cs-refine">{mode === "refine" ? t("content.cs.refineClose") : t("content.cs.refine")}</button>
        </div>
      )}
      {!saved && mode === "idle" && !note && <p className="text-xs text-muted">{t("content.cs.note")}</p>}
      {mode === "naming" && naming && (
        <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <label htmlFor={nameId} className="label">{t("content.cs.nameLabel")}</label>
          <input id={nameId} className="input" value={naming.name} maxLength={60} autoFocus placeholder={t("content.cs.namePlaceholder")} onChange={(e) => setNaming({ ...naming, name: e.target.value })} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setNaming(null); setMode(variants ? "refine" : "idle"); } }} />
          <div className="flex gap-2"><button type="submit" className="btn-primary px-3 py-1.5 text-xs" disabled={Boolean(busy)}>{busy === "save" ? t("content.dg.saving") : t("content.dg.renameSave")}</button><button type="button" className="btn-ghost px-3 py-1.5 text-xs" onClick={() => { setNaming(null); setMode(variants ? "refine" : "idle"); }}>{t("content.common.otmena")}</button></div>
        </form>
      )}
      {mode === "refine" && (
        <div className="space-y-2">
          <h4 className="text-xs font-bold">{t("content.cs.refineTitle")}</h4>
          <label htmlFor={changeId} className="label">{t("content.cs.changeLabel")}</label>
          <input id={changeId} className="input" value={text} maxLength={120} placeholder={t("content.cs.changePlaceholder")} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void show(); } }} />
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("content.cs.chipsLabel")}>
            {AXES.map((a) => <button key={a} type="button" aria-pressed={chips.includes(a)} onClick={() => setChips((c) => (c.includes(a) ? c.filter((x) => x !== a) : [...c, a]))} className={clsx("chip border px-2 py-1 text-xs", chips.includes(a) ? "border-primary bg-primary/10 text-primary" : "border-line bg-white")}>{axisLabel(a)}</button>)}
          </div>
          <button type="button" className="btn-ghost px-3 py-1.5 text-xs" disabled={busy === "show"} onClick={() => void show()}>{busy === "show" ? t("content.dg.saving") : t("content.cs.show")}</button>
          {variants && variants.length > 0 && (
            <>
              <p className="text-xs text-muted">{t("content.cs.pickHint")}</p>
              <ul className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={t("content.cs.variantsTitle")}>
                <li><div className="rounded-lg border border-dashed border-line p-1"><SlideArt layout={view.unique.slides.P.cover} photo scope={`${scope}c`} logo={logo} photoUrl={coverUrl} /><span className="text-xs">{t("content.cs.current")}</span></div></li>
                {variants.map((v, k) => (
                  <li key={v.dna.hash}>
                    <button type="button" role="radio" aria-checked={picked === v.dna.hash} onClick={() => setPicked(v.dna.hash)} className={clsx("w-full rounded-lg border p-1 text-left", picked === v.dna.hash ? "border-primary ring-2 ring-primary/40" : "border-line")}>
                      <SlideArt layout={v.slides.P.cover} photo scope={`${scope}v${k}`} logo={logo} photoUrl={coverUrl} /><span className="text-xs">{t("content.cs.variant", { n: k + 1 })}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {chosen && (
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="btn-ghost px-3 py-1.5 text-xs" disabled={Boolean(busy)} onClick={() => startNaming(chosen.dna)}>{t("content.cs.saveVariant")}</button>
                  <button type="button" className="btn-primary px-3 py-1.5 text-xs" disabled={!canRestyle || Boolean(busy)} onClick={() => void apply()} data-testid="cs-apply">{busy === "apply" ? t("content.cs.applying") : t("content.cs.apply")}</button>
                  <p className="basis-full text-xs text-muted">{t("content.cs.applyNote")}</p>
                </div>
              )}
            </>
          )}
        </div>
      )}
      {note && <p role={note.tone === "error" ? "alert" : "status"} className={clsx("text-xs font-semibold", note.tone === "error" ? "text-bad-text" : "text-ok-text")}>{note.text}</p>}
    </section>
  );
}
