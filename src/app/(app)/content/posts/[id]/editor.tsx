"use client";
import { mediaUrl } from "@/lib/files/media-url";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Icon } from "@/components/ui";
import { Dialog } from "@/components/ui/dialog";
import { DateTimeField } from "@/components/ui/date-time-field";
import { NotConnected } from "@/components/ui/not-connected";
import { useToast } from "@/components/ui/toast";
import { api, errorMessage } from "@/lib/api-client";

type Field = { key: string; label: string; max: number; required?: boolean; multiline?: boolean };
type Tpl = { id: string; title: string; photo: "required" | "optional" | "none"; fields: Field[] };
type Frame = { template: string; assetId?: string | null; fields: Record<string, string> };
type Media = { id: string; kind: "image" | "video" | "audio"; key: string };
type VO = { removeSilence: boolean; maxDurationSec: number; captions: boolean; endCard: boolean; coverTitle?: string } | null;

const EVENT_TEXT: Record<string, string> = {
  created: "Создан", generated: "AI сгенерировал", regenerated: "AI переделал", rendered: "Отрендерен", preview_sent: "Превью в Telegram",
  approved: "Одобрен к публикации", scheduled: "Запланирован", rejected: "Отклонён", published: "Опубликован", publish_error: "Ошибка публикации",
  error: "Ошибка", edited: "Изменён вручную", edit_requested: "Запрошены правки", skip_publish: "Публикация пропущена",
};

export function PostEditor(props: {
  post: { id: string; format: "story" | "post" | "carousel" | "reel"; status: string; language: string; caption: string; hashtags: string[]; frames: Frame[]; brief: string; pillar: string | null; videoOptions: VO };
  outputs: Media[]; cover: string | null; sources: Media[]; templates: Tpl[];
  events: { id: string; type: string; message: string; actor: string; at: string }[];
  insights: { views: number; reach: number; saves: number; shares: number; likes: number; comments: number }[];
  scheduledAt?: string | null; stuck?: boolean; aiReady?: boolean;
}) {
  const { post } = props;
  const router = useRouter();
  const [frames, setFrames] = useState<Frame[]>(post.frames);
  const [caption, setCaption] = useState(post.caption);
  const [tags, setTags] = useState(post.hashtags.join(" "));
  const [vo, setVo] = useState<VO>(post.videoOptions);
  const [instruction, setInstruction] = useState("");
  const [when, setWhen] = useState<string | null>(post.status === "draft" ? props.scheduledAt ?? null : null);
  const toast = useToast();
  const [delOpen, setDelOpen] = useState(false);
  const [pubOpen, setPubOpen] = useState(false);
  const [pubUrl, setPubUrl] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [active, setActive] = useState(0);

  const working = ["generating", "publishing"].includes(post.status) && !props.stuck;
  useEffect(() => {
    if (!working) return;
    const t = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(t);
  }, [working, router]);
  useEffect(() => { setFrames(post.frames); setCaption(post.caption); setTags(post.hashtags.join(" ")); setVo(post.videoOptions); }, [post.frames, post.caption, post.hashtags, post.videoOptions]);

  const dirtyFrames = JSON.stringify(frames) !== JSON.stringify(post.frames) || JSON.stringify(vo) !== JSON.stringify(post.videoOptions);
  const dirtyText = caption !== post.caption || tags !== post.hashtags.join(" ");
  const published = post.status === "published";

  async function call(label: string, method: string, body?: unknown, okText?: string) {
    if (busy) return null;
    setBusy(label); setMsg(null);
    try {
      const j = await api<Record<string, any>>(`/api/posts/${post.id}`, { method, body });
      if (okText) setMsg({ ok: true, text: okText });
      router.refresh();
      return j;
    } catch (e) { setMsg({ ok: false, text: errorMessage(e) }); return null; } finally { setBusy(null); }
  }

  async function save() {
    await call("save", "PATCH", {
      ...(dirtyFrames ? { frames, ...(vo ? { videoOptions: vo } : {}) } : {}),
      caption, hashtags: tags.split(/\s+/).filter(Boolean).map((t) => (t.startsWith("#") ? t : `#${t}`)),
    }, dirtyFrames ? "Сохранено, перерисовываю…" : "Сохранено");
  }

  async function approve(w: string) {
    if (dirtyFrames || dirtyText) await save();
    const j = await call("approve", "POST", { action: "approve", when: w });
    if (j) setMsg({ ok: true, text: j.future ? `Запланировано на ${new Date(j.at).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" })}` : "Публикую…" });
  }

  const tplById = Object.fromEntries(props.templates.map((t) => [t.id, t]));
  const isStory = post.format === "story" || post.format === "reel";
  const images = props.outputs;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,420px)_1fr]">
      {/* ---------- preview */}
      <section className="space-y-3">
        <div className={clsx("relative mx-auto overflow-hidden rounded-[28px] border-[6px] border-ink bg-ink shadow-xl", isStory ? "aspect-[9/16] w-full max-w-[340px]" : "aspect-[4/5] w-full max-w-[400px]")}>
          {working && (
            <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-ink/85 text-center text-white">
              <div className="h-8 w-8 animate-spin rounded-full border-2 border-white/30 border-t-polar-ice" />
              <div className="text-sm font-bold">{post.status === "publishing" ? "Публикую в Instagram…" : post.format === "reel" ? "Слушаю речь… Монтирую… Почти готово" : "Пишу текст и собираю макет…"}</div>
            </div>
          )}
          {images[active]?.kind === "image" && <img src={mediaUrl(images[active])} alt="" className="h-full w-full object-cover" />}
          {images[active]?.kind === "video" && <video key={images[active].key} src={mediaUrl(images[active])} controls playsInline className="h-full w-full bg-black object-contain" />}
          {!images.length && !working && <div className="flex h-full items-center justify-center p-6 text-center text-sm text-white/70">Превью появится после генерации</div>}
        </div>
        {images.length > 1 && (
          <div className="flex justify-center gap-1.5">
            {images.map((m, i) => (
              <button key={m.id} onClick={() => setActive(i)} aria-label={`Кадр ${i + 1}`}
                className={clsx("h-14 w-10 overflow-hidden rounded-md border-2", i === active ? "border-primary" : "border-transparent opacity-70")}>
                {m.kind === "image" ? <img src={mediaUrl(m, "thumb")} alt="" className="h-full w-full object-cover" /> : <div className="flex h-full items-center justify-center bg-ink text-white"><Icon name="reel" className="h-4 w-4" /></div>}
              </button>
            ))}
          </div>
        )}
        {props.cover && (
          <div className="flex items-center justify-center gap-3 text-xs text-muted">
            <img src={`/api/files/${props.cover}`} alt="Обложка" className="h-24 rounded-md" /> Обложка Reels
          </div>
        )}
        {props.insights.length > 0 && (
          <div className="card grid grid-cols-3 gap-2 p-3 text-center text-xs">
            {[["Просмотры", "views"], ["Охват", "reach"], ["Сохр.", "saves"], ["Репосты", "shares"], ["Лайки", "likes"], ["Комм.", "comments"]].map(([l, k]) => (
              <div key={k}><div className="num text-base">{props.insights.reduce((s, i) => s + (i as Record<string, number>)[k], 0)}</div><div className="text-muted">{l}</div></div>
            ))}
          </div>
        )}
      </section>

      {/* ---------- controls */}
      <section className="space-y-4">
        {!published && (
          <div className="card space-y-3 p-4">
            <div className="flex flex-wrap gap-2">
              <button disabled={!!busy || working || !images.length} onClick={() => approve("now")} className="btn-primary">Опубликовать сейчас</button>
              <button disabled={!!busy || working || !images.length} onClick={() => approve("slot")} className="btn-ghost">В ближайший слот</button>
              <div className="flex w-full flex-wrap items-start gap-1.5 sm:w-auto">
                <DateTimeField value={when} onChange={setWhen} hint={false} className="w-full min-w-0 sm:w-[290px]" />
                <button disabled={!when || !!busy || working} onClick={() => approve(when!)} className="btn-ghost">Запланировать</button>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button disabled={!!busy} onClick={() => call("tg", "POST", { action: "send_preview" }, "Отправлено в Telegram")} className="btn-ghost"><Icon name="telegram" className="h-4 w-4" />Превью в Telegram</button>
              <button disabled={!!busy} onClick={() => call("reject", "POST", { action: "reject" }, "Отклонено")} className="btn-danger">Отклонить</button>
            </div>
            {post.format === "story" && <p className="text-xs text-muted">Опрос, ссылку и музыку Instagram API не ставит — если нужны, добавь в приложении после публикации.</p>}
            {msg && <p role="status" className={clsx("text-sm font-bold", msg.ok ? "text-ok-text" : "text-bad-text")}>{msg.text}</p>}
          </div>
        )}

        {props.stuck && (
          <div className="space-y-2">
            <NotConnected what={props.aiReady ? "Фоновая обработка (воркер)" : "AI-генерация"} manualAction="остановите задание и заполните текст и кадры ниже сами, затем скачайте файлы и опубликуйте вручную."
              href={props.aiReady ? "/settings#integrations" : "/settings#integrations"} hrefLabel="Что подключить" />
            <button type="button" disabled={!!busy} onClick={() => call("draft", "POST", { action: "to_draft" }, "Генерация остановлена: можно править вручную")} className="btn-primary">Остановить и править вручную</button>
          </div>
        )}
        {!props.aiReady && !props.stuck && post.status === "draft" && <NotConnected what="AI-генерация" manualAction="впишите подпись и тексты кадров сами; файлы можно скачать и опубликовать вручную." />}

        <div className="card space-y-3 p-4">
          <div className="h2">Попросить AI переделать</div>
          {!props.aiReady && <p className="text-xs text-muted">AI не подключён: переделка недоступна, правьте тексты вручную.</p>}
          <div className="flex gap-2">
            <input value={instruction} onChange={(e) => setInstruction(e.target.value)} className="input" placeholder="«Короче», «больше про сауну», «на русском», «сделай оффер на первый визит»…" />
            <button disabled={!!busy || working || !props.aiReady} onClick={() => call("regen", "POST", { action: "regenerate", instruction }, "Переделываю…")} className="btn-ghost shrink-0">Переделать</button>
          </div>
        </div>

        {post.format !== "story" && (
          <div className="card space-y-3 p-4">
            <div className="flex items-center justify-between"><div className="h2">Подпись</div><span className="num text-xs text-muted">{caption.length}/2200</span></div>
            <textarea value={caption} onChange={(e) => setCaption(e.target.value)} rows={8} className="input resize-y" />
            <div><label className="label">Хэштеги</label><input value={tags} onChange={(e) => setTags(e.target.value)} className="input" /></div>
          </div>
        )}

        {post.format === "reel" && vo && (
          <div className="card grid gap-3 p-4 sm:grid-cols-2">
            <div className="h2 sm:col-span-2">Монтаж</div>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={vo.removeSilence} onChange={(e) => setVo({ ...vo, removeSilence: e.target.checked })} />Вырезать паузы</label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={vo.endCard} onChange={(e) => setVo({ ...vo, endCard: e.target.checked })} />Финальная карточка</label>
            <label className="text-sm">Макс. длительность, с<input type="number" min={5} max={900} value={vo.maxDurationSec} onChange={(e) => setVo({ ...vo, maxDurationSec: Number(e.target.value) })} className="input mt-1" /></label>
          </div>
        )}

        <div className="space-y-3">
          {frames.map((f, i) => {
            const t = tplById[f.template];
            return (
              <div key={i} className="card space-y-3 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="chip bg-stone-2 text-ink">Кадр {i + 1}</span>
                  <select value={f.template} onChange={(e) => setFrames(frames.map((x, j) => (j === i ? { ...x, template: e.target.value } : x)))} className="input w-auto py-1.5">
                    {props.templates.map((tp) => <option key={tp.id} value={tp.id}>{tp.title}</option>)}
                  </select>
                  {frames.length > 1 && <button onClick={() => setFrames(frames.filter((_, j) => j !== i))} className="ml-auto text-xs font-bold text-bad-text">Удалить кадр</button>}
                </div>
                {t && t.photo !== "none" && props.sources.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {t.photo === "optional" && (
                      <button onClick={() => setFrames(frames.map((x, j) => (j === i ? { ...x, assetId: null } : x)))} className={clsx("h-14 w-11 rounded-md border-2 text-micro font-bold", !f.assetId ? "border-primary" : "border-line")}>без фото</button>
                    )}
                    {props.sources.filter((s) => s.kind !== "audio").map((s) => (
                      <button key={s.id} onClick={() => setFrames(frames.map((x, j) => (j === i ? { ...x, assetId: s.id } : x)))}
                        className={clsx("h-14 w-11 overflow-hidden rounded-md border-2", f.assetId === s.id ? "border-primary" : "border-transparent")}>
                        {s.kind === "image" ? <img src={mediaUrl(s, "thumb")} alt="" className="h-full w-full object-cover" /> : <div className="flex h-full items-center justify-center bg-ink text-white"><Icon name="reel" className="h-4 w-4" /></div>}
                      </button>
                    ))}
                  </div>
                )}
                {t?.fields.map((fd) => {
                  const v = f.fields[fd.key] ?? "";
                  const set = (val: string) => setFrames(frames.map((x, j) => (j === i ? { ...x, fields: { ...x.fields, [fd.key]: val } } : x)));
                  return (
                    <div key={fd.key}>
                      <div className="flex justify-between"><label className="label">{fd.label}{fd.required && " *"}</label><span className={clsx("num text-micro", v.length > fd.max ? "font-bold text-bad-text" : "text-muted")}>{v.length}/{fd.max}</span></div>
                      {fd.multiline || fd.max > 100
                        ? <textarea value={v} onChange={(e) => set(e.target.value)} rows={fd.multiline ? 3 : 2} className="input resize-y" />
                        : <input value={v} onChange={(e) => set(e.target.value)} className="input" />}
                    </div>
                  );
                })}
              </div>
            );
          })}
          {post.format !== "reel" && frames.length < (post.format === "post" ? 1 : 10) && props.templates[0] && (
            <button onClick={() => setFrames([...frames, { template: props.templates[props.templates.length > 1 ? 1 : 0].id, assetId: null, fields: {} }])} className="btn-ghost w-full">+ Добавить кадр</button>
          )}
        </div>

        {(dirtyFrames || dirtyText) && !published && (
          <div className="sticky bottom-20 z-20 flex items-center justify-between rounded-xl bg-ink px-4 py-3 text-white shadow-lg md:bottom-4">
            <span className="text-sm">Есть несохранённые изменения{dirtyFrames ? " — макет перерисуется" : ""}</span>
            <button disabled={!!busy} onClick={save} className="rounded-[10px] bg-polar-ice px-4 py-2 text-sm font-bold text-ink">Сохранить</button>
          </div>
        )}

        {(props.outputs.length > 0 || props.sources.length > 0) && (
          <div className="card space-y-2 p-4">
            <div className="h2">Файлы для ручной публикации</div>
            <div className="flex flex-wrap gap-2">
              {(props.outputs.length ? props.outputs : props.sources.filter((m) => m.kind !== "audio")).map((m, i) => (
                <a key={m.id} href={mediaUrl(m, "original")} download className="btn-ghost min-h-[40px] text-sm"><Icon name="down" className="h-4 w-4" />{m.kind === "video" ? "Видео" : "Кадр"} {i + 1}</a>
              ))}
            </div>
            <p className="text-xs text-muted">Скачайте файлы, опубликуйте в Instagram вручную и отметьте пост ниже.</p>
          </div>
        )}
        {!published && post.status !== "publishing" && (
          <div className="card space-y-2 p-4">
            <div className="h2">Опубликовано вручную</div>
            <p className="text-xs text-muted">Если вы выложили пост в Instagram сами, отметьте это: он попадёт в календарь как опубликованный.</p>
            <button type="button" className="btn-ghost" onClick={() => setPubOpen(true)}>Отметить как опубликованный</button>
          </div>
        )}
        {!["publishing", "published", "scheduled"].includes(post.status) && (
          <div><button type="button" className="btn-danger" onClick={() => setDelOpen(true)}>Удалить пост</button></div>
        )}
        <Dialog open={pubOpen} onClose={() => setPubOpen(false)} title="Пост опубликован вручную?" description="Статус изменится на «Опубликован». Автопубликации в Instagram не будет."
          footer={<><button type="button" className="btn-ghost" onClick={() => setPubOpen(false)}>Отмена</button><button type="button" className="btn-primary" disabled={!!busy} onClick={async () => { const r = await call("pub", "POST", { action: "mark_published", url: pubUrl.trim() }, "Отмечено: опубликован вручную"); if (r) setPubOpen(false); }}>Да, опубликован</button></>}>
          <label className="label" htmlFor="pub-url">Ссылка на пост (по желанию)</label>
          <input id="pub-url" className="input" inputMode="url" placeholder="https://www.instagram.com/p/..." value={pubUrl} onChange={(e) => setPubUrl(e.target.value)} data-autofocus />
          {msg && !msg.ok && <p role="alert" className="mt-2 text-sm font-semibold text-bad-text">{msg.text}</p>}
        </Dialog>
        <Dialog open={delOpen} onClose={() => setDelOpen(false)} title="Удалить пост?" description="Пост и его история будут удалены без возможности восстановления."
          footer={<><button type="button" className="btn-ghost" onClick={() => setDelOpen(false)}>Не удалять</button><button type="button" className="btn-danger" disabled={!!busy} onClick={async () => { setBusy("del"); try { await api(`/api/posts/${post.id}`, { method: "DELETE" }); toast.ok("Пост удалён"); router.push("/content/approvals"); } catch (e) { setMsg({ ok: false, text: errorMessage(e) }); setDelOpen(false); } finally { setBusy(null); } }}>Удалить</button></>}>
          {null}
        </Dialog>

        <details className="card p-4">
          <summary className="cursor-pointer text-sm font-bold">История и бриф</summary>
          {post.brief && <p className="mt-3 whitespace-pre-line rounded-lg bg-stone-2 p-3 text-sm">{post.brief}</p>}
          <ul className="mt-3 space-y-1.5 text-sm">
            {props.events.map((e) => (
              <li key={e.id} className="flex gap-3"><span className="num w-24 shrink-0 text-muted">{e.at}</span><span><b>{EVENT_TEXT[e.type] ?? e.type}</b>{e.message ? ` — ${e.message}` : ""} <span className="text-muted">· {e.actor}</span></span></li>
            ))}
          </ul>
        </details>
      </section>
    </div>
  );
}
