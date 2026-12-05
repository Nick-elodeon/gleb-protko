"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api, errorMessage } from "@/lib/api-client";
import { checkSources } from "@/lib/video-editor/limits";
import { probeVideoFile } from "@/lib/video-editor/client/media";
import { putFile, sourceKey } from "@/lib/video-editor/client/idb";
import { Icon } from "@/components/ui";

type Biz = { id: "polar" | "homestory"; name: string };
/** Per business: the brand style pack's montage style, output frame and music settings (`projectDefaults`). */
type Defaults = { style: unknown; frame: { format: string; fit: string; pan: number }; music: Record<string, unknown>; defaultTrack?: { id: string; name: string } | null };
type Props = { businesses: Biz[]; defaults: Record<string, Defaults>; languages?: Record<string, "lv" | "ru" | "en">; limits: { files: number; mb: number; seconds: number } };

/** The default track of the business (library) goes into a new project's music settings; nothing when none is set. */
function startMusicDoc(d?: Defaults) {
  return d?.defaultTrack ? { music: { name: d.defaultTrack.name.slice(0, 200), trackId: d.defaultTrack.id, ...d.music } } : {};
}

/** New project: pick up to 3 files (≤ 100 MB each, ≤ 60 s in total); every file becomes its own project. Nothing is uploaded. */
export function VideoStart({ businesses, defaults, languages, limits }: Props) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [business, setBusiness] = useState<Biz["id"]>(businesses[0].id);
  const [lang, setLangRaw] = useState<"lv" | "ru" | "en">(languages?.[businesses[0].id] ?? "ru");
  const [langTouched, setLangTouched] = useState(false);
  const setLang = (l: "lv" | "ru" | "en") => { setLangTouched(true); setLangRaw(l); };
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [drag, setDrag] = useState(false);

  async function pick(list: FileList | File[]) {
    const files = Array.from(list);
    setProblems([]);
    const first = checkSources(files.map((f) => ({ name: f.name, type: f.type, bytes: f.size })));
    if (first.length) { setProblems(first.map((p) => p.text)); return; }
    setBusy(true);
    try {
      const metas: Awaited<ReturnType<typeof probeVideoFile>>[] = [];
      for (const f of files) {
        try { metas.push(await probeVideoFile(f)); } catch (e) { setProblems([`«${f.name}»: ${errorMessage(e)}`]); return; }
      }
      const second = checkSources(files.map((f, i) => ({ name: f.name, type: f.type, bytes: f.size, seconds: metas[i].duration })));
      if (second.length) { setProblems(second.map((p) => p.text)); return; }
      let firstId = "";
      for (let i = 0; i < files.length; i++) {
        const f = files[i], m = metas[i];
        const doc = { speechLanguage: lang, duration: m.duration, cuts: [], words: [], cards: [], overlays: [], zooms: [], captionOff: [], style: defaults[business]?.style, frame: defaults[business]?.frame ?? { format: "source", fit: "cover", pan: 0.5 }, ...startMusicDoc(defaults[business]) };
        const r = await api<{ id: string }>("/api/video/projects", { method: "POST", body: { business, title: f.name.replace(/\.[^.]+$/, ""), source: { name: f.name, bytes: f.size, durationSec: m.duration }, language: lang, doc } });
        await putFile(sourceKey(r.id), f);
        firstId ||= r.id;
      }
      router.push(`/content/video/${firstId}`);
    } catch (e) {
      setProblems([errorMessage(e)]);
    } finally { setBusy(false); }
  }

  return (
    <section className="card p-4" aria-label="Новый ролик">
      <div className="flex flex-wrap items-end gap-3">
        {businesses.length > 1 && (
          <label className="block"><span className="label">Бизнес</span>
            <select className="input !w-auto min-w-[140px]" value={business} onChange={(e) => { const b = e.target.value as Biz["id"]; setBusiness(b); if (!langTouched) setLangRaw(languages?.[b] ?? "ru"); }}>
              {businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
        )}
        <label className="block"><span className="label">Язык речи в ролике</span>
          <select className="input !w-auto min-w-[140px]" value={lang} onChange={(e) => setLang(e.target.value as "lv" | "ru" | "en")}>
            <option value="lv">Latviešu</option><option value="ru">Русский</option><option value="en">English</option>
          </select>
        </label>
      </div>
      <div
        className={clsx("mt-3 flex flex-col items-center gap-2 rounded-xl border-2 border-dashed px-4 py-8 text-center transition-colors", drag ? "border-primary bg-primary/5" : "border-line")}
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); if (e.dataTransfer.files.length) void pick(e.dataTransfer.files); }}
      >
        <Icon name="reel" className="h-8 w-8 text-muted" />
        <button type="button" className="btn-primary min-h-[44px]" disabled={busy} onClick={() => input.current?.click()}>{busy ? "Читаю файлы…" : "Выбрать видео"}</button>
        <p className="text-xs text-muted">или перетащите сюда · до {limits.files} файлов, каждый до {limits.mb} МБ, в сумме до {limits.seconds} с · MP4, MOV, WebM</p>
        <input ref={input} type="file" accept="video/*" multiple hidden data-testid="video-input" aria-label="Видеофайл"
          onChange={(e) => { const l = e.target.files; if (l?.length) void pick(l); e.target.value = ""; }} />
      </div>
      {problems.length > 0 && (
        <ul role="alert" className="mt-3 space-y-1 text-sm text-bad-text" data-testid="video-problems">{problems.map((p, i) => <li key={i}>{p}</li>)}</ul>
      )}
    </section>
  );
}
