"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api, errorMessage } from "@/lib/api-client";
import { DateTimeField } from "@/components/ui/date-time-field";
import { ConfirmDialog } from "@/components/ui/confirm";
import { fmtWhen, tooSoon } from "@/components/content/post-when";
import { t } from "@/i18n";

type Issue = { code: string; label: string; detail: string; slide?: number };
type Detail = {
  manualTaskId: string | null; manualReason: string | null;
  post: { id: string; status: string; caption: string; hashtags: string[]; currentVersion: number; error: string | null; outputAssetIds: string[]; quality: { pass: boolean; blocks: Issue[]; warns: Issue[] } | null };
  composition: { slides: { role: string; copy: { headline: string; body: string; kicker?: string; accent?: string; cta?: string } }[] } | null;
  alts: string[]; notes: (string | null)[]; sources?: ("photo" | "ai" | "design")[];
  versions: { version: number; source: string; instruction: string | null; createdAt: string; headline: string; slides: number }[];
  spent: { cents: number; runs: number }; estimate: { totalCents: number };
  events: { type: string; phase: string | null; message: string; at?: string }[];
  compare: { captionChanged: boolean; slides: { slide: number; changed: boolean; a?: { headline: string; body: string }; b?: { headline: string; body: string } }[] } | null;
  design?: { mode: "style" | "unique" | "template"; template?: string; variant?: number; archetype?: string | null } | null;
  templates?: string[];
};
const PHASES: [string, string][] = [["brief", "Задание"], ["compose", "Слайды"], ["images", "Картинки"], ["checks", "Контроль"], ["done", "Готово"]];
const SRC: Record<string, string> = { ai: "ИИ", edit: "Правка", manual: "Вручную", revert: "Возврат" };
/** The server redraws every slide of a design switch; past this the page stops waiting (the work may still finish). */
const DESIGN_TIMEOUT_MS = 120_000;
const eur = (c: number) => `${(c / 100).toFixed(2)} €`;

/** Carousel of a post (rows 8–19): slides, edit one slide, revise by request, versions, export, approval. */
export function CarouselPanel({ postId, files, aiReady, editor = false, canApprove = true, scheduledAt = null }: { postId: string; files: Record<string, string>; aiReady: boolean; editor?: boolean; canApprove?: boolean; scheduledAt?: string | null }) {
  const router = useRouter();
  const [when, setWhen] = useState<string | null>(scheduledAt);
  const [delOpen, setDelOpen] = useState(false);
  const [redoOpen, setRedoOpen] = useState(false);
  const [d, setD] = useState<Detail | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [sel, setSel] = useState(1);
  const [edit, setEdit] = useState({ headline: "", body: "" });
  const [instr, setInstr] = useState("");
  const [cmp, setCmp] = useState<[number, number] | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** A second click while a request is running is ignored at once (state updates arrive a frame too late). */
  const inflight = useRef(false);
  /** The design being applied right now: the select shows it at once, the slides show «Меняю дизайн…». */
  const [designing, setDesigning] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);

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

  /** true — the server took it; the callers clear their input only then. */
  async function act(body: Record<string, unknown>, ok: string): Promise<boolean> {
    if (inflight.current) return false;
    inflight.current = true;
    const isDesign = body.action === "design";
    setBusy(true); setErr(null); setMsg(null);
    if (isDesign) { setDesigning(String(body.choice)); setSlow(false); }
    // A design switch redraws every slide (seconds): the page must not look frozen, and a hung request must not block it for good.
    const ctrl = new AbortController();
    const abort = setTimeout(() => ctrl.abort(), isDesign ? DESIGN_TIMEOUT_MS : 600_000);
    const hint = isDesign ? setTimeout(() => setSlow(true), 8000) : null;
    let done = false;
    try { await api(`/api/content/carousel/${postId}`, { method: "POST", body, signal: ctrl.signal }); setMsg(ok); await load(); done = true; }
    catch (e) {
      if ((e as { name?: string })?.name === "AbortError") { setErr(t("content.design.timeout")); await load(); } else setErr(errorMessage(e));
    }
    clearTimeout(abort); if (hint) clearTimeout(hint);
    inflight.current = false; setDesigning(null); setSlow(false); setBusy(false);
    return done;
  }
  /** The post itself (time, delete): the same API as the editor of any other post. */
  async function postCall(method: "POST" | "DELETE", body: Record<string, unknown> | undefined, ok: string): Promise<boolean> {
    setBusy(true); setErr(null); setMsg(null);
    let done = false;
    try { await api(`/api/posts/${postId}`, { method, body }); setMsg(ok); await load(); router.refresh(); done = true; } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
    return done;
  }
  async function planAt() {
    if (!when) return;
    if (planned && !(await postCall("POST", { action: "unschedule" }, t("content.editor.snyatoSRaspisaniya")))) return;
    await postCall("POST", { action: "approve", when }, t("content.carouselPanel.zaplanirovano"));
  }
  if (!d) return <div className="card p-6 text-sm text-muted">{err ?? "Загружаю карусель…"}</div>;
  const p = d.post, q = p.quality, generating = p.status === "generating";
  const done = new Set(d.events.map((e) => e.phase));
  const locked = ["scheduled", "publishing", "published"].includes(p.status);
  const planned = ["approved", "scheduled"].includes(p.status);
  const hasSlides = p.outputAssetIds.length > 0;
  // a build cut off by a server restart stays «generating» with nothing new: after 6 min offer a fresh start (07.12)
  const lastAt = d.events.reduce((m, e) => Math.max(m, e.at ? Date.parse(e.at) : 0), 0);
  const stale = generating && lastAt > 0 && Date.now() - lastAt > 6 * 60_000;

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
          {(stale || (!generating && !hasSlides && !d.manualTaskId)) && <button className="btn-primary px-3 py-1.5 text-xs" disabled={busy} onClick={() => act({ action: "regenerate" }, "Собираю заново")} data-testid="carousel-restart">Собрать заново</button>}
        </div>
      </div>
      {editor && hasSlides && !generating && <Link href={`/content/posts/${postId}/editor`} className="btn-ghost inline-flex min-h-[44px] items-center" data-testid="open-editor">Открыть редактор слайда</Link>}
      {generating && <p className="rounded-lg bg-primary/10 px-3 py-2 text-sm">{stale ? "Сборка идёт дольше обычного — вероятно, сервер перезапускался. Нажмите «Собрать заново»." : "Собираю карусель… можно закрыть страницу, результат появится здесь."}</p>}
      {d.manualTaskId && !hasSlides && <p className="rounded-lg bg-warn/10 px-3 py-2 text-sm" role="status">ИИ не участвует: {d.manualReason === "no_key" ? "ключ не подключён" : "шаг отдан человеку"}. <Link href={`/tasks/${d.manualTaskId}`} className="font-bold text-primary">Заполнить слайды вручную →</Link></p>}
      {p.error && !generating && p.status !== "failed" && <p role="alert" className="rounded-lg border border-bad/30 bg-bad/5 px-3 py-2 text-sm"><b>Что случилось:</b> {p.error}</p>}
      {err && <p role="alert" className="text-sm font-semibold text-bad-text">{err}</p>}
      {msg && <p role="status" className="text-sm font-semibold text-ok-text">{msg}</p>}

      {hasSlides && d.composition && (
        <>
          <DesignCard design={d.design ?? null} templates={d.templates ?? []} disabled={busy || locked || generating} pending={designing} slow={slow}
            onPick={(choice, pin) => act({ action: "design", choice, ...(pin ? { pin: true } : {}) }, pin ? t("content.design.pinned") : t("content.design.changed"))} />
          <div className={clsx("relative grid grid-cols-2 gap-2 transition-opacity sm:grid-cols-4 lg:grid-cols-6", designing && "pointer-events-none opacity-50")} aria-busy={Boolean(designing)} data-testid="slides">
            {p.outputAssetIds.map((id, i) => (
              <button key={id} type="button" onClick={() => setSel(i + 1)} className={clsx("relative aspect-[4/5] overflow-hidden rounded-lg bg-stone-2 ring-offset-2", sel === i + 1 && "ring-2 ring-primary")} aria-label={`Слайд ${i + 1}`}>
                {files[id] && <img src={`/api/files/${files[id]}`} alt={d.alts[i] ?? `Слайд ${i + 1}`} onError={(e) => { e.currentTarget.style.visibility = "hidden"; }} className="h-full w-full object-cover" />}
                <span className="absolute left-1.5 top-1.5 rounded-full bg-black/60 px-2 py-0.5 text-micro font-bold text-white">{i + 1}</span>
                {d.sources?.[i] && <span className="absolute bottom-1 left-1.5 rounded-full bg-white/90 px-2 py-0.5 text-micro font-bold text-ink" data-testid={`source-${i + 1}`}>{t(`content.slideSource.${d.sources[i]}`)}</span>}
                {d.notes[i] && <span className="absolute bottom-1 right-1 rounded bg-warn px-1.5 text-micro font-bold text-white" title={d.notes[i] ?? ""}>!</span>}
              </button>
            ))}
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="card space-y-3 p-4">
              <div className="h2">Слайд {sel}{slide ? ` · ${slide.role}` : ""}</div>
              {d.notes[sel - 1] && <p className="text-xs text-warn-text">{d.notes[sel - 1]}</p>}
              {d.sources?.[sel - 1] && (
                <div className="rounded-lg border border-line p-2.5" data-testid="slide-source">
                  <div className="flex flex-wrap items-center gap-2 text-xs"><b>{t("content.slideSource.title")}:</b><span className="chip border border-line px-2 py-0.5">{t(`content.slideSource.${d.sources[sel - 1]!}`)}</span></div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {d.sources[sel - 1] !== "design" && <button className="btn-ghost px-3 py-1.5 text-xs" disabled={busy || locked} onClick={() => act({ action: "source", slide: sel, source: "design" }, t("content.slideSource.changed"))}>{t("content.slideSource.toDesign")}</button>}
                    {d.sources[sel - 1] !== "ai" && <button className="btn-ghost px-3 py-1.5 text-xs" disabled={busy || locked} onClick={() => act({ action: "source", slide: sel, source: "ai" }, t("content.slideSource.changed"))}>{t("content.slideSource.toAi")}</button>}
                    <button className="btn-ghost px-3 py-1.5 text-xs" disabled={busy || locked} onClick={() => act({ action: "source", slide: sel, source: "brand-photo" }, t("content.slideSource.changed"))}>{t("content.slideSource.toPhoto")}</button>
                  </div>
                  <p className="mt-1.5 text-xs text-muted">{t("content.slideSource.hint")}</p>
                </div>
              )}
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
                  <button className="btn-ghost" disabled={busy || locked || instr.trim().length < 2} onClick={() => act({ action: "revise", instruction: instr, slide: sel, manual: !aiReady || undefined }, aiReady ? "Меняю, подождите немного" : "Создана задача для человека").then((ok) => { if (ok) setInstr(""); })}>{aiReady ? `Изменить слайд ${sel}` : "Передать человеку"}</button>
                  <button className="btn-ghost" disabled={busy || locked || instr.trim().length < 2} onClick={() => act({ action: "revise", instruction: instr, manual: !aiReady || undefined }, "Меняю, подождите немного").then((ok) => { if (ok) setInstr(""); })}>Изменить всю карусель</button>
                </div>
              </div>
            </div>

            <div className="card space-y-3 p-4">
              {q && (q.blocks.length > 0 || q.warns.length > 0) && (
                <>
                  <div className="h2">Проверка карусели</div>
                  <ul className="space-y-1 text-sm" data-testid="checks">
                    {q.blocks.map((i, n) => <li key={`b${n}`} className="text-bad-text"><b>Стоп:</b> {i.label}{i.slide ? ` (слайд ${i.slide})` : ""}{i.detail ? ` — ${i.detail}` : ""}</li>)}
                    {q.warns.map((i, n) => <li key={`w${n}`} className="text-ink-2">• {i.label}{i.slide ? ` (слайд ${i.slide})` : ""}</li>)}
                  </ul>
                </>
              )}
              <div><label className="label" htmlFor="cap">Подпись</label>
                <CaptionEdit key={p.currentVersion} initial={p.caption} disabled={locked || busy} onSave={(c) => act({ action: "caption", caption: c }, "Подпись сохранена")} /></div>
              <div className="flex flex-wrap gap-2 border-t border-line pt-3">
                <button className="btn-primary" disabled={busy || locked || !q?.pass || generating} onClick={() => act({ action: "submit" }, "Отправлено на согласование")}>На согласование</button>
                <a className="btn-ghost" href={`/api/content/carousel/${postId}/export?kind=zip`}>ZIP</a>
                <a className="btn-ghost" href={`/api/content/carousel/${postId}/export?kind=png&slide=${sel}`}>PNG слайда</a>
                <a className="btn-ghost" href={`/api/content/carousel/${postId}/export?kind=jpeg&slide=${sel}`}>JPEG слайда</a>
                <Link className="btn-ghost" href="/decisions">Что ждёт решения</Link>
              </div>
              <details className="text-xs text-ink-2"><summary className="cursor-pointer font-bold">Описание картинок для незрячих</summary><ol className="mt-1 list-decimal pl-5">{d.alts.map((a, i) => <li key={i}>{a}</li>)}</ol></details>
            </div>
          </div>

          <div className="card space-y-3 p-4" data-testid="publish-time">
            <div className="h2">{t("content.carouselPanel.vremyaPublikacii")}</div>
            {planned && scheduledAt && <p className="text-sm font-bold">{t("content.editor.vyydet", { when: fmtWhen(scheduledAt) })}</p>}
            {canApprove ? (
              <div className="flex flex-wrap items-start gap-2">
                <DateTimeField value={when} onChange={setWhen} hint={false} disabled={busy || ["publishing", "published"].includes(p.status)} className="w-full min-w-0 sm:w-[290px]" />
                <button className="btn-primary" disabled={busy || generating || !hasSlides || tooSoon(when) || ["publishing", "published"].includes(p.status)} onClick={() => void planAt()}>{t("content.editor.zaplanirovat")}</button>
              </div>
            ) : <p className="text-sm">{t("content.editor.postZhdetResheniya")} <Link href="/decisions?kind=post.publish" className="font-bold text-primary">{t("content.editor.resheniya")}</Link></p>}
            {canApprove && when && tooSoon(when) && !planned && <p className="text-xs text-muted">{t("content.editor.vybertiteVremyaPozzhe")}</p>}
            <div className="flex flex-wrap gap-2 border-t border-line pt-3">
              {planned && canApprove && <button className="btn-ghost" disabled={busy} onClick={() => void postCall("POST", { action: "unschedule" }, t("content.editor.snyatoSRaspisaniya"))}>{t("content.editor.snyatSRaspisaniya")}</button>}
              <button className="btn-ghost" disabled={busy || locked || generating} onClick={() => setRedoOpen(true)}>{t("content.carouselPanel.sdelatZanovo")}</button>
              {!locked && <button className="btn-danger" disabled={busy} onClick={() => setDelOpen(true)}>{t("content.common.udalit")}</button>}
            </div>
            {p.status === "scheduled" && <p className="text-xs text-muted">{t("content.editor.chtobyUdalitSnachalaSnimite")}</p>}
            <p className="text-xs text-muted" data-testid="carousel-music-hint">Музыку к карусели Instagram позволяет добавить только в приложении.</p>
          </div>
          <ConfirmDialog open={redoOpen} onClose={() => setRedoOpen(false)} title={t("content.carouselPanel.sdelatKaruselZanovo")} description={t("content.carouselPanel.slaydyPerezapishutsyaStaryeV")} confirmLabel={t("content.carouselPanel.sdelatZanovo")} busy={busy}
            onConfirm={async () => { await act({ action: "regenerate", manual: !aiReady || undefined }, t("content.carouselPanel.menyayuPodozhdite")); setRedoOpen(false); }} />
          <ConfirmDialog open={delOpen} onClose={() => setDelOpen(false)} danger title={t("content.editor.udalitPost2")} description={t("content.editor.postIEgoIstoriya")} confirmLabel={t("content.common.udalit")} busy={busy}
            onConfirm={async () => { if (await postCall("DELETE", undefined, t("content.carouselPanel.udaleno"))) router.push("/content/plan?view=calendar"); else setDelOpen(false); }} />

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

/** «Дизайн» of the carousel: the brand's own design (re-roll), a template, or the brand style layout. Free: text and pictures stay. */
function DesignCard({ design, templates, disabled, pending, slow, onPick }: { design: Detail["design"]; templates: string[]; disabled: boolean; pending: string | null; slow: boolean; onPick: (choice: string, pin?: boolean) => void }) {
  const ARCH: Record<string, string> = {
    masthead: t("content.design.archMasthead"), "poster-stack": t("content.design.archPosterStack"), "split-field": t("content.design.archSplitField"),
    "arch-window": t("content.design.archArchWindow"), "giant-numeral": t("content.design.archGiantNumeral"), "card-float": t("content.design.archCardFloat"),
    "center-axis": t("content.design.archCenterAxis"), "sticker-collage": t("content.design.archStickerCollage"), "frame-print": t("content.design.archFramePrint"),
    "diagonal-band": t("content.design.archDiagonalBand"), ledger: t("content.design.archLedger"), "halftone-hero": t("content.design.archHalftoneHero"),
  };
  const TPL: Record<string, string> = {
    editorial: t("content.design.tplEditorial"), "split-panel": t("content.design.tplSplitPanel"), "float-card": t("content.design.tplFloatCard"),
    minimal: t("content.design.tplMinimal"), pop: t("content.design.tplPop"), "gallery-frame": t("content.design.tplGalleryFrame"),
    steps: t("content.design.tplSteps"), "dark-premium": t("content.design.tplDarkPremium"), aurora: t("content.design.tplAurora"),
  };
  const now = !design || design.mode === "style" ? t("content.design.styleNow")
    : design.mode === "template" ? t("content.design.templateNow", { name: TPL[design.template ?? ""] ?? design.template ?? "" })
    : t("content.design.uniqueNow", { name: ARCH[design.archetype ?? ""] ?? "", n: design.variant ?? 1 });
  const current = !design || design.mode === "style" ? "style" : design.mode === "template" ? design.template ?? "" : "auto";
  // while a switch runs the select already shows the new look (a re-roll / pin keeps the current one)
  const value = pending && pending !== "reroll" && pending !== "current" ? pending : current;
  return (
    <div className="card flex flex-wrap items-center gap-2 p-3 text-sm" data-testid="design">
      <span className="font-bold">{t("content.design.title")}</span>
      <span className="text-ink-2">{now}</span>
      <div className="ml-auto flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor="design-pick">{t("content.design.pickLabel")}</label>
        <select id="design-pick" className="input w-auto py-1.5 text-sm" value={value} disabled={disabled} onChange={(e) => onPick(e.target.value)}>
          <option value="auto">{t("content.design.auto")}</option>
          <option value="style">{t("content.design.style")}</option>
          {templates.map((id) => <option key={id} value={id}>{TPL[id] ?? id}</option>)}
        </select>
        <button className="btn-ghost px-3 py-1.5 text-xs" disabled={disabled} onClick={() => onPick("reroll")}>{t("content.design.reroll")}</button>
        <button className="btn-ghost px-3 py-1.5 text-xs" disabled={disabled} title={t("content.design.pinHint")}
          onClick={() => onPick("current", true)}>{t("content.design.pin")}</button>
      </div>
      {pending && (
        <div className="basis-full" role="status" aria-live="polite" data-testid="design-busy">
          <div className="flex items-center gap-2 font-semibold text-primary">
            <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-primary border-t-transparent" aria-hidden />
            {t("content.design.busy")}
          </div>
          <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-primary/15" aria-hidden><div className="h-full w-1/3 animate-pulse rounded-full bg-primary" /></div>
          {slow && <p className="mt-1 text-xs text-muted">{t("content.design.busyLong")}</p>}
        </div>
      )}
    </div>
  );
}
