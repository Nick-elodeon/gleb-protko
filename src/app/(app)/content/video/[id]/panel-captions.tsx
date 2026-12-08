"use client";
import { useState } from "react";
import { applyCardTexts, applyPlaqueTexts, cardTexts, hasTrack, plaqueSlots, rememberTrack, shownLanguage, speechLanguageOf, switchTrack } from "@/lib/video-editor/caption-text";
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

const FORMAT_LABEL: Record<FrameFormat, string> = { reel: "Reels 9:16", portrait: "Лента 4:5", square: "Квадрат 1:1", source: "Как в файле" };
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
  const set = (fn: (p: ReturnType<typeof toProject>) => ReturnType<typeof toProject>) => ed.setProj((p) => fn(toProject(p)) as MontageDoc);
  const frame = proj.frame ?? { format: "source" as const, fit: "cover" as const, pan: 0.5 };
  const lang = proj.speechLanguage ?? "";
  const currentGroup = Object.entries(GROUP_PRESETS).find(([, g]) => JSON.stringify(g) === JSON.stringify(proj.style.group))?.[0] ?? "phrase";
  return (
    <div className="space-y-4" data-testid="captions-panel">
      <section className="card p-3">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="h2 flex-1">Комплекты монтажа</h3>
          <button type="button" className="btn-ghost min-h-[40px] text-sm" disabled={!ed.canWrite} data-testid="apply-brand-style"
            title={ed.brandStyle.label}
            onClick={() => { set((p) => ({ ...p, style: ed.brandStyle.style, frame: ed.brandStyle.frame, cards: p.words.length ? groupWords(p.words, ed.brandStyle.style.group) : p.cards })); ed.say(`Применён стиль бренда: ${ed.brandStyle.label}`, "ok"); }}>
            Применить стиль бренда
          </button>
        </div>
        <p className="text-xs text-muted">Вид титров и разбивка на карточки одним нажатием. Цвета и шрифт берутся из бренда «{ed.project.businessName}».</p>
        <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {(Object.keys(MONTAGE_KITS) as KitId[]).map((k) => (
            <button key={k} type="button" disabled={!ed.canWrite || !proj.words.length} onClick={() => set((p) => applyKit(p, k) as ReturnType<typeof toProject>)}
              className={clsx("min-h-[56px] rounded-xl border px-3 py-2 text-left text-sm", proj.style.defaultLook === MONTAGE_KITS[k].look ? "border-primary bg-primary/5" : "border-line hover:bg-stone")} data-testid={`kit-${k}`}>
              <div className="font-semibold">{MONTAGE_KITS[k].name}</div><div className="text-xs text-muted">{MONTAGE_KITS[k].hint}</div>
            </button>
          ))}
        </div>
        {!proj.words.length && <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted">
          <span className="flex-1">{t("montage.list.makeHint")}</span>
          {ed.canWrite && <button type="button" className="btn-primary min-h-[40px]" disabled={ed.asr.busy || !ed.file} onClick={ed.makeCaptions} data-testid="captions-make-here">{t("montage.list.make")}</button>}
        </div>}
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
          <label className="block"><span className="label">Язык речи</span>
            <select className="input !w-auto" value={lang} disabled={!ed.canWrite} onChange={(e) => set((p) => ({ ...p, speechLanguage: (e.target.value || undefined) as "lv" | "ru" | "en" | undefined }))} data-testid="speech-lang">
              <option value="">не выбран</option><option value="lv">Latviešu</option><option value="ru">Русский</option><option value="en">English</option>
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
      <TranslateCaptions ed={ed} />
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

/**
 * «Титры на другом языке»: the same cards, times and montage; only the words on screen change. The pressed button is the
 * language the words on screen are really in (not only the stored mark), so a wrongly marked montage can still be switched.
 * Every switch is saved as a version at once.
 */
function TranslateCaptions({ ed }: { ed: Ed }) {
  const [busy, setBusy] = useState<string | null>(null);
  const { proj } = ed;
  if (!proj.cards.length) return null;
  const polar = ed.project.business === "polar";
  const consent = true;
  const shown = shownLanguage(proj as never);
  const declared = proj.captionLanguage ?? proj.speechLanguage ?? null;
  const speech = speechLanguageOf(proj as never);
  const apply = async (raw: MontageDoc, text: string) => {
    // a wrong speech mark (the caption language taken for the speech) is corrected from the spoken words
    const next = speech && raw.speechLanguage !== speech ? { ...raw, speechLanguage: speech } : raw;
    ed.replaceDoc(next);
    const v = await ed.save({ doc: next, note: `${t("montage.captions.title")}: ${(next.captionLanguage ?? "").toUpperCase()}` });
    if (v !== null) ed.say(text, "ok");
  };
  const go = async (lang: "lv" | "ru" | "en") => {
    if (lang === shown) return;
    // a stored track (or the speech itself): one press, no AI
    const stored = switchTrack(proj as never, lang) as MontageDoc | null;
    if (stored) { await apply(stored, t("montage.captions.switched")); return; }
    setBusy(lang);
    try {
      const doc = proj as MontageDoc;
      const cards = cardTexts(doc), pl = plaqueSlots(doc as { anims?: unknown });
      const r = await fetch(`/api/video/projects/${ed.project.id}/translate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ lang, lines: cards, extra: pl.texts, consent: polar && consent }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? t("montage.captions.failed"));
      // the words on screen now are stored under their real language first, then the translation under its own
      const before = { ...doc, captionLanguage: shown ?? doc.captionLanguage } as MontageDoc;
      const next = rememberTrack(applyPlaqueTexts(applyCardTexts(rememberTrack(before as never) as MontageDoc, j.lines as string[], lang), pl.slots, (j.extra ?? []) as string[]) as never) as MontageDoc;
      await apply(next, t("montage.captions.translated"));
    } catch (e) { ed.say((e as Error).message, "bad"); } finally { setBusy(null); }
  };
  return (
    <div className="mb-3 rounded-xl border border-line p-3" data-testid="caption-language">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold">{t("montage.captions.title")}</span>
        {(["lv", "ru", "en"] as const).map((l) => {
          const ready = hasTrack(proj as never, l) || (l === speech && proj.words.some((w) => w.raw));
          return (
            <button key={l} type="button" aria-pressed={shown === l} data-testid={`caption-lang-${l}`} className={clsx("min-h-[36px] rounded-lg px-3 text-sm", shown === l ? "bg-ink text-white" : "btn-ghost")}
              disabled={!ed.canWrite || !!busy || (!consent && !ready)} onClick={() => void go(l)}>
              {busy === l ? t("montage.captions.translating") : l.toUpperCase()}{shown !== l && ready ? " ✓" : ""}
            </button>
          );
        })}
      </div>
      {false && polar && !proj.speechConsent && (
        <label className="mt-2 flex items-start gap-2 text-sm" data-testid="polar-consent-editor">
          <input type="checkbox" className="mt-0.5 h-4 w-4" disabled={!ed.canWrite} checked={false}
            onChange={(e) => { if (e.target.checked) ed.setProj((p) => ({ ...p, speechConsent: { at: new Date().toISOString() } })); }} />
          <span>{t("montage.fromMat.polarConsent")}</span>
        </label>
      )}
      <p className="mt-1 text-xs text-muted">{!consent ? t("montage.captions.polarNeedConsent") : t("montage.captions.hint", { speech: (speech ?? "—").toUpperCase() })}</p>
      {declared && shown && declared !== shown && <p className="mt-1 text-xs text-warn-text" role="status">{t("montage.captions.mismatch", { declared: declared.toUpperCase(), seen: shown.toUpperCase() })}</p>}
    </div>
  );
}
