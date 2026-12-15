"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, errorMessage } from "@/lib/api-client";
import { InfoTip } from "@/components/ui/info-tip";
import { t } from "@/i18n";
import { MediaPreview, MediaThumb, type PreviewItem } from "@/components/content/media-preview";
import { chipText, errorText, REMIX_STAGE, REMIX_VARIANT } from "@/lib/remix/copy";
import type { RemixRunDto } from "@/lib/remix/run";

type Biz = { id: "polar" | "homestory"; name: string };
type Lang = "lv" | "ru" | "en";
export type RemixSource = { id: string; assetId: string; name: string; bytes: number; durationSec: number | null; business: string | null; createdAt: string };
type Recipe = "A" | "B" | "C";

const size = (b: number) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1).replace(".", ",")} ГБ` : `${Math.round(b / 1024 ** 2)} МБ`);
const dur = (s: number | null) => (s ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}` : "—");
const sec = (n: number) => `${Math.round(n)} с`;
const SPEECH: Record<string, string> = {
  transcribed: "Речь расшифрована: в версиях есть титры.",
  blocked_polar: "Речь Polar в ИИ не отправляется: версии без титров, их можно добавить в редакторе.",
  blocked_gate: "Материал закрыт для ИИ (люди, дети или особые данные): версии без титров.",
  off: "Речь не расшифровывалась: версии без титров.",
  no_speech: "Речи в видео нет.",
  unavailable: "ИИ сейчас недоступен: версии собраны без титров.",
};

function Choice<T extends string>({ label, value, options, onChange, disabled }: { label: string; value: T; options: Array<[T, string]>; onChange: (v: T) => void; disabled?: boolean }) {
  return (
    <div role="group" aria-label={label}>
      <span className="label">{label}</span>
      <div className="flex flex-wrap gap-1.5">
        {options.map(([v, text]) => (
          <button key={v} type="button" disabled={disabled} aria-pressed={value === v} onClick={() => onChange(v)}
            className={`chip min-h-[36px] border px-3 text-sm ${value === v ? "border-primary bg-primary/10 text-ink" : "border-line bg-white hover:bg-stone-2"}`}>{text}</button>
        ))}
      </div>
    </div>
  );
}

/** «Ремикс»: pick an own video, choose what to change, the worker builds the versions; each opens in the editor. */
export function RemixStudio({ businesses, sources, runs: initialRuns, languages, preselect }: { businesses: Biz[]; sources: RemixSource[]; runs: RemixRunDto[]; languages?: Record<string, Lang>; preselect?: string }) {
  const router = useRouter();
  const pre = preselect ? sources.find((m) => m.id === preselect || m.assetId === preselect) ?? null : null;
  const [business, setBusiness] = useState<Biz["id"]>(businesses.find((b) => b.id === pre?.business)?.id ?? businesses[0].id);
  const [picked, setPicked] = useState<string | null>(pre?.id ?? null);
  const [recipes, setRecipes] = useState<Recipe[]>(["A", "B", "C"]);
  const [captions, setCaptions] = useState<"auto" | "on" | "off">("auto");
  const [order, setOrder] = useState<"auto" | "original">("auto");
  const [pauses, setPauses] = useState<"keep" | "trim">("keep");
  const [aiSpeech, setAiSpeech] = useState(false);
  const [runs, setRuns] = useState<RemixRunDto[]>(initialRuns);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const usable = sources.filter((m) => !m.business || m.business === business);
  /** owner 15.12: a tap on the thumbnail opens the video large (← → through this list, «Выбрать» takes it) */
  const [at, setAt] = useState<number | null>(null);
  const previewItems: PreviewItem[] = usable.map((m) => ({ key: m.id, kind: "video", name: m.name, poster: `/api/pool/${m.assetId}/thumb`, src: `/api/pool/${m.assetId}/original`, infoId: m.id, durationSec: m.durationSec, bytes: m.bytes, createdAt: m.createdAt }));
  const active = runs.find((r) => r.status === "queued" || r.status === "running") ?? null;
  const toggleRecipe = (r: Recipe) => setRecipes((list) => (list.includes(r) ? (list.length > 2 ? list.filter((x) => x !== r) : list) : [...list, r].sort() as Recipe[]));

  useEffect(() => {
    if (!active) return;
    timer.current = setInterval(async () => {
      try {
        const { run } = await api<{ run: RemixRunDto }>(`/api/video/remix/${active.id}`);
        setRuns((list) => list.map((r) => (r.id === run.id ? run : r)));
      } catch (e) { setError(errorMessage(e)); }
    }, 3000);
    return () => { if (timer.current) clearInterval(timer.current); timer.current = null; };
  }, [active?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function start() {
    if (!picked) return;
    setError(""); setBusy(true);
    try {
      const { run } = await api<{ run: RemixRunDto }>("/api/video/remix", {
        method: "POST",
        body: { business, materialId: picked, language: languages?.[business], aiSpeech, options: { recipes, captions, order, pauses } },
      });
      setRuns((list) => [run, ...list]);
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }

  const running = Boolean(active) || busy;
  return (
    <div className="space-y-5">
      <section className="card p-4" aria-label="Новый ремикс" data-testid="remix-new">
        <h2 className="h2">1. Видео</h2>
        {businesses.length > 1 && (
          <label className="mt-2 block"><span className="label">Бизнес</span>
            <select className="input !w-auto min-w-[140px]" value={business} disabled={running} onChange={(e) => { setBusiness(e.target.value as Biz["id"]); setPicked(null); }}>
              {businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
        )}
        {usable.length === 0 ? (
          <p className="mt-3 text-sm text-muted">Своих видео от 8 секунд пока нет: пришлите их в бот материалов.</p>
        ) : (
          <ul className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3" aria-label="Свои видео из материалов">
            {usable.map((m, i) => (
              <li key={m.id} className={`flex items-center gap-2 rounded-xl border p-1.5 ${picked === m.id ? "border-primary bg-primary/5" : "border-line"}`}>
                {/* the thumbnail only looks (preview); the radio with the name picks */}
                <button type="button" className="shrink-0 rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary" onClick={() => setAt(i)} aria-label={t("montage.preview.open", { name: m.name })} data-testid="remix-preview">
                  <MediaThumb poster={`/api/pool/${m.assetId}/thumb`} video={`/api/pool/${m.assetId}/original`} className="h-16 w-12 rounded" />
                </button>
                <label className="flex min-h-[44px] min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-lg p-1 hover:bg-stone-2">
                  <input type="radio" name="remix-source" className="h-4 w-4 shrink-0" checked={picked === m.id} disabled={running} onChange={() => setPicked(m.id)} aria-label={m.name} />
                  <span className="min-w-0 text-sm">
                    <span className="block truncate font-medium text-ink">{m.name}</span>
                    <span className="block text-xs text-muted">{dur(m.durationSec)} · {size(m.bytes)} · {new Date(m.createdAt).toLocaleDateString("ru-RU")}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}

        <MediaPreview items={previewItems} at={at} onAt={setAt} picked={(it) => picked === it.key}
          blocked={() => (running ? t("montage.preview.busy") : null)}
          onToggle={(it) => { if (!running) setPicked((p) => (p === it.key ? null : it.key)); }} />

        <h2 className="h2 mt-5">2. Что поменять в монтаже</h2>
        <p className="mt-1 text-sm text-muted">Только настоящие правки: кусок, длина, порядок, титры.
          <InfoTip text="Скорость, кадр и звук не подкручиваются: никаких приёмов против распознавания повторов." label="Что не меняется" />
        </p>
        <div className="mt-3 space-y-3">
          <div role="group" aria-label="Версии">
            <span className="label">Версии (минимум две)</span>
            <div className="grid gap-2 sm:grid-cols-3">
              {(["A", "B", "C"] as Recipe[]).map((r) => (
                <label key={r} className={`flex cursor-pointer items-start gap-2 rounded-xl border p-2 text-sm ${recipes.includes(r) ? "border-primary bg-primary/5" : "border-line"}`}>
                  <input type="checkbox" className="mt-0.5 h-4 w-4" checked={recipes.includes(r)} disabled={running || (recipes.includes(r) && recipes.length <= 2)} onChange={() => toggleRecipe(r)} />
                  <span><span className="block font-semibold text-ink">{REMIX_VARIANT[r].name}</span><span className="block text-xs text-muted">{REMIX_VARIANT[r].text}</span></span>
                </label>
              ))}
            </div>
          </div>
          <Choice label="Титры" value={captions} disabled={running} onChange={setCaptions} options={[["auto", "Как решит версия"], ["on", "Во всех версиях"], ["off", "Без титров"]]} />
          <Choice label="Порядок сцен" value={order} disabled={running} onChange={setOrder} options={[["auto", "Как решит версия"], ["original", "Как снято"]]} />
          <Choice label="Паузы" value={pauses} disabled={running} onChange={setPauses} options={[["keep", "Оставить"], ["trim", "Обрезать длинные"]]} />
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5 h-4 w-4" checked={aiSpeech} disabled={running} onChange={(e) => setAiSpeech(e.target.checked)} />
            <span>Расшифровать речь для титров: клиентов и здоровья в видео нет.
              <InfoTip text="Звук уходит в расшифровку ИИ только с этой галочки. Видео Polar и материалы с людьми без разрешения, детьми или особыми данными не расшифровываются. Куски выбираются без ИИ." label="Что уйдёт в ИИ" />
            </span>
          </label>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button type="button" className="btn-primary min-h-[44px]" disabled={running || !picked || recipes.length < 2} onClick={() => void start()} data-testid="remix-start">
            {running ? "Собираю…" : `Собрать ${recipes.length} версии`}
          </button>
          <span className="text-xs text-muted">{aiSpeech ? "Расшифровка платная: обычно несколько центов. " : ""}Займёт 1–5 минут.</span>
        </div>
        {error && <p role="alert" className="mt-3 text-sm text-bad-text">{error}</p>}
      </section>

      <section aria-label="Ремиксы">
        <h2 className="h2 mb-2">Ремиксы</h2>
        {runs.length === 0 ? (
          <p className="card p-4 text-sm text-muted">Ремиксов пока нет.</p>
        ) : (
          <ul className="space-y-3" data-testid="remix-runs">
            {runs.map((r) => (
              <li key={r.id} className={`card rail rail-${r.business} p-4`}>
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-semibold text-ink">{businesses.find((b) => b.id === r.business)?.name ?? r.business}</span>
                  <span className="text-muted">{new Date(r.createdAt).toLocaleString("ru-RU")}</span>
                  {(r.status === "queued" || r.status === "running") && <span className="chip bg-stone text-ink" role="status">{REMIX_STAGE[r.stage] ?? r.stage} · {r.progress}%</span>}
                  {r.status === "failed" && <span className="chip bg-bad/10 text-bad-text">Не получилось</span>}
                  {r.status === "done" && <span className="chip bg-ok/10 text-ok-text">Готово</span>}
                </div>
                {r.status === "failed" && <p className="mt-1 text-sm text-bad-text">{errorText(r.error)}</p>}
                {r.speech && SPEECH[r.speech] && r.status !== "failed" && <p className="mt-1 text-xs text-muted">{SPEECH[r.speech]}</p>}
                {r.variants.length > 0 && (
                  <ul className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {r.variants.map((v) => (
                      <li key={v.recipe} className="rounded-xl border border-line p-3">
                        <div className="font-semibold text-ink">{v.name} · {sec(v.durationSec)}</div>
                        <div className="text-xs text-muted">{v.text}</div>
                        {v.previewUrl && (
                          <video src={v.previewUrl} controls preload="metadata" playsInline className="mt-2 aspect-[9/16] w-full max-w-[220px] rounded-lg bg-black" />
                        )}
                        <div className="mt-2 flex flex-wrap gap-1">{v.chips.map((c, i) => <span key={i} className="chip bg-stone text-xs text-ink">{chipText(c as never)}</span>)}</div>
                        {v.hook && <p className="mt-1 text-xs text-muted">Крючок: «{v.hook}»</p>}
                        {v.error && <p className="mt-1 text-xs text-bad-text">{errorText(v.error)}</p>}
                        {v.projectUrl && <button type="button" className="btn-primary mt-2 min-h-[40px]" onClick={() => router.push(v.projectUrl!)}>Открыть в редакторе</button>}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-xs text-muted">Версии лежат во вкладке <Link href="/content/video" className="underline">«Монтаж»</Link> как черновики и в материалах этого бизнеса. Ничего не публикуется само.</p>
      </section>
    </div>
  );
}
