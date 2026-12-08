"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { api, errorMessage } from "@/lib/api-client";
import { MONTAGE_PRESETS, composeMontageRequest } from "@/lib/montage/presets";
import { InfoTip } from "@/components/ui/info-tip";
import { t } from "@/i18n";
import { asrErrorMessage, gpuSupports, releaseAsrModel, transcribeLocal, type AsrProgress } from "@/lib/video-editor/client/asr";
import { VIDEO_LIMITS } from "@/lib/video-editor/limits";
import { captionsOnlyHref } from "@/lib/video-editor/speech-source";

type Biz = { id: "polar" | "homestory"; name: string };
export type VideoMaterial = { id: string; assetId: string; name: string; bytes: number; durationSec: number | null; business: string | null; createdAt: string };
type Job =
  | { status: "running"; stage: string; note?: string; elapsedSec: number }
  | { status: "done"; elapsedSec: number; result: { url: string; title: string; summary: string; seconds: number; costCents: number; segments: unknown[] } }
  | { status: "error"; elapsedSec: number; message: string };

const STAGE: Record<string, string> = {
  prepare: "Читаю видео и беру кадры",
  speech: "Расшифровываю речь",
  choose: "ИИ выбирает куски",
  render: "Режу и склеиваю",
  save: "Создаю проект",
};
const size = (b: number) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1).replace(".", ",")} ГБ` : `${Math.round(b / 1024 ** 2)} МБ`);
const dur = (s: number | null) => (s ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}` : "—");

/** «Ролик из материалов»: long videos from the bot → Claude picks the pieces → a draft up to 60 s opens in the editor. */
export function FromMaterials({ businesses, materials, maxClips, languages, preselectAsset, preBusiness, preLang, preBrief }: { businesses: Biz[]; materials: VideoMaterial[]; maxClips: number; languages?: Record<string, "lv" | "ru" | "en">; preselectAsset?: string; preBusiness?: string; preLang?: "lv" | "ru" | "en"; preBrief?: string }) {
  // `?asset=` (from the pool or the studio): that video is already ticked, in its own business.
  // `?asset=a,b,c` from the studio: every picked video is ticked; `?biz=`, `?lang=`, `?brief=` carry the studio's choices.
  const preIds = (preselectAsset ?? "").split(",").filter(Boolean);
  const preList = preIds.map((id) => materials.find((m) => m.assetId === id)).filter((m): m is VideoMaterial => !!m).slice(0, maxClips);
  const pre = preList[0] ?? null;
  const router = useRouter();
  const [business, setBusiness] = useState<Biz["id"]>(businesses.find((b) => b.id === preBusiness)?.id ?? businesses.find((b) => b.id === pre?.business)?.id ?? businesses.find((b) => b.id === "homestory")?.id ?? businesses[0].id);
  const [lang, setLangRaw] = useState<"lv" | "ru" | "en">(preLang ?? languages?.[business] ?? "ru");
  const [langTouched, setLangTouched] = useState(!!preLang);
  const setLang = (l: "lv" | "ru" | "en") => { setLangTouched(true); setLangRaw(l); };
  const [picked, setPicked] = useState<string[]>(preList.map((m) => m.id));
  // the person's text and the style are separate and add up (owner 09.12: a style click wiped his prompt)
  const [brief, setBrief] = useState(preBrief?.trim() ?? "");
  const [styleId, setStyleId] = useState<string | null>(MONTAGE_PRESETS[0].id);
  const request = composeMontageRequest(brief, styleId);
  // Polar: the client agreed that the speech goes to the AI (kept in the task and the montage)
  const [job, setJob] = useState<Job | null>(null);
  // speech is recognised on this computer (Whisper in the browser, as in Social Assist): fast and free; the server only cuts
  const [speech, setSpeech] = useState<"lv" | "ru" | "en">(preLang ?? languages?.[business] ?? "lv");
  const [local, setLocal] = useState<{ clip: number; of: number; p: AsrProgress | null } | null>(null);
  const [error, setError] = useState("");
  /** what this computer could not do and the server does instead (shown, never silent) */
  const [note, setNote] = useState("");
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const asrAbort = useRef<AbortController | null>(null);
  const left = useRef(false);
  useEffect(() => () => { left.current = true; if (timer.current) clearInterval(timer.current); asrAbort.current?.abort(); }, []);

  const usable = materials.filter((m) => !m.business || m.business === business);
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length >= maxClips ? p : [...p, id]));

  /**
   * Speech of every picked video on this computer (Whisper on the GPU, as in Social Assist), clip after clip with the model kept loaded.
   * Only the sound is fetched (a small WAV cut on the server), never the original. What this computer cannot do goes to the server,
   * and the person is told why (no silent fallback): no WebGPU, no fp16 for the accurate model, a model that would not load.
   */
  async function recogniseHere(): Promise<Record<string, { text: string; start: number; end: number }[]> | undefined> {
    const serverNote = (why: string, left: number) => setNote(`${why} ${t("montage.fromMat.serverRest", { n: left })}`);
    if (typeof navigator === "undefined" || !("gpu" in navigator)) { serverNote(t("montage.fromMat.noWebGpu"), picked.length); return undefined; }
    // Latvian: small hears nonsense («Suizdarīšu, a cēlāk»), so the accurate large-v3-turbo runs here (≈1,6 GB once, then cached)
    const model = speech === "lv" ? "large-v3-turbo" as const : "small" as const;
    if (!(await gpuSupports(model))) { serverNote(asrErrorMessage(new Error("WEBGPU_NO_F16")), picked.length); return undefined; }
    const out: Record<string, { text: string; start: number; end: number }[]> = {};
    const serverClips: number[] = [];
    // already recognised on the server in the background (same language): nothing to do here, the server reuses those words
    const ready = new Set((await api<{ ids: string[] }>(`/api/video/from-materials?stored=${picked.join(",")}&lang=${speech}&business=${business}`).catch(() => ({ ids: [] as string[] }))).ids);
    if (ready.size === picked.length) { setNote(t("montage.fromMat.alreadyHeard", { n: ready.size })); return undefined; }
    // leaving the page stops the recognition (the GPU and the model are freed in finally)
    const ctl = new AbortController();
    asrAbort.current = ctl;
    try {
      for (const [i, id] of picked.entries()) {
        if (ctl.signal.aborted) return undefined;
        if (ready.has(id)) continue;
        setLocal({ clip: i + 1, of: picked.length, p: null });
        const res = await fetch(`/api/pool/${id}/audio`, { signal: ctl.signal });
        if (res.status === 404) continue; // no sound in this video: nothing to recognise (never the 1.5 GB original instead)
        // this clip only: the server recognises it — said, not silent (≈5 min on the server)
        if (!res.ok) { serverClips.push(i + 1); setNote(t("montage.fromMat.audioFailed", { list: serverClips.join(", ") })); continue; }
        const blob = await res.blob();
        try {
          const words = await transcribeLocal(new File([blob], "speech.wav", { type: "audio/wav" }), speech, model, (p) => setLocal({ clip: i + 1, of: picked.length, p }), ctl.signal, { keepModel: true });
          if (words.length) out[id] = words.map((w) => ({ text: w.text.slice(0, 80), start: Math.max(0, w.start), end: Math.max(w.start, w.end) }));
        } catch (e) {
          if (ctl.signal.aborted) return undefined;
          // a sound this browser cannot decode: that clip goes to the server; anything else (model, GPU, memory) stops the computer's part
          if (/decode|demux|unsupported format|audio file is empty/iu.test(String((e as Error)?.message ?? e))) continue;
          serverNote(asrErrorMessage(e), picked.length - i);
          break;
        }
      }
    } catch (e) {
      if (ctl.signal.aborted) return undefined;
      throw e;
    } finally {
      if (asrAbort.current === ctl) asrAbort.current = null;
      await releaseAsrModel().catch(() => undefined);
      setLocal(null);
    }
    return Object.keys(out).length ? out : undefined;
  }

  async function start() {
    setError(""); setNote(""); setJob(null);
    try {
      // first: can Claude answer at all (key, pause, budget, money on the account)? — not after minutes of recognition
      const ready = await api<{ ok: boolean; reason: string | null }>("/api/video/from-materials?ready=1");
      if (!ready.ok) { setError(ready.reason ?? "ИИ сейчас недоступен."); return; }
      const deviceWords = await recogniseHere();
      if (left.current) return; // the person left the page: no paid build for nobody
      const { jobId } = await api<{ jobId: string }>("/api/video/from-materials", { method: "POST", body: { business, materialIds: picked, language: lang, speechLanguage: speech, request, aiConsent: true, speechConsent: true, deviceWords } });
      setJob({ status: "running", stage: "prepare", elapsedSec: 0 });
      let misses = 0;
      timer.current = setInterval(async () => {
        try {
          const st = await api<Job>(`/api/video/from-materials?job=${jobId}`);
          misses = 0;
          setJob(st);
          if (st.status !== "running" && timer.current) { clearInterval(timer.current); timer.current = null; }
          // done: straight into the editor, where Claude adds graphics and captions by itself
          // (the request, the genre and the frames consent travel in the project itself: any link that opens it runs the montage once)
          if (st.status === "done") router.push(st.result.url);
        } catch (e) {
          // a short server restart is not a failure: keep asking for ~2 minutes; a job the server no longer knows is lost
          const lost = /404|не найден/iu.test(errorMessage(e));
          if (!lost && ++misses <= 40) return;
          setJob(null);
          setError(lost ? "Сборка прервалась: сервер перезапускался. Нажмите ещё раз — выбор и задача сохранены." : errorMessage(e));
          if (timer.current) { clearInterval(timer.current); timer.current = null; }
        }
      }, 3000);
    } catch (e) { setError(errorMessage(e)); }
  }

  // 08.12: one picked video — the person may only want captions on it: «Только титры» makes a project from that video as is (no AI,
  // no cut) and the editor builds the brand captions by itself; the AI draft stays the other choice. The editor opens the file in the
  // browser, so only a video within its limits.
  const [capBusy, setCapBusy] = useState(false);
  const single = picked.length === 1 ? materials.find((m) => m.id === picked[0]) ?? null : null;
  const singleFits = !!single && single.bytes <= VIDEO_LIMITS.maxBytes && (single.durationSec ?? Infinity) <= VIDEO_LIMITS.maxTotalSeconds + 0.05;
  async function captionsOnly() {
    if (!single) return;
    setError(""); setCapBusy(true);
    try {
      const r = await api<{ id: string; url: string }>("/api/video/projects", { method: "POST", body: { business, fromAsset: single.assetId, language: speech, captionsOnly: true } });
      router.push(captionsOnlyHref(r.url));
    } catch (e) { setError(errorMessage(e)); setCapBusy(false); }
  }
  const running = job?.status === "running" || !!local || capBusy;
  return (
    <section id="from-materials" className="card scroll-mt-4 p-4" aria-label="Ролик из материалов" data-testid="from-materials">
      <h2 className="h2">Ролик из видео в боте</h2>
      <p className="mt-1 text-sm text-muted">Выберите видео и стиль — панель сама найдёт лучшие куски и соберёт черновик до 60 с.</p>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        {businesses.length > 1 && (
          <label className="block"><span className="label">Бизнес</span>
            <select className="input !w-auto min-w-[140px]" value={business} disabled={running} onChange={(e) => { const b = e.target.value as Biz["id"]; setBusiness(b); setPicked([]); if (!langTouched) setLangRaw(languages?.[b] ?? "ru"); }}>
              {businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
        )}
        <label className="block"><span className="label">Язык речи</span>
          <select className="input !w-auto min-w-[140px]" value={speech} disabled={running} onChange={(e) => setSpeech(e.target.value as "lv" | "ru" | "en")}>
            <option value="lv">Latviešu</option><option value="ru">Русский</option><option value="en">English</option>
          </select>
        </label>
        <label className="block" title={t("montage.fromMat.captionLangHint")}><span className="label">{t("montage.fromMat.captionLang")}</span>
          <select className="input !w-auto min-w-[140px]" value={lang} disabled={running} onChange={(e) => setLang(e.target.value as "lv" | "ru" | "en")}>
            <option value="lv">Latviešu</option><option value="ru">Русский</option><option value="en">English</option>
          </select>
        </label>
      </div>
      {usable.length === 0 ? (
        <p className="mt-3 text-sm text-muted">Видео пока нет: пришлите их в бот материалов.</p>
      ) : (
        <ul className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3" aria-label="Видео из материалов">
          {usable.map((m) => {
            const n = picked.indexOf(m.id);
            return (
              <li key={m.id}>
                <label className={`flex cursor-pointer items-center gap-3 rounded-xl border p-2 ${n >= 0 ? "border-primary bg-primary/5" : "border-line"}`}>
                  <input type="checkbox" className="h-4 w-4" checked={n >= 0} disabled={running || (n < 0 && picked.length >= maxClips)} onChange={() => toggle(m.id)} aria-label={m.name} />
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={`/api/pool/${m.assetId}/thumb`} alt="" className="h-14 w-10 shrink-0 rounded object-cover bg-stone" loading="lazy" />
                  <span className="min-w-0 text-sm">
                    <span className="block truncate font-medium text-ink">{n >= 0 ? `${n + 1}. ` : ""}{m.name}</span>
                    <span className="block text-xs text-muted">{dur(m.durationSec)} · {size(m.bytes)} · {new Date(m.createdAt).toLocaleDateString("ru-RU")}</span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Стиль ролика">
        {MONTAGE_PRESETS.map((pr) => (
          <button key={pr.id} type="button" disabled={running} aria-pressed={styleId === pr.id} onClick={() => setStyleId(styleId === pr.id ? null : pr.id)}
            className={`chip min-h-[36px] border px-3 text-sm ${styleId === pr.id ? "border-primary bg-primary/10 text-ink" : "border-line bg-white hover:bg-stone-2"}`}>{pr.label}</button>
        ))}
      </div>
      <label className="mt-2 block"><span className="label">Что за ролик</span>
        <textarea className="input min-h-[64px]" value={brief} maxLength={1500} disabled={running} onChange={(e) => setBrief(e.target.value)} placeholder="О чём ролик и что важно показать. Стиль выше добавится к этому тексту." />
      </label>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button type="button" className="btn-primary min-h-[44px]" disabled={running || !picked.length || request.trim().length < 3} onClick={() => void start()}>
          {running ? "Собираю…" : `Собрать черновик из ${picked.length || "…"} видео`}
        </button>
        {single && <button type="button" className="btn-ghost min-h-[44px] border-2 border-ink font-semibold" disabled={running || !singleFits} onClick={() => void captionsOnly()} data-testid="from-materials-captions">{t("montage.fromMat.captionsOnly")}</button>}
        <span className="text-xs text-muted">{speech === "lv" ? t("montage.fromMat.hintLv") : t("montage.fromMat.hintOther")}</span>
      </div>
      {single && <p className="mt-1 text-xs text-muted" data-testid="from-materials-captions-hint">{singleFits ? t("montage.fromMat.captionsOnlyHint") : t("montage.fromMat.captionsTooBig", { mb: VIDEO_LIMITS.maxBytes / 1048576, seconds: VIDEO_LIMITS.maxTotalSeconds })}</p>}
      {local && <p className="mt-3 text-sm" role="status">{t("montage.fromMat.localClip", { i: local.clip, n: local.of })}{local.p ? ` · ${local.p.phase === "download" ? t("montage.fromMat.phaseDownload", { p: Math.round(local.p.progress * 100) }) : local.p.phase === "model-load" ? t("montage.fromMat.phaseLoad") : local.p.phase === "decode" ? t("montage.fromMat.phaseDecode") : t("montage.fromMat.phaseHear")}` : ""}. {t("montage.fromMat.keepTab")}</p>}
      {note && <p className="mt-3 text-sm text-muted" role="status" data-testid="asr-note">{note}</p>}
      {job?.status === "running" && <p className="mt-3 text-sm" role="status">{STAGE[job.stage] ?? job.stage}{job.note ? ` · ${job.note}` : ""} · {job.elapsedSec} с</p>}
      {job?.status === "done" && (
        <div className="mt-3 rounded-xl bg-ok/10 p-3 text-sm" role="status">
          <div className="font-semibold text-ink">Готово: «{job.result.title}», {Math.round(job.result.seconds)} с из {job.result.segments.length} кусков</div>
          <p className="mt-1 text-muted">{job.result.summary}</p>
          <button type="button" className="btn-primary mt-2 min-h-[44px]" onClick={() => router.push(job.result.url)}>Открыть в редакторе</button>
        </div>
      )}
      {(error || job?.status === "error") && <p role="alert" className="mt-3 text-sm text-bad-text">{error || (job as { message: string }).message}</p>}
    </section>
  );
}
