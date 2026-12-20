"use client";
import { useState } from "react";
import { t } from "@/i18n";
import clsx from "clsx";
import { toProject, type MontageDoc } from "@/lib/video-editor/doc";
import { MONTAGE_KITS, applyKit, type KitId } from "@/lib/video-editor/templates";
import { GROUP_PRESETS, groupWords } from "@/lib/montage/grouping";
import { FRAME_FORMATS, type FrameFormat } from "@/lib/montage/frame";
import { applyStyleTweak } from "@/lib/montage/style-tweak";
import { setCardLook, setCaptionBox } from "@/lib/video-editor/engine";
import { BUNDLED_FONTS, primaryFamily } from "@/lib/content/editor/fonts-catalog";
import { FontPicker } from "@/components/ui/font-picker";
import { FONT_GROUPS, plaqueFontOptions } from "@/lib/video-editor/plaques";
import { withAccent } from "@/lib/montage/styles";
import { groupIdOf, saveStyle } from "@/lib/video-editor/saved-styles";
import type { Ed } from "./ed";
import { useRouter } from "next/navigation";
import { useBrandCard } from "@/components/content/brand-style-card";
import { brandStyleChanges } from "@/lib/content/brand-card";

const FORMAT_LABEL: Record<FrameFormat, string> = { reel: "Reels 9:16", portrait: "Для ленты, 4:5", square: "Квадрат 1:1", source: "Как в файле" };
const GROUP_LABEL: Record<string, string> = { word: "По одному слову", count2: "По 2 слова", count3: "По 3 слова", phrase: "Фразы", pause: "По паузам", sentence: "Предложениями" };

/** `#rgb`, `#rrggbbaa`, `rgb(…)` → `#rrggbb` for the colour input (SA toHex). */
const toHex = (c: string) => {
  const v = c.trim();
  if (/^#[0-9a-f]{6}$/i.test(v)) return v;
  if (/^#[0-9a-f]{3}$/i.test(v)) return "#" + [...v.slice(1)].map((x) => x + x).join("");
  if (/^#[0-9a-f]{8}$/i.test(v)) return v.slice(0, 7);
  const m = v.match(/rgba?\(\s*(\d+)\D+(\d+)\D+(\d+)/i);
  return m ? "#" + m.slice(1, 4).map((n) => Math.min(255, +n).toString(16).padStart(2, "0")).join("") : "#000000";
};

/** SA «Сохранить как стиль»: accent, look and grouping under a name, offered on the start screen of this business («Мои стили»). */
function SaveAsStyle({ ed }: { ed: Ed }) {
  const [name, setName] = useState<string | null>(null);
  const { proj } = ed;
  if (name === null) return <button type="button" className="btn-ghost mt-3 min-h-[40px]" onClick={() => setName(t("montage.style.nameDefault", { name: ed.brandStyle.label }))} data-testid="save-style">{t("montage.style.save")}</button>;
  return (
    <form className="mt-3 flex flex-wrap items-center gap-2" onSubmit={(e) => {
      e.preventDefault();
      const n = name.trim();
      if (!n) return;
      saveStyle({ name: n.slice(0, 60), business: ed.project.business, accent: proj.style.palette.accent, look: proj.style.defaultLook, group: groupIdOf(proj.style) });
      setName(null); ed.say(t("montage.style.saved", { name: n }), "ok");
    }}>
      <input className="input !w-auto min-w-[200px] flex-1" value={name} onChange={(e) => setName(e.target.value)} aria-label={t("montage.style.nameAria")} autoFocus maxLength={60} />
      <button type="submit" className="btn-primary min-h-[40px]">{t("montage.style.saveGo")}</button>
      <button type="button" className="btn-quiet min-h-[40px]" onClick={() => setName(null)}>{t("montage.style.cancel")}</button>
    </form>
  );
}

export function CaptionsPanel({ ed }: { ed: Ed }) {
  const { proj } = ed;
  const router = useRouter();
  const [review, setReview] = useState(false);
  const card = useBrandCard({ businessName: () => ed.project.businessName, videoUrl: ed.sourceUrl ?? null, sample: proj.words.slice(0, 6).map((w) => w.text).join(" "), onSaved: () => router.refresh(), compact: true });
  const changes = brandStyleChanges({ style: proj.style, frame: proj.frame }, ed.brandStyle);
  const chgLabel = (k: string) => (k === "font" ? t("content.brandCard.chg.font") : k === "accent" ? t("content.brandCard.chg.accent") : k === "look" ? t("content.brandCard.chg.look") : k === "group" ? t("content.brandCard.chg.group") : k === "frame" ? t("content.brandCard.chg.frame") : t("content.brandCard.chg.plaque"));
  const changeText = (k: string, v: string) => (k === "group" ? (GROUP_LABEL[v] ?? v) : k === "frame" ? (FORMAT_LABEL[v as FrameFormat] ?? v) : v);
  const set = (fn: (p: ReturnType<typeof toProject>) => ReturnType<typeof toProject>) => ed.setProj((p) => fn(toProject(p)) as MontageDoc);
  const frame = proj.frame ?? { format: "source" as const, fit: "cover" as const, pan: 0.5 };
  const currentGroup = Object.entries(GROUP_PRESETS).find(([, g]) => JSON.stringify(g) === JSON.stringify(proj.style.group))?.[0] ?? "phrase";
  return (
    <div className="space-y-4" data-testid="captions-panel">
      <section className="card p-3">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="h2 flex-1">Комплекты монтажа</h3>
          <button type="button" className="btn-ghost min-h-[40px] text-sm" disabled={!ed.canWrite} data-testid="apply-brand-style" aria-expanded={review}
            title={ed.canWrite ? ed.brandStyle.label : t("content.brandCard.readOnlyVideo")} onClick={() => setReview((v) => !v)}>
            {t("content.brandCard.applyBrand")}
          </button>
        </div>
        <p className="text-xs text-muted" data-testid="brand-style-line">{t("content.brandCard.styleLine", { label: ed.brandStyle.label })}{" "}
          <button type="button" className="font-semibold text-primary underline" onClick={() => card.show(ed.project.business)} data-testid="brand-style-open">{t("content.brandCard.styleOpen")}</button></p>
        {!ed.canWrite && <p className="text-xs text-muted" data-testid="brand-apply-why">{t("content.brandCard.readOnlyVideo")}</p>}
        {review && ed.canWrite && (
          <div className="mt-2 space-y-2 rounded-xl border border-primary/30 bg-primary/5 p-3" role="group" aria-label={t("content.brandCard.whatChanges")} data-testid="brand-apply-review">
            <p className="text-sm font-semibold">{changes.length ? t("content.brandCard.whatChanges") : t("content.brandCard.nothingChanges")}</p>
            {changes.length > 0 && <ul className="space-y-0.5 text-sm" data-testid="brand-apply-changes">{changes.map((c) => <li key={c.key}><span className="text-muted">{chgLabel(c.key)}:</span> {changeText(c.key, c.from)} → <b>{changeText(c.key, c.to)}</b></li>)}</ul>}
            <p className="text-xs text-muted">{t("content.brandCard.keepsText")}</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-primary min-h-[40px]" data-testid="brand-apply-go"
                onClick={() => { set((p) => ({ ...p, style: ed.brandStyle.style, frame: ed.brandStyle.frame, cards: p.words.length ? groupWords(p.words, ed.brandStyle.style.group) : p.cards })); ed.say(t("content.brandCard.applied", { label: ed.brandStyle.label }), "ok"); setReview(false); }}>{t("content.brandCard.applyGo")}</button>
              <button type="button" className="btn-ghost min-h-[40px]" onClick={() => card.show(ed.project.business)}>{t("content.brandCard.styleOpenShort")}</button>
              <button type="button" className="btn-quiet min-h-[40px]" onClick={() => setReview(false)}>{t("content.brandCard.resetNo")}</button>
            </div>
          </div>
        )}
        {card.element}
        <p className="text-xs text-muted">Вид титров и разбивка на карточки одним нажатием. Цвета и шрифт берутся из бренда «{ed.project.businessName}».</p>
        <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {(Object.keys(MONTAGE_KITS) as KitId[]).map((k) => (
            <button key={k} type="button" disabled={!ed.canWrite || !proj.words.length} onClick={() => set((p) => applyKit(p, k) as ReturnType<typeof toProject>)}
              className={clsx("min-h-[56px] rounded-xl border px-3 py-2 text-left text-sm", proj.style.defaultLook === MONTAGE_KITS[k].look ? "border-primary bg-primary/5" : "border-line hover:bg-stone")} data-testid={`kit-${k}`}>
              <div className="font-semibold">{MONTAGE_KITS[k].name}</div><div className="text-xs text-muted">{MONTAGE_KITS[k].hint}</div>
            </button>
          ))}
        </div>
        {/* one «Сделать титры» per screen (09.12): the button and the languages are in the caption list above (or the card over the frame) */}
        {!proj.words.length && <p className="mt-2 text-xs text-muted" data-testid="captions-make-pointer">{t("montage.editor.wp2.kitsNeedWords")}</p>}
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="block"><span className="label">Как делить на карточки</span>
            <select className="input !w-auto" value={currentGroup} disabled={!ed.canWrite || !proj.words.length}
              onChange={(e) => set((p) => { const g = GROUP_PRESETS[e.target.value]; const style = { ...p.style, group: g }; return { ...p, style, cards: groupWords(p.words, g) }; })}>
              {Object.keys(GROUP_PRESETS).map((k) => <option key={k} value={k}>{GROUP_LABEL[k] ?? k}</option>)}
            </select></label>
          <label className="block"><span className="label">Вид по умолчанию</span>
            <select className="input !w-auto" value={proj.style.defaultLook} disabled={!ed.canWrite}
              onChange={(e) => set((p) => applyStyleTweak(p, { look: e.target.value as "word" | "phrase" | "karaoke" | "block" }).project)}>
              {Object.values(proj.style.looks).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select></label>
        </div>
      </section>
      <CaptionLook ed={ed} set={set} />
      <section className="card p-3">
        <h3 className="h2">Кадр</h3>
        <div className="mt-2 flex flex-wrap gap-2" role="radiogroup" aria-label="Формат кадра">
          {FRAME_FORMATS.map((f) => (
            <button key={f} type="button" role="radio" aria-checked={frame.format === f} disabled={!ed.canWrite} data-testid={`frame-${f}`}
              onClick={() => set((p) => ({ ...p, frame: { ...frame, format: f } }))}
              className={clsx("min-h-[44px] rounded-lg border px-3 text-sm font-semibold", frame.format === f ? "border-primary bg-primary/5" : "border-line hover:bg-stone")}>{FORMAT_LABEL[f]}</button>
          ))}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-4">
          <label className="flex min-h-[44px] items-center gap-2 text-sm"><input type="checkbox" className="h-5 w-5" checked={frame.fit === "blur"} disabled={!ed.canWrite} onChange={(e) => set((p) => ({ ...p, frame: { ...frame, fit: e.target.checked ? "blur" : "cover" } }))} /> Показывать кадр целиком, а края закрыть размытым фоном</label>
          <label className="flex min-h-[44px] items-center gap-2 text-sm">Сдвиг кадра
            <input type="range" min={0} max={1} step={0.02} value={frame.pan} disabled={!ed.canWrite || frame.fit === "blur"} aria-label="Сдвиг обрезки" onChange={(e) => set((p) => ({ ...p, frame: { ...frame, pan: Number(e.target.value) } }))} /></label>
        </div>
        <p className="mt-1 text-xs text-muted">Для Reels текст остаётся в безопасной зоне: кнопки Instagram его не закроют.</p>
      </section>
    </div>
  );
}

/** Look of the captions: font, size, height, punctuation and the look of the caption under the playhead. */
function CaptionLook({ ed, set }: { ed: Ed; set: (fn: (p: ReturnType<typeof toProject>) => ReturnType<typeof toProject>) => void }) {
  const { proj } = ed;
  const look = proj.style.looks[proj.style.defaultLook];
  const family = primaryFamily(proj.style.fontFamily) ?? "";
  const fonts = BUNDLED_FONTS.some((f) => f.family === family) || !family ? plaqueFontOptions() : [{ family, group: "own" }, ...plaqueFontOptions()];
  const card = proj.cards.find((c) => ed.t >= c.start && ed.t < c.end);
  const off = !ed.canWrite || !proj.words.length;
  return (
    <section className="card p-3" data-testid="caption-look">
      <h3 className="h2">Вид титров</h3>
      <p className="text-xs text-muted">Шрифт, размер и высота — для всех титров. Слова цветом — на вкладке «Текст и вырезы».</p>
      <div className="mt-2 flex flex-wrap items-end gap-3">
        <div className="w-[240px] max-w-full">
          <FontPicker label="Шрифт титров" value={family} disabled={!ed.canWrite} testId="caption-font" options={fonts} groups={FONT_GROUPS}
            onChange={(f) => set((p) => ({ ...p, style: { ...p.style, fontFamily: `"${f}", "${primaryFamily(p.style.fontFamily.split(",").slice(1).join(",")) ?? "Manrope"}", sans-serif` } }))} />
        </div>
        <span className="flex items-center gap-1" role="group" aria-label="Размер титров">
          <button type="button" className="btn-ghost min-h-[44px]" disabled={off} onClick={() => set((p) => setCaptionBox(p, { sizeFactor: 0.9 }) as ReturnType<typeof toProject>)} data-testid="caption-smaller">Мельче</button>
          <button type="button" className="btn-ghost min-h-[44px]" disabled={off} onClick={() => set((p) => setCaptionBox(p, { sizeFactor: 1.1 }) as ReturnType<typeof toProject>)} data-testid="caption-bigger">Крупнее</button>
        </span>
        <label className="flex min-h-[44px] items-center gap-2 text-sm">Высота
          <input type="range" min={0.4} max={0.85} step={0.01} value={look?.y ?? 0.66} disabled={off} aria-label="Высота титров"
            onChange={(e) => set((p) => setCaptionBox(p, { y: Number(e.target.value) }) as ReturnType<typeof toProject>)} /></label>
        <label className="flex min-h-[44px] items-center gap-2 text-sm" data-testid="accent-color">{t("montage.style.accent")}
          <input type="color" className="h-9 w-11 cursor-pointer rounded-md border border-field-line bg-white p-0.5" value={toHex(proj.style.palette.accent)} disabled={!ed.canWrite}
            onChange={(e) => { const a = e.target.value; set((p) => ({ ...p, style: withAccent(p.style, a) })); }} /></label>
        <label className="flex min-h-[44px] items-center gap-2 text-sm"><input type="checkbox" className="h-5 w-5" checked={!!proj.style.noPunctuation} disabled={!ed.canWrite}
          onChange={(e) => set((p) => ({ ...p, style: { ...p.style, noPunctuation: e.target.checked || undefined } }))} data-testid="no-punct" /> Без знаков препинания</label>
      </div>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <label className="block"><span className="label">Этот титр{card ? "" : " (поставьте метку на титр)"}</span>
          <select className="input !w-auto" value={card?.look ?? ""} disabled={!ed.canWrite || !card} data-testid="card-look"
            onChange={(e) => card && set((p) => setCardLook(p, card.id, e.target.value || undefined) as ReturnType<typeof toProject>)}>
            <option value="">Как по умолчанию</option>
            {Object.values(proj.style.looks).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select></label>
      </div>
      {ed.canWrite && <SaveAsStyle ed={ed} />}
    </section>
  );
}
