"use client";
import { useCallback, useEffect, useState } from "react";
import clsx from "clsx";
import { api } from "@/lib/api-client";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { ConfirmDialog } from "@/components/ui/confirm";
import { useToast } from "@/components/ui/toast";
import { KNOWLEDGE_KIND_LABEL, KNOWLEDGE_STATUS_LABEL, KNOWLEDGE_SOURCE_LABEL } from "@/lib/content/d/knowledge-labels";

type Entry = { id: string; kind: "document" | "rule" | "lesson"; title: string; content: string; status: "active" | "draft" | "archived"; source: string; updatedAt: string | null };
type Lesson = { id: string; rule: string; area: string; status: string; signalCount: number };
export type EntriesTab = "document" | "rule" | "lesson" | "design";

export function EntriesPanel({ business: biz, canWrite, tab }: { business: string; canWrite: boolean; tab: EntriesTab }) {
  const toast = useToast();
  const [items, setItems] = useState<Entry[] | null>(null);
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [edit, setEdit] = useState<Partial<Entry> | null>(null);
  const [del, setDel] = useState<Entry | null>(null);
  const [urlOpen, setUrlOpen] = useState(false);
  const load = useCallback(async () => {
    try {
      if (tab === "design") setLessons((await api<{ lessons: Lesson[] }>(`/api/content/knowledge?business=${biz}&view=lessons`)).lessons);
      else setItems((await api<{ items: Entry[] }>(`/api/content/knowledge?business=${biz}&kind=${tab}`)).items);
    } catch (e) { toast.error(e); }
  }, [biz, tab, toast]);
  useEffect(() => { setItems(null); void load(); }, [load]);

  return (
    <div className="space-y-4" data-testid="knowledge-entries">
      <p className="text-sm text-muted">Что знает ИИ о бренде: документы, правила и уроки. Только записи со статусом «Работает» попадают в подсказки для плана и постов.</p>
      {canWrite && tab !== "design" && <div className="flex flex-wrap gap-2">
        {tab === "document" && <button className="btn-ghost px-3" onClick={() => setUrlOpen(true)}>Из страницы сайта</button>}
        <button className="btn-primary px-3" onClick={() => setEdit({ kind: tab as Entry["kind"], status: "active", title: "", content: "" })}>Добавить</button>
      </div>}

      {tab === "design" ? (
        lessons.length ? <ul className="space-y-2">{lessons.map((l) => <li key={l.id} className="card p-3 text-sm"><p className="font-semibold">{l.rule}</p><p className="mt-1 text-xs text-muted">{l.status === "active" ? "Работает" : "Кандидат: ждёт решения владельца"} · сигналов: {l.signalCount}</p></li>)}</ul>
          : <EmptyState type="first" title="Уроков дизайна пока нет" text="Они появляются из правок слайдов в редакторе и только читаются здесь." />
      ) : items === null ? <EmptyState type="loading" rows={2} />
        : !items.length ? <EmptyState type="first" title={tab === "rule" ? "Правил пока нет" : tab === "lesson" ? "Уроков пока нет" : "Документов пока нет"} text={tab === "rule" ? "Правила — это «всегда» и «никогда»: например, «не обещаем лечебный эффект»." : tab === "lesson" ? "Урок — вывод из прошлых постов: что сработало, а что нет." : "Прайс, описание услуг, FAQ: то, из чего ИИ берёт факты."} />
        : (
          <ul className="grid gap-3 md:grid-cols-2">
            {items.map((e) => (
              <li key={e.id} className="card space-y-1.5 p-3 text-sm">
                <div className="flex items-start justify-between gap-2"><p className="font-semibold">{e.title}</p><span className={clsx("chip shrink-0", e.status === "active" ? "bg-ok/10 text-ok-text" : e.status === "draft" ? "bg-warn/10 text-warn-text" : "bg-stone-2 text-muted")}>{KNOWLEDGE_STATUS_LABEL[e.status]}</span></div>
                <p className="line-clamp-3 whitespace-pre-line text-muted">{e.content}</p>
                <p className="text-xs text-muted">{KNOWLEDGE_SOURCE_LABEL[e.source] ?? e.source}</p>
                {canWrite && <div className="flex gap-1"><button className="btn-quiet" onClick={() => setEdit(e)}>Править</button><button className="btn-quiet text-bad-text" onClick={() => setDel(e)}>Удалить</button></div>}
              </li>
            ))}
          </ul>
        )}

      {edit && <EditDialog init={edit} biz={biz} onClose={() => setEdit(null)} onSaved={async () => { setEdit(null); await load(); }} />}
      {urlOpen && <UrlDialog biz={biz} onClose={() => setUrlOpen(false)} onSaved={async () => { setUrlOpen(false); await load(); }} />}
      <ConfirmDialog open={!!del} onClose={() => setDel(null)} danger title="Удалить запись?" description={del?.title} confirmLabel="Удалить"
        onConfirm={async () => { if (!del) return; try { await api("/api/content/knowledge", { method: "POST", body: { action: "delete", id: del.id } }); toast.ok("Удалено"); setDel(null); await load(); } catch (e) { toast.error(e); } }} />
    </div>
  );
}

function EditDialog({ init, biz, onClose, onSaved }: { init: Partial<Entry>; biz: string; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [title, setTitle] = useState(init.title ?? ""), [content, setContent] = useState(init.content ?? ""), [status, setStatus] = useState(init.status ?? "active"), [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try {
      await api("/api/content/knowledge", { method: "POST", body: init.id ? { action: "update", id: init.id, title, content, status } : { action: "create", business: biz, kind: init.kind, title, content, status } });
      toast.ok("Сохранено"); onSaved();
    } catch (e) { toast.error(e); setBusy(false); }
  }
  return (
    <Dialog open onClose={onClose} size="lg" title={init.id ? "Править запись" : `Новая запись: ${KNOWLEDGE_KIND_LABEL[init.kind ?? "document"].toLowerCase()}`}
      footer={<><button className="btn-quiet min-h-[44px]" onClick={onClose}>Отмена</button><button className="btn-primary min-h-[44px]" disabled={busy || !title.trim()} onClick={save}>Сохранить</button></>}>
      <div className="space-y-3 text-sm">
        <label className="block"><span className="mb-1 block font-semibold">Название</span><input className="input" maxLength={160} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
        <label className="block"><span className="mb-1 block font-semibold">Текст</span><textarea className="input min-h-40" value={content} onChange={(e) => setContent(e.target.value)} /></label>
        <label className="block"><span className="mb-1 block font-semibold">Статус</span><select className="input" value={status} onChange={(e) => setStatus(e.target.value as Entry["status"])}>{Object.entries(KNOWLEDGE_STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      </div>
    </Dialog>
  );
}

function UrlDialog({ biz, onClose, onSaved }: { biz: string; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [url, setUrl] = useState("https://"), [busy, setBusy] = useState(false);
  return (
    <Dialog open onClose={onClose} title="Взять текст со страницы" description="Откроем страницу по ссылке и сохраним её текст черновиком. Проверьте и переведите в «Работает»."
      footer={<><button className="btn-quiet min-h-[44px]" onClick={onClose}>Отмена</button><button className="btn-primary min-h-[44px]" disabled={busy || url.length < 10} onClick={async () => {
        setBusy(true);
        try { await api("/api/content/knowledge", { method: "POST", body: { action: "importUrl", business: biz, url } }); toast.ok("Страница сохранена черновиком"); onSaved(); } catch (e) { toast.error(e); setBusy(false); }
      }}>{busy ? "Читаем…" : "Взять текст"}</button></>}>
      <input className="input" type="url" value={url} onChange={(e) => setUrl(e.target.value)} aria-label="Ссылка на страницу" />
    </Dialog>
  );
}
