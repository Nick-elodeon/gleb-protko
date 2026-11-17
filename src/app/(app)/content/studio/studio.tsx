"use client";
import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Icon } from "@/components/ui";
import { NotConnected } from "@/components/ui/not-connected";
import { fmtDateTime } from "@/components/ui/datetime";
import { api, errorMessage } from "@/lib/api-client";
import { CarouselForm, type Preset } from "./carousel-form";

/** `thumb` — small private preview of a pool material (/api/pool/…/thumb); `src` — full view (pool preview or public file). */
type A = { id: string; kind: "image" | "video" | "audio"; key: string; thumb?: string | null; src?: string; description: string | null; transcript: string | null; durationSec: number | null; source: string; createdAt: string };
type Idea = { id: string; title: string; format: "story" | "post" | "carousel" | "reel"; hook: string; cta: string; pillar: string };

const FORMATS = [
  { id: "story", label: "Сторис", hint: "1–5 кадров 9:16" },
  { id: "post", label: "Пост", hint: "1 кадр 4:5 + подпись" },
  { id: "carousel", label: "Карусель", hint: "4–8 слайдов" },
  { id: "reel", label: "Reels", hint: "видео → монтаж" },
] as const;

export function Studio({ assets: initial, ideas, initialIdea, defaultBusiness = "polar", aiReady = true, slot = null, carousel = null, initialPreset = null }: { initialPreset?: string | null; assets: A[]; ideas: Idea[]; initialIdea: Idea | null; defaultBusiness?: "polar" | "homestory"; aiReady?: boolean; slot?: { at: string | null; format: Idea["format"] | null } | null; carousel?: { presets: Preset[]; geminiReady: boolean; voice?: boolean; readiness: Record<string, { ready: boolean; done: number; required: number; missing: string[] }> } | null }) {
  const router = useRouter();
  const [business, setBusiness] = useState<"polar" | "homestory">(defaultBusiness);
  const [assets, setAssets] = useState(initial);
  const [selected, setSelected] = useState<string[]>([]);
  const [format, setFormat] = useState<Idea["format"]>(initialIdea?.format ?? slot?.format ?? "story");
  const [language, setLanguage] = useState<"lv" | "ru" | "en">("lv");
  const [brief, setBrief] = useState(initialIdea ? `${initialIdea.title}. Хук: ${initialIdea.hook}. Призыв: ${initialIdea.cta}` : "");
  const [ideaId, setIdeaId] = useState<string | null>(initialIdea?.id ?? null);
  const [uploading, setUploading] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const selectedAssets = useMemo(() => selected.map((id) => assets.find((a) => a.id === id)).filter(Boolean) as A[], [selected, assets]);
  const needsVideo = format === "reel" && !selectedAssets.some((a) => a.kind === "video");

  async function upload(files: FileList | File[]) {
    const list = Array.from(files);
    if (!list.length) return;
    setError(null); setUploading((n) => n + list.length);
    for (const f of list) {
      const fd = new FormData();
      fd.append("files", f);
      fd.append("business", business);
      const r = await fetch("/api/assets", { method: "POST", body: fd });
      const j = await r.json().catch(() => ({}));
      setUploading((n) => n - 1);
      if (!r.ok) { setError(j.error ?? `Не удалось загрузить ${f.name}`); continue; }
      for (const a of j.assets as { id: string; kind: A["kind"] }[]) {
        const key = ""; // filled after refresh; preview via object URL meanwhile
        const preview: A = { id: a.id, kind: a.kind, key, description: null, transcript: null, durationSec: null, source: "web", createdAt: new Date().toISOString() };
        (preview as A & { local?: string }).local = URL.createObjectURL(f);
        setAssets((prev) => [preview, ...prev]);
        setSelected((prev) => [...prev, a.id]);
      }
    }
    router.refresh();
  }

  async function create() {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const j = await api<{ id: string }>("/api/posts", { method: "POST", body: { format, language, brief, assetIds: selected, ideaId, business, autoGenerate: aiReady, scheduledAt: slot?.at ?? undefined } });
      router.push(`/content/posts/${j.id}`);
    } catch (e) { setError(errorMessage(e)); setBusy(false); }
  }

  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_360px]">
      <div className="space-y-4">
        <div
          onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); upload(e.dataTransfer.files); }}
          onClick={() => fileRef.current?.click()}
          role="button" tabIndex={0}
          className={clsx("flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-8 text-center transition",
            drag ? "border-primary bg-primary/10" : "border-line bg-white hover:border-primary/50")}>
          <Icon name="plus" className="h-7 w-7 text-primary" />
          <div className="mt-2 font-bold">Перетащи фото и видео или нажми, чтобы выбрать</div>
          <div className="text-xs text-muted">JPG, PNG, MP4, MOV · до 500 МБ · большие видео грузи здесь, а не в Telegram</div>
          {uploading > 0 && <div className="mt-2 text-sm font-bold text-primary">Загружаю… осталось {uploading}</div>}
          <input ref={fileRef} type="file" multiple accept="image/*,video/*" hidden onChange={(e) => e.target.files && upload(e.target.files)} />
        </div>

        {assets.length === 0 ? (
          <div className="card p-8 text-center text-sm text-muted">Пока тихо. Пришли фото, видео или голосовое в Telegram-бот — или загрузи выше.</div>
        ) : (
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 xl:grid-cols-5">
            {assets.filter((a) => a.kind !== "audio").map((a) => {
              const idx = selected.indexOf(a.id);
              const local = (a as A & { local?: string }).local;
              const src = local ?? a.thumb ?? a.src ?? (a.key ? `/api/files/${a.key}` : "");
              const still = Boolean(!local && a.thumb); // a pool preview is a JPEG even for a video
              return (
                <button key={a.id} type="button" onClick={() => toggle(a.id)} title={a.description ?? ""}
                  className={clsx("group relative aspect-[4/5] overflow-hidden rounded-lg bg-stone-2 ring-offset-2 transition", idx >= 0 ? "ring-2 ring-primary" : "hover:opacity-90")}>
                  {(a.kind === "image" || (a.kind === "video" && still)) && src && <img src={src} alt={a.description ?? ""} loading="lazy" className="h-full w-full object-cover" />}
                  {a.kind === "video" && !still && src && <video src={src} muted playsInline preload="metadata" className="h-full w-full object-cover" />}
                  {a.kind === "video" && <span className="absolute bottom-1.5 left-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-bold text-white">▶ {a.durationSec ? `${Math.round(a.durationSec)} с` : "видео"}</span>}
                  {a.source === "telegram" && <span className="absolute right-1.5 top-1.5 rounded-full bg-white/90 p-1 text-primary"><Icon name="telegram" className="h-3 w-3" /></span>}
                  {idx >= 0 && <span className="absolute left-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-primary text-xs font-bold text-white">{idx + 1}</span>}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <aside className="space-y-4 lg:sticky lg:top-6 lg:self-start">
        <div className="card space-y-4 p-4">
          <div className="h2">Сделать из этого</div>
          {slot?.at && <p className="rounded-lg bg-primary/10 px-3 py-2 text-xs text-ink-2">Слот календаря: <b>{fmtDateTime(slot.at, { year: true })}</b> по Риге{slot.format ? `, формат подставлен` : ""}. Пост создастся черновиком на это время.</p>}
          {!aiReady && <NotConnected what="AI-генерация" manualAction="пост создаётся пустым черновиком: вы вставляете текст и кадры сами и отмечаете «Опубликовано вручную»." />}
          <div className="grid grid-cols-2 gap-2">
            {FORMATS.map((f) => (
              <button key={f.id} type="button" onClick={() => setFormat(f.id)}
                className={clsx("rounded-[10px] border p-2.5 text-left transition", format === f.id ? "border-primary bg-primary/10" : "border-line hover:bg-stone-2")}>
                <div className="flex items-center gap-1.5 text-sm font-bold"><Icon name={f.id} className="h-4 w-4" />{f.label}</div>
                <div className="text-[11px] text-muted">{f.hint}</div>
              </button>
            ))}
          </div>
          <div>
            <span className="label">Бизнес</span>
            <div className="flex gap-1.5">
              {(["polar", "homestory"] as const).map((b) => (
                <button key={b} type="button" onClick={() => setBusiness(b)} className={clsx("chip border px-3 py-1.5", business === b ? "border-primary bg-primary text-white" : "border-line bg-white")}>{b === "polar" ? "Polar" : "HomeStory"}</button>
              ))}
            </div>
          </div>
          <div>
            <span className="label">Язык</span>
            <div className="flex gap-1.5">
              {(["lv", "ru", "en"] as const).map((l) => (
                <button key={l} type="button" onClick={() => setLanguage(l)} className={clsx("chip border px-3 py-1.5 uppercase", language === l ? "border-primary bg-primary text-white" : "border-line bg-white")}>{l}</button>
              ))}
            </div>
          </div>
          {carousel && format === "carousel" ? (
            <CarouselForm business={business} language={language} ideaId={ideaId} assetIds={selected} presets={carousel.presets} initialBrief={brief} aiReady={aiReady}
              geminiReady={carousel.geminiReady} voice={carousel.voice} readiness={carousel.readiness} scheduledAt={slot?.at} initialPreset={initialPreset ?? undefined} />
          ) : (
            <>
          <div>
            <label className="label" htmlFor="brief">Бриф</label>
            <textarea id="brief" value={brief} onChange={(e) => setBrief(e.target.value)} rows={4} className="input resize-y"
              placeholder="О чём контент: событие, оффер, настроение. Без выдуманных цен — AI использует только то, что здесь написано." />
          </div>
          <div className="text-xs text-muted">Выбрано материалов: <b className="text-ink">{selected.length}</b>{needsVideo && <span className="text-warn"> · для Reels выбери видео</span>}</div>
          {error && <p role="alert" className="text-sm font-semibold text-bad">{error}</p>}
          <button disabled={busy || needsVideo || uploading > 0} onClick={create} className="btn-primary w-full">
            {busy ? "Создаю…" : aiReady ? "Сгенерировать" : "Создать черновик вручную"}
          </button>
            </>
          )}
        </div>

        {ideas.length > 0 && (
          <div className="card p-4">
            <div className="h2 mb-2">Идеи из плейбука</div>
            <div className="max-h-72 space-y-1 overflow-auto pr-1">
              {ideas.map((i) => (
                <button key={i.id} type="button" onClick={() => { setFormat(i.format); setBrief(`${i.title}. Хук: ${i.hook}. Призыв: ${i.cta}`); setIdeaId(i.id); }}
                  className={clsx("block w-full rounded-lg px-2.5 py-2 text-left text-sm hover:bg-stone-2", ideaId === i.id && "bg-primary/10")}>
                  <span className="font-bold">{i.title}</span>
                  <span className="ml-1.5 text-xs text-muted">{FORMATS.find((f) => f.id === i.format)?.label}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
