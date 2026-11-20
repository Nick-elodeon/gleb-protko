"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { useToast } from "@/components/ui/toast";
import { errorMessage } from "@/lib/api-client";
import { taskApi } from "./api";

type Item = { text: string; valueType: "check" | "number" | "text" | "photo"; required?: boolean; metricKey?: string; min?: number; max?: number; assigneeJob?: string };
type Sub = { title: string; assigneeJob?: string; dueOffsetDays?: number };
type Tpl = { key: string; title: string; business: "polar" | "homestory" | null; defaultAssigneeJob: string | null; dueOffsetMin: number | null; needsReview: boolean; items: Item[]; subtasks: Sub[]; active: boolean };

const JOBS = [["", "—"], ["owner", "Владелец"], ["admin", "Администратор"], ["manager", "Менеджер"], ["master", "Мастер"], ["smm", "SMM"]] as const;
const TYPES = [["check", "☐ Галочка"], ["number", "# Число"], ["text", "Aa Текст"], ["photo", "📷 Фото"]] as const;
const EMPTY: Tpl = { key: "", title: "", business: null, defaultAssigneeJob: null, dueOffsetMin: null, needsReview: false, items: [], subtasks: [], active: true };

export function TemplatesEditor({ initial, canEdit }: { initial: Tpl[]; canEdit: boolean }) {
  const [list, setList] = useState(initial);
  const [edit, setEdit] = useState<{ tpl: Tpl; isNew: boolean } | null>(null);
  const router = useRouter();
  const toast = useToast();
  const save = async () => {
    if (!edit) return;
    const { tpl, isNew } = edit;
    try {
      const body = { ...tpl, items: tpl.items.filter((i) => i.text.trim()), subtasks: tpl.subtasks.filter((s) => s.title.trim()) };
      const r = await taskApi<{ template: Tpl }>(isNew ? "/api/task-templates" : `/api/task-templates/${encodeURIComponent(tpl.key)}`, isNew ? "POST" : "PATCH", body);
      setList((l) => isNew ? [...l, r.template] : l.map((x) => (x.key === tpl.key ? r.template : x)));
      setEdit(null); toast.ok("Шаблон сохранён"); router.refresh();
    } catch (e) { toast.show({ text: errorMessage(e, "Не удалось сохранить шаблон"), tone: "bad" }); }
  };
  const toggle = async (t: Tpl) => {
    try { const r = await taskApi<{ template: Tpl }>(`/api/task-templates/${encodeURIComponent(t.key)}`, "PATCH", { active: !t.active }); setList((l) => l.map((x) => (x.key === t.key ? r.template : x))); }
    catch (e) { toast.show({ text: errorMessage(e), tone: "bad" }); }
  };
  if (edit) {
    const t = edit.tpl;
    const set = (p: Partial<Tpl>) => setEdit({ ...edit, tpl: { ...t, ...p } });
    const setItem = (i: number, p: Partial<Item>) => set({ items: t.items.map((x, j) => (j === i ? { ...x, ...p } : x)) });
    const setSub = (i: number, p: Partial<Sub>) => set({ subtasks: t.subtasks.map((x, j) => (j === i ? { ...x, ...p } : x)) });
    const num = (v: string) => (v.trim() === "" ? undefined : Number(v.replace(",", ".")));
    return (
      <form className="card space-y-4 p-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm">Название<input required className="input mt-1 w-full" value={t.title} onChange={(e) => set({ title: e.target.value })} /></label>
          <label className="text-sm">Ключ<input required disabled={!edit.isNew} className="input mt-1 w-full font-mono" placeholder="hs.measure" value={t.key} onChange={(e) => set({ key: e.target.value })} /></label>
          <label className="text-sm">Бизнес<select className="input mt-1 w-full" value={t.business ?? ""} onChange={(e) => set({ business: (e.target.value || null) as Tpl["business"] })}><option value="">Общий</option><option value="polar">Polar</option><option value="homestory">HomeStory</option></select></label>
          <label className="text-sm">Исполнитель по должности<select className="input mt-1 w-full" value={t.defaultAssigneeJob ?? ""} onChange={(e) => set({ defaultAssigneeJob: e.target.value || null })}>{JOBS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label className="text-sm">Срок через, мин<input inputMode="numeric" className="input mt-1 w-full" value={t.dueOffsetMin ?? ""} onChange={(e) => set({ dueOffsetMin: e.target.value ? Number(e.target.value) : null })} /></label>
          <label className="flex items-center gap-2 pt-6 text-sm"><input type="checkbox" checked={t.needsReview} onChange={(e) => set({ needsReview: e.target.checked })} /> Нужна проверка</label>
        </div>
        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold">Пункты</legend>
          {t.items.map((it, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2 rounded-lg bg-surface-sunken p-2 text-sm">
              <input className="input h-9 min-w-[180px] flex-1" placeholder="Текст пункта" value={it.text} onChange={(e) => setItem(i, { text: e.target.value })} aria-label="Текст пункта" />
              <select className="input h-9 w-auto" value={it.valueType} onChange={(e) => setItem(i, { valueType: e.target.value as Item["valueType"] })} aria-label="Тип">{TYPES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
              {it.valueType === "number" && <>
                <input className="input h-9 w-16" placeholder="мин" value={it.min ?? ""} onChange={(e) => setItem(i, { min: num(e.target.value) })} aria-label="Минимум" />
                <input className="input h-9 w-16" placeholder="макс" value={it.max ?? ""} onChange={(e) => setItem(i, { max: num(e.target.value) })} aria-label="Максимум" />
                <input className="input h-9 w-36 font-mono text-xs" placeholder="metric.key" value={it.metricKey ?? ""} onChange={(e) => setItem(i, { metricKey: e.target.value || undefined })} aria-label="Ключ метрики" />
              </>}
              <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={!!it.required} onChange={(e) => setItem(i, { required: e.target.checked })} /> обяз.</label>
              <button type="button" className="text-muted hover:text-bad-text" aria-label="Удалить пункт" onClick={() => set({ items: t.items.filter((_, j) => j !== i) })}>✕</button>
            </div>
          ))}
          <button type="button" className="text-sm text-primary" onClick={() => set({ items: [...t.items, { text: "", valueType: "check" }] })}>+ Пункт</button>
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold">Подзадачи</legend>
          {t.subtasks.map((st, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2 rounded-lg bg-surface-sunken p-2 text-sm">
              <input className="input h-9 min-w-[180px] flex-1" placeholder="Подзадача" value={st.title} onChange={(e) => setSub(i, { title: e.target.value })} aria-label="Название подзадачи" />
              <select className="input h-9 w-auto" value={st.assigneeJob ?? ""} onChange={(e) => setSub(i, { assigneeJob: e.target.value || undefined })} aria-label="Должность">{JOBS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
              <input className="input h-9 w-20" placeholder="+дн." value={st.dueOffsetDays ?? ""} onChange={(e) => setSub(i, { dueOffsetDays: e.target.value ? Number(e.target.value) : undefined })} aria-label="Срок через дней" />
              <button type="button" className="text-muted hover:text-bad-text" aria-label="Удалить подзадачу" onClick={() => set({ subtasks: t.subtasks.filter((_, j) => j !== i) })}>✕</button>
            </div>
          ))}
          <button type="button" className="text-sm text-primary" onClick={() => set({ subtasks: [...t.subtasks, { title: "" }] })}>+ Подзадача</button>
        </fieldset>
        <div className="flex gap-2"><button className="btn-primary min-h-[44px]">Сохранить</button><button type="button" className="btn-quiet min-h-[44px]" onClick={() => setEdit(null)}>Отмена</button></div>
      </form>
    );
  }
  return (
    <div className="space-y-3">
      {canEdit && <button type="button" className="btn-primary min-h-[44px]" onClick={() => setEdit({ tpl: { ...EMPTY }, isNew: true })}>Новый шаблон</button>}
      <ul className="card divide-y divide-line">
        {list.map((t) => (
          <li key={t.key} className={clsx("flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-sm", !t.active && "opacity-60")}>
            <span className="min-w-0 flex-1">
              <span className="font-semibold">{t.title}</span> <span className="font-mono text-xs text-muted">{t.key}</span>
              <span className="block text-caption text-muted">
                {t.business === "polar" ? "Polar" : t.business === "homestory" ? "HomeStory" : "Общий"}
                {t.items.length ? ` · пунктов ${t.items.length}` : ""}{t.items.some((i) => i.valueType === "photo" && i.required) ? " · обяз. фото" : ""}
                {t.subtasks.length ? ` · подзадач ${t.subtasks.length}` : ""}{t.needsReview ? " · с проверкой" : ""}
              </span>
            </span>
            {canEdit && <>
              <button type="button" className="btn-ghost min-h-[36px] text-sm" onClick={() => setEdit({ tpl: { ...t, items: [...t.items], subtasks: [...t.subtasks] }, isNew: false })}>Изменить</button>
              <button type="button" className="btn-quiet min-h-[36px] text-sm" onClick={() => toggle(t)}>{t.active ? "Выключить" : "Включить"}</button>
            </>}
          </li>
        ))}
      </ul>
    </div>
  );
}
