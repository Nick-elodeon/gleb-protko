"use client";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api-client";
import { applyEdl, EdlSchema, type Edl } from "@/lib/video-editor/edl";
import type { Ed } from "./ed";

type Result = { mode: "ai" | "manual"; edl: Edl; issues?: string[]; text?: string; framesSent: number; framesRefused: number };
const FORMATS = { reel: "Reels 9:16", portrait: "Лента 4:5", square: "Квадрат 1:1" } as const;

/** Small JPEG frames of the local file (≈1 per second, ≤ 64, 320 px wide). Nothing leaves the browser until «Смонтировать». */
async function sampleFrames(file: File, duration: number, max = 64): Promise<{ t: number; jpeg: string }[]> {
  const url = URL.createObjectURL(file);
  const v = document.createElement("video");
  v.muted = true; v.preload = "auto"; v.src = url;
  try {
    await new Promise<void>((ok, bad) => { v.onloadeddata = () => ok(); v.onerror = () => bad(new Error("Видео не открылось для кадров.")); });
    const step = Math.max(1, duration / max);
    const c = document.createElement("canvas");
    const k = 320 / Math.max(1, v.videoWidth);
    c.width = 320; c.height = Math.max(2, Math.round(v.videoHeight * k));
    const ctx = c.getContext("2d")!;
    const out: { t: number; jpeg: string }[] = [];
    for (let t = Math.min(0.5, duration / 2); t < duration && out.length < max; t += step) {
      await new Promise<void>((ok) => { v.onseeked = () => ok(); v.currentTime = t; });
      ctx.drawImage(v, 0, 0, c.width, c.height);
      const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, "image/jpeg", 0.62));
      if (!blob) continue;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let bin = ""; for (const b of bytes) bin += String.fromCharCode(b);
      out.push({ t: +t.toFixed(2), jpeg: btoa(bin) });
    }
    return out;
  } finally { URL.revokeObjectURL(url); }
}

/** «ИИ-монтаж»: Claude proposes the cut (EDL) in the brand style; the person edits the draft and applies it to the project. */
export function EdlPanel({ ed }: { ed: Ed }) {
  const [goal, setGoal] = useState("");
  const [format, setFormat] = useState<keyof typeof FORMATS>((ed.proj.frame?.format && ed.proj.frame.format !== "source" ? ed.proj.frame.format : ed.brandStyle.frame.format === "source" ? "reel" : ed.brandStyle.frame.format) as keyof typeof FORMATS);
  const [frames, setFrames] = useState(true);
  const [peopleFree, setPeopleFree] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [res, setRes] = useState<Result | null>(null);
  const [draft, setDraft] = useState<Edl | null>(ed.proj.edl ?? null);
  const [warn, setWarn] = useState<string[]>([]);

  async function run() {
    if (ed.dirty) { const v = await ed.save({ note: "Перед ИИ-монтажом" }); if (!v) return; }
    setBusy("Готовлю кадры…"); setWarn([]);
    try {
      const fr = frames && peopleFree && ed.file ? await sampleFrames(ed.file, ed.proj.duration) : [];
      setBusy(fr.length ? `Монтирую по ${fr.length} кадрам и речи…` : "Монтирую по речи…");
      const r = await api<Result>(`/api/video/projects/${ed.projectId}/edl`, { method: "POST", body: { version: ed.savedVersion, goal, format, frames: fr, peopleFree: Boolean(fr.length) && peopleFree } });
      setRes(r); setDraft(r.edl);
      ed.say(r.mode === "ai" ? "Черновик монтажа готов: проверьте и примените." : (r.text ?? "ИИ недоступен: черновик без ИИ."), r.mode === "ai" ? "ok" : "info");
    } catch (e) { ed.say(errorMessage(e), "bad"); }
    setBusy(null);
  }

  function apply() {
    if (!draft) return;
    const parsed = EdlSchema.safeParse(draft);
    if (!parsed.success) { ed.say(`Черновик не принят: ${parsed.error.issues[0]?.path.join(".")} — ${parsed.error.issues[0]?.message}`, "bad"); return; }
    let w: string[] = [];
    ed.setProj((p) => { const r = applyEdl(p, parsed.data, ed.brandStyle); w = r.warnings; return r.doc; });
    setWarn(w);
    ed.say("Монтаж применён к проекту: посмотрите превью, затем сохраните версию и экспортируйте.", "ok");
  }

  const patch = (fn: (d: Edl) => Edl) => setDraft((d) => (d ? fn(structuredClone(d)) : d));
  const num = (v: string) => Math.max(0, Number(v.replace(",", ".")) || 0);
  const kept = draft ? draft.segments.reduce((n, s) => n + Math.max(0, s.out - s.in), 0) : 0;

  return (
    <div className="space-y-4" data-testid="edl-panel">
      <section className="card space-y-2 p-3">
        <h3 className="h2">ИИ-монтаж</h3>
        <p className="text-xs text-muted">Claude смотрит расшифровку и (если разрешите) маленькие кадры ролика и предлагает монтаж в стиле бренда: куски, кадр 9:16, титры, заголовок, плашки, концовку, музыку и обложку. Это черновик: его можно поправить и только потом применить.</p>
        <label className="block"><span className="label">Задача ролика (необязательно)</span>
          <textarea className="input resize-y" rows={2} maxLength={1500} value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="Например: короткий ролик про первый визит, 20–30 секунд, призыв записаться" /></label>
        <div className="flex flex-wrap items-end gap-3">
          <label className="block"><span className="label">Формат</span>
            <select className="input !w-auto" value={format} onChange={(e) => setFormat(e.target.value as keyof typeof FORMATS)}>{Object.entries(FORMATS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={frames} onChange={(e) => setFrames(e.target.checked)} /> Показать ИИ кадры</label>
        </div>
        {frames && (
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={peopleFree} onChange={(e) => setPeopleFree(e.target.checked)} data-testid="edl-people-free" />
            <span>В кадрах нет людей и ничего о здоровье клиентов — кадры можно показать ИИ. <span className="text-muted">Без этой отметки ИИ монтирует только по речи. Кадры уходят маленькими (320 px), после ответа удаляются.</span></span></label>
        )}
        {!ed.file && frames && <p className="text-xs text-warn">Видеофайл не подключён на этом компьютере: кадры не отправятся.</p>}
        <button type="button" className="btn-primary min-h-[44px]" disabled={!ed.canWrite || Boolean(busy) || !ed.proj.words.length} onClick={() => void run()} data-testid="edl-run">{busy ?? "Смонтировать с ИИ"}</button>
        {!ed.proj.words.length && <p className="text-xs text-muted">Сначала нужна расшифровка (вкладка «Текст и вырезы»).</p>}
        {!ed.ai.planner && <p className="text-xs text-muted">Claude не подключён (Автопилот → ИИ и бюджет): будет черновик без ИИ.</p>}
        {res && res.framesRefused > 0 && <p className="text-xs text-warn">Кадры не показаны ИИ: гейт пула не разрешил (проверьте «описывать ИИ фото без людей» для этого бизнеса).</p>}
        {res?.issues?.length ? <ul className="text-xs text-warn">{res.issues.map((i, k) => <li key={k}>{i}</li>)}</ul> : null}
      </section>

      {draft && (
        <section className="card space-y-3 p-3" data-testid="edl-draft">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="h2 flex-1">Черновик монтажа</h3>
            <span className="text-xs text-muted">{draft.segments.length} кусков · {kept.toFixed(1)} с · {FORMATS[draft.format]}</span>
          </div>
          {draft.notes && <p className="text-sm">{draft.notes}</p>}
          <div>
            <div className="label">Куски (секунды исходника)</div>
            <ul className="space-y-1">
              {draft.segments.map((s, i) => (
                <li key={i} className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="w-6 text-muted">{i + 1}</span>
                  <input className="input !w-20" inputMode="decimal" value={s.in} aria-label={`Начало куска ${i + 1}`} onChange={(e) => patch((d) => { d.segments[i]!.in = num(e.target.value); return d; })} />
                  <span>—</span>
                  <input className="input !w-20" inputMode="decimal" value={s.out} aria-label={`Конец куска ${i + 1}`} onChange={(e) => patch((d) => { d.segments[i]!.out = num(e.target.value); return d; })} />
                  <button type="button" className="btn-quiet !px-2 text-xs" onClick={() => ed.playRange(s.in, s.out)}>▶</button>
                  {draft.segments.length > 1 && <button type="button" className="btn-quiet !px-2 text-xs text-bad" onClick={() => patch((d) => { d.segments.splice(i, 1); return d; })}>Убрать</button>}
                  {s.why && <span className="text-xs text-muted">{s.why}</span>}
                </li>
              ))}
            </ul>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="block"><span className="label">Заголовок в начале</span>
              <input className="input" maxLength={80} value={draft.intro?.text ?? ""} placeholder="без заголовка" onChange={(e) => patch((d) => { d.intro = e.target.value.trim() ? { text: e.target.value, tag: d.intro?.tag, hold: d.intro?.hold ?? 2.6 } : null; return d; })} /></label>
            <label className="block"><span className="label">Концовка</span>
              <input className="input" maxLength={160} value={draft.outro?.text ?? ""} placeholder="без концовки" onChange={(e) => patch((d) => { d.outro = e.target.value.trim() ? { text: e.target.value, hold: d.outro?.hold ?? 3 } : null; return d; })} /></label>
            <label className="block"><span className="label">Обложка: секунда</span>
              <input className="input" inputMode="decimal" value={draft.cover?.time ?? ""} onChange={(e) => patch((d) => { d.cover = { time: num(e.target.value), title: d.cover?.title ?? "" }; return d; })} /></label>
            <label className="block"><span className="label">Обложка: заголовок</span>
              <input className="input" maxLength={60} value={draft.cover?.title ?? ""} onChange={(e) => patch((d) => { d.cover = { time: d.cover?.time ?? 0, title: e.target.value }; return d; })} /></label>
          </div>
          {draft.plaques.length > 0 && (
            <div>
              <div className="label">Плашки</div>
              <ul className="space-y-1">{draft.plaques.map((p, i) => (
                <li key={i} className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="chip bg-stone text-xs">{p.kind}</span><span className="text-xs text-muted">{p.start.toFixed(1)}–{p.end.toFixed(1)} с</span>
                  <input className="input min-w-[180px] flex-1" maxLength={160} value={p.text} onChange={(e) => patch((d) => { d.plaques[i]!.text = e.target.value; return d; })} aria-label={`Текст плашки ${i + 1}`} />
                  <button type="button" className="btn-quiet !px-2 text-xs text-bad" onClick={() => patch((d) => { d.plaques.splice(i, 1); return d; })}>Убрать</button>
                </li>))}</ul>
            </div>
          )}
          <p className="text-xs text-muted">Титры: {draft.subtitles.enabled ? `да, ${draft.subtitles.lines.length ? `${draft.subtitles.lines.length} карточек по смыслу` : "по стилю бренда"}${draft.subtitles.emphasis.length ? `, выделить: ${draft.subtitles.emphasis.join(", ")}` : ""}` : "нет"} · наездов: {draft.zooms.length}{draft.music ? ` · музыка ${Math.round(draft.music.volume * 100)}%${draft.music.duck ? ", тише под речь" : ""}${draft.music.mood ? ` (${draft.music.mood})` : ""}` : ""}</p>
          <button type="button" className="btn-primary min-h-[44px]" disabled={!ed.canWrite} onClick={apply} data-testid="edl-apply">Применить к проекту</button>
          {warn.length > 0 && <ul className="text-xs text-warn">{warn.map((w, k) => <li key={k}>{w}</li>)}</ul>}
        </section>
      )}
    </div>
  );
}
