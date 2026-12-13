"use client";
import { useMemo, useState } from "react";
import clsx from "clsx";
import { api, errorMessage } from "@/lib/api-client";
import { cutWords, omitCaptionWords, restoreCut, setCuts, setWordEmphasis, showCaptionWords, withWords } from "@/lib/video-editor/engine";
import { wordsFromPaste } from "@/lib/video-editor/transcript";
import { wavForTranscription } from "@/lib/video-editor/client/media";
import { applySuggestions, buildCleanup, CLEANUP_KIND_LABEL, suggestionSummary, type CleanupSuggestion } from "@/lib/video-editor/cleanup";
import { resolveWordSelection } from "@/lib/montage/transcript-selection";
import { toProject, type MontageDoc } from "@/lib/video-editor/doc";
import { VIDEO_LIMITS } from "@/lib/video-editor/limits";
import type { Ed } from "./ed";
import { clock, newCutId } from "./util";
import { replaceWords, wordsText } from "@/lib/video-editor/word-edit";
import { loadGlossary, recordCorrection, saveGlossary } from "@/lib/montage/glossary";
import { t as tl } from "@/i18n";
import { WordsTextField } from "./timeline-tools";

type Lang = "lv" | "ru" | "en";
const CUT_ERRORS: Record<string, string> = {
  STALE_SELECTION: "Выделение устарело: выберите слова заново.", INVALID_WORD_TIMING: "У выбранных слов неверное время.",
  OVERLAPPING_WORDS: "Выбранные слова пересекаются по времени.", CUT_OVERLAPS_EXISTING: "Это место уже вырезано.", EMPTY_OUTPUT: "Нельзя вырезать всё: в ролике ничего не останется.",
};

export function TranscriptPanel({ ed }: { ed: Ed }) {
  const { proj, mp } = ed;
  const [sel, setSel] = useState<{ a: number; b: number } | null>(null);
  const [fixing, setFixing] = useState<{ a: number; b: number } | null>(null);
  const hasWords = proj.words.length > 0;
  const omitted = useMemo(() => new Set(proj.captionOmittedWordIds ?? []), [proj.captionOmittedWordIds]);
  const cutIds = useMemo(() => new Set((proj.cuts ?? []).flatMap((c) => c.wordIds ?? [])), [proj.cuts]);
  const range = sel ? resolveWordSelection(proj.words, { anchorId: sel.a, focusId: sel.b }) : null;
  const selected = useMemo(() => new Set(range?.ids ?? []), [range]);
  const current = proj.words.find((w) => ed.t >= w.start && ed.t < w.end)?.id;

  if (!hasWords) return <GetTranscript ed={ed} />;

  const pick = (id: number, shift: boolean) => {
    const w = proj.words.find((x) => x.id === id);
    if (w) ed.seekSource(w.start);
    setFixing(null);
    setSel((s) => (shift && s ? { a: s.a, b: id } : { a: id, b: id }));
  };
  const doCut = () => {
    if (!sel) return;
    const r = cutWords(mp, sel.a, sel.b, newCutId());
    if (!r.result.ok) { ed.say(CUT_ERRORS[r.result.reason] ?? "Вырез не получился.", "bad"); return; }
    ed.setProj((p) => ({ ...p, cuts: r.project.cuts }));
    setSel(null);
    ed.say("Вырезано. Вернуть можно в списке вырезов ниже или кнопкой «Отменить».", "ok");
  };
  const extend = (d: 1 | -1) => {
    if (!sel) return;
    const i = proj.words.findIndex((w) => w.id === sel.b);
    const n = proj.words[i + d];
    if (n) setSel({ a: sel.a, b: n.id });
  };
  // «Изменить текст» (owner 13.12): the marked words as one text, rewritten freely; times of unchanged words stay
  const span = range && range.words.length ? { a: proj.words.findIndex((w) => w.id === range.words[0].id), b: proj.words.findIndex((w) => w.id === range.words.at(-1)!.id) } : null;
  const saveText = (a: number, b: number, text: string) => {
    const r = replaceWords(proj, a, b, text);
    if (r.reason === "empty") { ed.say(tl("montage.edtext.emptyRange"), "info"); return; }
    if (r.reason === "too_many") { ed.say(tl("montage.edtext.tooMany"), "bad"); return; }
    setFixing(null); setSel(null);
    if (!r.changed) return;
    ed.setProj((p) => replaceWords(p, a, b, text).doc);
    if (ed.project.business !== "polar" && r.corrections.length) {
      try { let g = loadGlossary(ed.project.business); for (const c of r.corrections) g = recordCorrection(g, c.from, c.to); saveGlossary(ed.project.business, g); } catch { /* storage off */ }
    }
  };

  return (
    <div className="space-y-4" data-testid="transcript-panel">
      <section className="card p-3">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h3 className="h2 flex-1">Расшифровка</h3>
          <span className="text-xs text-muted">{proj.words.length} слов · клик — перейти, Shift+клик — расширить выделение</span>
        </div>
        <div className="max-h-[260px] overflow-y-auto rounded-lg border border-line p-2 leading-8" data-testid="words" role="group" aria-label="Слова ролика">
          {proj.words.map((w) => {
            const isCut = cutIds.has(w.id) || (proj.cuts ?? []).some((c) => w.start < c.end && w.end > c.start);
            return (
              <button key={w.id} type="button" data-word={w.id} onClick={(e) => pick(w.id, e.shiftKey)}
                className={clsx("mr-0.5 inline-block rounded px-1 text-body hover:bg-stone-2", selected.has(w.id) && "bg-primary/20 ring-1 ring-primary/50", current === w.id && !selected.has(w.id) && "bg-warn/20",
                  isCut && "text-muted line-through decoration-bad/70", omitted.has(w.id) && !isCut && "italic text-muted", w.emphasis && !isCut && "font-bold text-primary")}
                title={w.raw && w.raw !== w.text ? `Распознано: ${w.raw}` : undefined}>{w.text}</button>
            );
          })}
        </div>
        {ed.canWrite && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button type="button" className="btn-danger min-h-[44px]" disabled={!sel} onClick={doCut} data-testid="cut-btn">Вырезать выбранное</button>
            <button type="button" className="btn-ghost min-h-[44px]" disabled={!span || span.a < 0 || span.b < span.a} onClick={() => span && setFixing(span)} data-testid="fix-btn">{tl("montage.edtext.rangeEdit")}</button>
            <button type="button" className="btn-ghost min-h-[44px]" disabled={!sel} onClick={() => { if (!range) return; const allOmitted = range.ids.every((i) => omitted.has(i)); ed.setProj((p) => (allOmitted ? showCaptionWords(toProject(p), range.ids) : omitCaptionWords(toProject(p), range.ids)) as MontageDoc); }}>
              {range && range.ids.every((i) => omitted.has(i)) ? "Показать в титрах" : "Скрыть из титров"}
            </button>
            <button type="button" className="btn-ghost min-h-[44px]" disabled={!sel} data-testid="emphasis-btn"
              onClick={() => { if (!range) return; const allOn = range.words.every((w) => w.emphasis); ed.setProj((p) => setWordEmphasis(toProject(p), range.ids, !allOn) as MontageDoc); }}>
              {range && range.words.every((w) => w.emphasis) ? "Снять цвет со слов" : "Выделить цветом"}
            </button>
            <button type="button" className="btn-quiet min-h-[44px]" disabled={!range} onClick={() => range && ed.playRange(range.words[0].start - 0.2, range.words.at(-1)!.end + 0.2)}>Послушать</button>
            <span className="ml-auto flex gap-1">
              <button type="button" className="btn-quiet min-h-[44px]" disabled={!sel} onClick={() => extend(-1)} aria-label="Выделить на слово меньше">−слово</button>
              <button type="button" className="btn-quiet min-h-[44px]" disabled={!sel} onClick={() => extend(1)} aria-label="Выделить на слово больше">+слово</button>
            </span>
          </div>
        )}
        {fixing && fixing.b < proj.words.length && (
          <div className="mt-2 space-y-1" data-testid="fix-form">
            <WordsTextField value={wordsText(proj.words, fixing.a, fixing.b)} autoFocus label={tl("montage.edtext.rangeLabel")} testId="fix-input" onSave={(text) => saveText(fixing.a, fixing.b, text)} />
            <p className="text-xs text-muted">{tl("montage.edtext.rangeHint")}</p>
            <button type="button" className="btn-quiet min-h-[40px]" onMouseDown={(e) => e.preventDefault()} onClick={() => setFixing(null)}>{tl("montage.edtext.close")}</button>
          </div>
        )}
      </section>

      <CutsList ed={ed} />
      <Cleanup ed={ed} />
      {ed.canWrite && (
        <details className="card p-3">
          <summary className="cursor-pointer text-sm font-semibold">Заменить расшифровку</summary>
          <div className="mt-3"><GetTranscript ed={ed} embedded /></div>
        </details>
      )}
    </div>
  );
}

function CutsList({ ed }: { ed: Ed }) {
  const cuts = ed.proj.cuts ?? [];
  const total = cuts.reduce((n, c) => n + (c.end - c.start), 0);
  return (
    <section className="card p-3" data-testid="cuts">
      <div className="mb-2 flex items-center gap-2"><h3 className="h2 flex-1">Вырезы</h3><span className="text-xs text-muted">{cuts.length ? `${cuts.length} шт. · −${total.toFixed(1)} с` : "нет"}</span></div>
      {cuts.length === 0 ? <p className="text-sm text-muted">Выделите слова и нажмите «Вырезать». Исходный файл не меняется, вырез можно вернуть.</p> : (
        <ul className="divide-y divide-line">
          {[...cuts].sort((a, b) => a.start - b.start).map((c) => (
            <li key={c.id ?? c.start} className="flex flex-wrap items-center gap-2 py-2 text-sm">
              <button type="button" className="tabular-nums text-primary underline-offset-2 hover:underline" onClick={() => ed.seekSource(Math.max(0, c.start - 0.5))}>{clock(c.start)}–{clock(c.end)}</button>
              <span className="chip bg-stone-2 text-muted">{c.origin === "rule" ? "по правилу" : c.origin === "ai" ? "ИИ" : "вручную"}</span>
              <span className="min-w-0 flex-1 truncate text-xs text-muted" title={c.reason}>{c.reason}</span>
              <button type="button" className="btn-quiet min-h-[40px]" onClick={() => ed.playRange(Math.max(0, c.start - 0.6), Math.min(ed.proj.duration, c.end + 0.6))}>Послушать</button>
              {ed.canWrite && <button type="button" className="btn-ghost min-h-[40px]" data-testid="restore-cut" onClick={() => ed.setProj((p) => restoreCut(toProject(p), c.id ?? "") as MontageDoc)}>Вернуть</button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Cleanup({ ed }: { ed: Ed }) {
  const [list, setList] = useState<CleanupSuggestion[] | null>(null);
  const [pick, setPick] = useState<Set<string>>(new Set());
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const lang = ed.proj.speechLanguage;
  const run = () => {
    const found = buildCleanup({ words: ed.proj.words, duration: ed.proj.duration, language: lang, cuts: ed.proj.cuts, quiet: ed.analysis?.quiet, windows: ed.analysis?.windows, dismissed });
    setList(found); setPick(new Set());
  };
  const sum = list ? suggestionSummary(list) : null;
  const apply = () => {
    if (!list) return;
    const chosen = list.filter((s) => pick.has(s.id));
    const r = applySuggestions(ed.proj.cuts ?? [], chosen, ed.proj.duration, newCutId);
    if (!r.ok) { ed.say(r.reason === "EMPTY_OUTPUT" ? "Нельзя вырезать всё: в ролике ничего не останется." : "Эти вырезы не подходят.", "bad"); return; }
    ed.setProj((p) => setCuts(toProject(p), r.cuts) as MontageDoc);
    setList(list.filter((s) => !pick.has(s.id))); setPick(new Set());
    ed.say(`Вырезано: ${chosen.length}. Каждый вырез виден в списке выше и возвращается кнопкой.`, "ok");
  };
  return (
    <section className="card p-3" data-testid="cleanup">
      <div className="mb-1 flex flex-wrap items-center gap-2"><h3 className="h2 flex-1">Очистка: запинки, повторы, паузы, вдохи</h3>
        <button type="button" className="btn-ghost min-h-[44px]" onClick={run} disabled={!ed.canWrite} data-testid="cleanup-run">Найти</button></div>
      <p className="text-xs text-muted">Правила работают прямо в браузере, ничего не отправляется. Они только предлагают — вы решаете, что вырезать, и каждое предложение можно прослушать. {!lang && "Выберите язык речи (вкладка «Титры и кадр»), чтобы искать запинки."} {ed.audioState === "working" && "Звук ещё анализируется — паузы и вдохи появятся после."}</p>
      {list && (list.length === 0 ? <p className="mt-2 text-sm text-ok-text">Ничего подозрительного не найдено.</p> : (
        <>
          <p className="mt-2 text-xs text-muted">Найдено {sum!.total}: запинок {sum!.counts.filler}, повторов {sum!.counts.repeat}, пауз {sum!.counts.pause}, вдохов {sum!.counts.breath} · около {sum!.seconds} с</p>
          <ul className="mt-1 divide-y divide-line">
            {list.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                <label className="flex min-h-[44px] flex-1 items-center gap-2">
                  <input type="checkbox" className="h-5 w-5" checked={pick.has(s.id)} onChange={(e) => setPick((p) => { const n = new Set(p); if (e.target.checked) n.add(s.id); else n.delete(s.id); return n; })} />
                  <span className="chip bg-stone-2 text-ink">{CLEANUP_KIND_LABEL[s.kind]}</span>
                  <span className="tabular-nums text-muted">{clock(s.start)}</span><span className="font-semibold">{s.label}</span>
                </label>
                <span className="basis-full text-xs text-muted sm:basis-auto sm:max-w-[40%]">{s.reason}</span>
                <button type="button" className="btn-quiet min-h-[40px]" onClick={() => ed.playRange(Math.max(0, s.start - 0.6), Math.min(ed.proj.duration, s.end + 0.6))}>Послушать</button>
                <button type="button" className="btn-quiet min-h-[40px]" onClick={() => { setDismissed((d) => new Set(d).add(s.id)); setList((l) => l && l.filter((x) => x.id !== s.id)); }}>Не нужно</button>
              </li>
            ))}
          </ul>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className="btn-ghost min-h-[44px]" onClick={() => setPick(new Set(list.map((s) => s.id)))}>Выбрать все</button>
            <button type="button" className="btn-danger min-h-[44px]" disabled={!pick.size || !ed.canWrite} onClick={apply} data-testid="cleanup-apply">Вырезать выбранные ({pick.size})</button>
          </div>
        </>
      ))}
    </section>
  );
}

/** Transcript source: Gemini through the gateway (explicit consent) or the person's own text. */
function GetTranscript({ ed, embedded }: { ed: Ed; embedded?: boolean }) {
  const [lang, setLang] = useState<Lang | "">(ed.proj.speechLanguage ?? "");
  const consent = true;
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<"" | "ai" | "paste">("");
  const [note, setNote] = useState("");
  const spans = ed.analysis?.spans ?? [];

  const adopt = (words: ReturnType<typeof wordsFromPaste>, source: "ai" | "paste") => {
    if (!lang) return;
    if (!words.length) { ed.say("В тексте нет слов.", "bad"); return; }
    ed.setProj((p) => withWords(toProject(p), words, lang) as MontageDoc);
    ed.say(source === "ai" ? "Расшифровка готова. Время слов подогнано под ваш звук — проверьте, послушайте и поправьте титры." : "Текст разложен по звуку. Проверьте и поправьте титры.", "ok");
  };
  const ai = async () => {
    if (!lang || !ed.audio) return;
    setBusy("ai"); setNote("");
    try {
      const wav = wavForTranscription(ed.audio);
      if (wav.size > VIDEO_LIMITS.maxAudioBytes) { setNote("Звук слишком длинный для расшифровки."); return; }
      const fd = new FormData();
      fd.set("audio", new File([wav], "audio.wav", { type: "audio/wav" })); fd.set("seconds", String(ed.audio.seconds)); fd.set("language", lang); fd.set("consent", "1");
      const r = await api<{ mode: "ai"; text: string } | { mode: "manual"; text: string }>(`/api/video/projects/${ed.projectId}/transcribe`, { method: "POST", body: fd });
      if (r.mode === "ai") adopt(wordsFromPaste(r.text, ed.proj.duration, spans), "ai");
      else setNote(r.text);
    } catch (e) { setNote(errorMessage(e)); } finally { setBusy(""); }
  };
  const canAi = ed.ai.transcription && ed.canWrite && !!ed.audio && !!lang && consent;
  return (
    <section className={clsx(!embedded && "card p-4", "space-y-4")} data-testid="get-transcript">
      {!embedded && <div><h3 className="h2">Сначала нужен текст ролика</h3><p className="mt-1 text-sm text-muted">Плеер уже работает. Текст нужен для титров и вырезов. Выберите способ.</p></div>}
      <label className="block max-w-xs"><span className="label">Язык речи</span>
        <select className="input" value={lang} onChange={(e) => setLang(e.target.value as Lang)} data-testid="lang-select" disabled={!ed.canWrite}>
          <option value="">Выберите язык</option><option value="lv">Latviešu</option><option value="ru">Русский</option><option value="en">English</option>
        </select></label>
      <div className="rounded-xl border border-line p-3">
        <h4 className="text-sm font-semibold">Есть текст ролика? Вставьте его</h4>
        <p className="text-xs text-muted">Обычный текст или субтитры SRT/VTT. ИИ не нужен, ничего не отправляется.</p>
        <textarea className="input mt-2 min-h-[110px]" value={text} onChange={(e) => setText(e.target.value)} placeholder="Вставьте сюда текст, который звучит в ролике" aria-label="Текст ролика" data-testid="paste-text" disabled={!ed.canWrite} />
        <button type="button" className="btn-primary mt-2 min-h-[44px]" disabled={!ed.canWrite || !lang || !text.trim() || busy !== ""} onClick={() => { setBusy("paste"); adopt(wordsFromPaste(text, ed.proj.duration, spans), "paste"); setBusy(""); }} data-testid="paste-apply">Расставить по звуку</button>
      </div>
      <div className="rounded-xl border border-line p-3">
        <h4 className="text-sm font-semibold">Распознать речь в браузере</h4>
        <p className="text-xs text-muted">Бесплатно, звук не уходит с устройства. Модель грузится один раз.</p>
        <button type="button" className="btn-primary mt-2 min-h-[44px]" disabled={!ed.canWrite || !ed.audio || !lang || ed.asr.busy || busy !== ""} onClick={() => { if (lang) void ed.recognise(lang); }} data-testid="local-transcribe">{ed.asr.busy ? "Распознаю…" : "Распознать"}</button>
        {ed.asr.error && <p role="alert" className="mt-2 text-sm text-bad-text">{ed.asr.error}</p>}
      </div>
      <div className="rounded-xl border border-line p-3">
        <h4 className="text-sm font-semibold">Расшифровать с помощью ИИ</h4>
        {ed.ai.transcription ? (
          <>
            <p className="text-xs text-muted">Звук ролика (до {VIDEO_LIMITS.maxTotalSeconds} с, без картинки) уйдёт на расшифровку ИИ; запись не хранится. Текст вернётся как обычный текст — проверьте его.</p>
            <button type="button" className="btn-primary mt-2 min-h-[44px]" disabled={!canAi || busy !== ""} onClick={() => void ai()} data-testid="ai-transcribe">{busy === "ai" ? "Расшифровываю…" : "Расшифровать"}</button>
            {!ed.audio && <p className="mt-1 text-xs text-muted">{ed.audioState === "working" ? "Звук ещё читается…" : "У файла нет звука, который можно прочитать."}</p>}
          </>
        ) : <p className="text-xs text-muted">Расшифровка ИИ не подключена. Вставьте текст выше: монтаж работает так же.</p>}
        {note && <p role="alert" className="mt-2 text-sm text-bad-text" data-testid="ai-note">{note}</p>}
      </div>
    </section>
  );
}
