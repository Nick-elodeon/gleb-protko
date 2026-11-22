"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import clsx from "clsx";
import { api, errorMessage } from "@/lib/api-client";

type Issue = { code: string; label: string; detail: string; slide?: number };
type Detail = {
  manualTaskId: string | null; manualReason: string | null;
  post: { id: string; status: string; caption: string; hashtags: string[]; currentVersion: number; error: string | null; outputAssetIds: string[]; quality: { pass: boolean; blocks: Issue[]; warns: Issue[] } | null };
  composition: { slides: { role: string; copy: { headline: string; body: string; kicker?: string; accent?: string; cta?: string } }[] } | null;
  alts: string[]; notes: (string | null)[];
  versions: { version: number; source: string; instruction: string | null; createdAt: string; headline: string; slides: number }[];
  spent: { cents: number; runs: number }; estimate: { totalCents: number };
  events: { type: string; phase: string | null; message: string }[];
  compare: { captionChanged: boolean; slides: { slide: number; changed: boolean; a?: { headline: string; body: string }; b?: { headline: string; body: string } }[] } | null;
};
const PHASES: [string, string][] = [["brief", "Бриф"], ["compose", "Слайды"], ["images", "Картинки"], ["checks", "Контроль"], ["done", "Готово"]];
const SRC: Record<string, string> = { ai: "ИИ", edit: "Правка", manual: "Вручную", revert: "Возврат" };
const eur = (c: number) => `${(c / 100).toFixed(2)} €`;

/** Carousel of a post (rows 8–19): slides, edit one slide, revise by request, versions, export, approval. */
export function CarouselPanel({ postId, files, aiReady, editor = false }: { postId: string; files: Record<string, string>; aiReady: boolean; editor?: boolean }) {
  const [d, setD] = useState<Detail | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [sel, setSel] = useState(1);
  const [edit, setEdit] = useState({ headline: "", body: "" });
  const [instr, setInstr] = useState("");
  const [cmp, setCmp] = useState<[number, number] | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    try { setD(await api<Detail>(`/api/content/carousel/${postId}${cmp ? `?compare=${cmp[0]}..${cmp[1]}` : ""}`)); } catch (e) { setErr(errorMessage(e)); }
  }, [postId, cmp]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (d?.post.status !== "generating") return;
    timer.current = setTimeout(load, 2500);
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [d, load]);
  const slide = d?.composition?.slides[sel - 1];
  useEffect(() => { if (slide) setEdit({ headline: slide.copy.headline, body: slide.copy.body }); }, [slide?.copy.headline, slide?.copy.body, sel]);  // eslint-disable-line react-hooks/exhaustive-deps

  async function act(body: Record<string, unknown>, ok: string) {
    setBusy(true); setErr(null); setMsg(null);
    try { await api(`/api/content/carousel/${postId}`, { method: "POST", body }); setMsg(ok); await load(); } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  }
  if (!d) return <div className="card p-6 text-sm text-muted">{err ?? "Загружаю карусель…"}</div>;
  const p = d.post, q = p.quality, generating = p.status === "generating";
  const done = new Set(d.events.map((e) => e.phase));
  const locked = ["scheduled", "publishing", "published"].includes(p.status);
  const hasSlides = p.outputAssetIds.length > 0;

  return (
    <section className="space-y-4" data-testid="carousel-panel">
      <div className="card flex flex-wrap items-center gap-3 p-3 text-sm">
        <div className="flex flex-wrap gap-1.5" aria-label="Этапы">
          {PHASES.map(([k, l]) => <span key={k} className={clsx("chip border px-2 py-1 text-xs", done.has(k) ? "border-ok/40 bg-ok/10 text-ink" : "border-line text-muted")}>{l}</span>)}
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-3 text-xs text-muted" data-testid="cost">
          <span>Потрачено: <b className="text-ink">{eur(d.spent.cents)}</b>{d.spent.runs ? ` · запусков ИИ: ${d.spent.runs}` : ""}</span>
          {!hasSlides && <span>Оценка: до {eur(d.estimate.totalCents)}</span>}
          {generating && <button className="btn-ghost px-3 py-1.5 text-xs" disabled={busy} onClick={() => act({ action: "cancel" }, "Остановлено")}>Остановить</button>}
        </div>
      </div>
      {editor && hasSlides && !generating && <Link href={`/content/posts/${postId}/editor`} className="btn-ghost inline-flex min-h-[44px] items-center" data-testid="open-editor">Открыть редактор слайда</Link>}
      {generating && <p className="rounded-lg bg-primary/10 px-3 py-2 text-sm">Собираю карусель… можно закрыть страницу, результат появится здесь.</p>}
      {d.manualTaskId && <p className="rounded-lg bg-warn/10 px-3 py-2 text-sm" role="status">ИИ не участвует: {d.manualReason === "no_key" ? "ключ не подключён" : "шаг отдан человеку"}. <Link href={`/tasks/${d.manualTaskId}`} className="font-bold text-primary">Заполнить слайды вручную →</Link></p>}
      {p.error && !generating && p.status !== "failed" && <p role="alert" className="rounded-lg border border-bad/30 bg-bad/5 px-3 py-2 text-sm"><b>Что случилось:</b> {p.error}</p>}
      {err && <p role="alert" className="text-sm font-semibold text-bad-text">{err}</p>}
      {msg && <p role="status" className="text-sm font-semibold text-ok-text">{msg}</p>}

      {hasSlides && d.composition && (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6" data-testid="slides">
            {p.outputAssetIds.map((id, i) => (
              <button key={id} type="button" onClick={() => setSel(i + 1)} className={clsx("relative aspect-[4/5] overflow-hidden rounded-lg bg-stone-2 ring-offset-2", sel === i + 1 && "ring-2 ring-primary")} aria-label={`Слайд ${i + 1}`}>
                {files[id] && <img src={`/api/files/${files[id]}`} alt={d.alts[i] ?? `Слайд ${i + 1}`} onError={(e) => { e.currentTarget.style.visibility = "hidden"; }} className="h-full w-full object-cover" />}
                <span className="absolute left-1.5 top-1.5 rounded-full bg-black/60 px-2 py-0.5 text-micro font-bold text-white">{i + 1}</span>
                {d.notes[i] && <span className="absolute bottom-1 right-1 rounded bg-warn px-1.5 text-micro font-bold text-white" title={d.notes[i] ?? ""}>!</span>}
              </button>
            ))}
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="card space-y-3 p-4">
              <div className="h2">Слайд {sel}{slide ? ` · ${slide.role}` : ""}</div>
              {d.notes[sel - 1] && <p className="text-xs text-warn-text">{d.notes[sel - 1]}</p>}
              <div><label className="label" htmlFor="sl-h">Заголовок</label><input id="sl-h" className="input" value={edit.headline} maxLength={120} onChange={(e) => setEdit({ ...edit, headline: e.target.value })} disabled={locked} /></div>
              <div><label className="label" htmlFor="sl-b">Текст</label><textarea id="sl-b" className="input resize-y" rows={3} value={edit.body} maxLength={400} onChange={(e) => setEdit({ ...edit, body: e.target.value })} disabled={locked} /></div>
              <div className="flex flex-wrap gap-2">
                <button className="btn-primary" disabled={busy || locked || !edit.headline.trim()} onClick={() => act({ action: "edit", slide: sel, patch: { headline: edit.headline, body: edit.body } }, "Слайд обновлён, остальные не менялись. ИИ не вызывался.")}>Сохранить слайд</button>
                {d.composition && <span className="self-center text-xs text-muted">Бесплатно: картинки других слайдов остаются.</span>}
              </div>
              <div className="border-t border-line pt-3">
                <label className="label" htmlFor="sl-i">Попросить изменить</label>
                <textarea id="sl-i" className="input resize-y" rows={2} value={instr} onChange={(e) => setInstr(e.target.value)} placeholder={`Например: «сделай слайд ${sel} короче и теплее»`} disabled={locked} />
                <div className="mt-2 flex flex-wrap gap-2">
                  <button className="btn-ghost" disabled={busy || locked || instr.trim().length < 2} onClick={() => act({ action: "revise", instruction: instr, slide: sel, manual: !aiReady || undefined }, aiReady ? "Правка запущена" : "Создана задача для человека").then(() => setInstr(""))}>{aiReady ? `Изменить слайд ${sel}` : "Передать человеку"}</button>
                  <button className="btn-ghost" disabled={busy || locked || instr.trim().length < 2} onClick={() => act({ action: "revise", instruction: instr, manual: !aiReady || undefined }, "Правка запущена").then(() => setInstr(""))}>Изменить всю карусель</button>
                </div>
              </div>
            </div>

            <div className="card space-y-3 p-4">
              <div className="h2">Что не так с каруселью</div>
              {q && q.blocks.length === 0 && q.warns.length === 0 && <p className="text-sm text-ok-text">Все проверки пройдены.</p>}
              <ul className="space-y-1 text-sm" data-testid="checks">
                {q?.blocks.map((i, n) => <li key={`b${n}`} className="text-bad-text"><b>Стоп:</b> {i.label}{i.slide ? ` (слайд ${i.slide})` : ""}{i.detail ? ` — ${i.detail}` : ""}</li>)}
                {q?.warns.map((i, n) => <li key={`w${n}`} className="text-ink-2">• {i.label}{i.slide ? ` (слайд ${i.slide})` : ""}</li>)}
              </ul>
              <div><label className="label" htmlFor="cap">Подпись</label>
                <CaptionEdit key={p.currentVersion} initial={p.caption} disabled={locked || busy} onSave={(c) => act({ action: "caption", caption: c }, "Подпись сохранена")} /></div>
              <div className="flex flex-wrap gap-2 border-t border-line pt-3">
                <button className="btn-primary" disabled={busy || locked || !q?.pass || generating} onClick={() => act({ action: "submit" }, "Отправлено в «Решения»")}>На согласование</button>
                <a className="btn-ghost" href={`/api/content/carousel/${postId}/export?kind=zip`}>ZIP</a>
                <a className="btn-ghost" href={`/api/content/carousel/${postId}/export?kind=png&slide=${sel}`}>PNG слайда</a>
                <a className="btn-ghost" href={`/api/content/carousel/${postId}/export?kind=jpeg&slide=${sel}`}>JPEG слайда</a>
                <Link className="btn-ghost" href="/decisions">Что ждёт решения</Link>
              </div>
              <details className="text-xs text-ink-2"><summary className="cursor-pointer font-bold">Описания для скринридеров (alt)</summary><ol className="mt-1 list-decimal pl-5">{d.alts.map((a, i) => <li key={i}>{a}</li>)}</ol></details>
            </div>
          </div>

          <div className="card p-4">
            <div className="h2 mb-2">Версии</div>
            <ul className="divide-y divide-line text-sm" data-testid="versions">
              {d.versions.map((v) => (
                <li key={v.version} className="flex flex-wrap items-center gap-2 py-2">
                  <b>v{v.version}</b><span className="chip border border-line px-2 py-0.5 text-xs">{SRC[v.source] ?? v.source}</span>
                  <span className="min-w-0 flex-1 truncate text-ink-2">{v.instruction ?? v.headline}</span>
                  {v.version === p.currentVersion ? <span className="text-xs font-bold text-ok-text">текущая</span> : (
                    <>
                      <button className="text-xs font-bold text-primary" onClick={() => setCmp([v.version, p.currentVersion])}>Сравнить</button>
                      <button className="text-xs font-bold text-primary" disabled={busy || locked} onClick={() => act({ action: "restore", version: v.version }, `Версия ${v.version} восстановлена как новая`)}>Вернуть</button>
                    </>
                  )}
                </li>
              ))}
            </ul>
            {d.compare && cmp && (
              <div className="mt-3 rounded-lg bg-stone-2 p-3 text-xs" data-testid="compare">
                <b>v{cmp[0]} → v{cmp[1]}</b>{d.compare.captionChanged && " · подпись изменилась"}
                <ul className="mt-1 space-y-1">{d.compare.slides.filter((s) => s.changed).map((s) => <li key={s.slide}>Слайд {s.slide}: «{s.a?.headline ?? "—"}» → «{s.b?.headline ?? "—"}»</li>)}{!d.compare.slides.some((s) => s.changed) && <li>Тексты слайдов одинаковые.</li>}</ul>
                <button className="mt-1 font-bold text-primary" onClick={() => setCmp(null)}>Скрыть</button>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function CaptionEdit({ initial, onSave, disabled }: { initial: string; onSave: (c: string) => void; disabled: boolean }) {
  const [v, setV] = useState(initial);
  return (
    <div className="space-y-1.5">
      <textarea id="cap" className="input resize-y" rows={3} value={v} maxLength={2200} onChange={(e) => setV(e.target.value)} disabled={disabled} />
      <div className="flex items-center justify-between text-xs text-muted"><span>{v.length} / 2200</span><button className="font-bold text-primary" disabled={disabled || v === initial} onClick={() => onSave(v)}>Сохранить подпись</button></div>
    </div>
  );
}
