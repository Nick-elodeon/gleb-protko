"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { useToast } from "@/components/ui/toast";
import { errorMessage } from "@/lib/api-client";
import { taskApi } from "./api";
import { t as tl } from "@/i18n";

type Item = { text: string; valueType: "check" | "number" | "text" | "photo"; required?: boolean; metricKey?: string; min?: number; max?: number; assigneeJob?: string };
type Sub = { title: string; assigneeJob?: string; dueOffsetDays?: number };
type Tpl = { key: string; title: string; business: "polar" | "homestory" | null; defaultAssigneeJob: string | null; dueOffsetMin: number | null; needsReview: boolean; items: Item[]; subtasks: Sub[]; active: boolean };

const JOBS = () => [["", "—"], ["owner", tl("tasks.templatesEditor.vladelec")], ["admin", tl("tasks.templatesEditor.administrator")], ["manager", tl("tasks.templatesEditor.menedzher")], ["master", tl("tasks.templatesEditor.master")], ["smm", "SMM"]] as const;
const TYPES = () => [["check", tl("tasks.templatesEditor.galochka")], ["number", tl("tasks.templatesEditor.chislo")], ["text", tl("tasks.templatesEditor.tekst")], ["photo", tl("tasks.templatesEditor.foto")]] as const;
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
      setEdit(null); toast.ok(tl("tasks.templatesEditor.shablonSohranen")); router.refresh();
    } catch (e) { toast.show({ text: errorMessage(e, tl("tasks.templatesEditor.neUdalosSohranitShablon")), tone: "bad" }); }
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
          <label className="text-sm">{tl("common.common.nazvanie")}<input required className="input mt-1 w-full" value={t.title} onChange={(e) => set({ title: e.target.value })} /></label>
          <label className="text-sm">{tl("tasks.templatesEditor.klyuch")}<input required disabled={!edit.isNew} className="input mt-1 w-full font-mono" placeholder="hs.measure" value={t.key} onChange={(e) => set({ key: e.target.value })} /></label>
          <label className="text-sm">{tl("common.more.biznes")}<select className="input mt-1 w-full" value={t.business ?? ""} onChange={(e) => set({ business: (e.target.value || null) as Tpl["business"] })}><option value="">{tl("tasks.templatesEditor.obschiy")}</option><option value="polar">Polar</option><option value="homestory">HomeStory</option></select></label>
          <label className="text-sm">{tl("tasks.templatesEditor.ispolnitelPoDolzhnosti")}<select className="input mt-1 w-full" value={t.defaultAssigneeJob ?? ""} onChange={(e) => set({ defaultAssigneeJob: e.target.value || null })}>{JOBS().map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label className="text-sm">{tl("tasks.templatesEditor.srokCherezMin")}<input inputMode="numeric" className="input mt-1 w-full" value={t.dueOffsetMin ?? ""} onChange={(e) => set({ dueOffsetMin: e.target.value ? Number(e.target.value) : null })} /></label>
          <label className="flex items-center gap-2 pt-6 text-sm"><input type="checkbox" checked={t.needsReview} onChange={(e) => set({ needsReview: e.target.checked })} />{tl("tasks.templatesEditor.nuzhnaProverka")}</label>
        </div>
        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold">{tl("tasks.templatesEditor.punkty")}</legend>
          {t.items.map((it, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2 rounded-lg bg-surface-sunken p-2 text-sm">
              <input className="input h-9 min-w-[180px] flex-1" placeholder={tl("tasks.common.tekstPunkta")} value={it.text} onChange={(e) => setItem(i, { text: e.target.value })} aria-label={tl("tasks.common.tekstPunkta")} />
              <select className="input h-9 w-auto" value={it.valueType} onChange={(e) => setItem(i, { valueType: e.target.value as Item["valueType"] })} aria-label={tl("tasks.templatesEditor.tip")}>{TYPES().map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
              {it.valueType === "number" && <>
                <input className="input h-9 w-16" placeholder={tl("tasks.templatesEditor.min")} value={it.min ?? ""} onChange={(e) => setItem(i, { min: num(e.target.value) })} aria-label={tl("tasks.templatesEditor.minimum")} />
                <input className="input h-9 w-16" placeholder={tl("tasks.templatesEditor.maks")} value={it.max ?? ""} onChange={(e) => setItem(i, { max: num(e.target.value) })} aria-label={tl("tasks.templatesEditor.maksimum")} />
                <input className="input h-9 w-36 font-mono text-xs" placeholder="metric.key" value={it.metricKey ?? ""} onChange={(e) => setItem(i, { metricKey: e.target.value || undefined })} aria-label={tl("tasks.templatesEditor.klyuchMetriki")} />
              </>}
              <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={!!it.required} onChange={(e) => setItem(i, { required: e.target.checked })} />{tl("tasks.templatesEditor.obyaz")}</label>
              <button type="button" className="text-muted hover:text-bad-text" aria-label={tl("tasks.templatesEditor.udalitPunkt")} onClick={() => set({ items: t.items.filter((_, j) => j !== i) })}>✕</button>
            </div>
          ))}
          <button type="button" className="text-sm text-primary" onClick={() => set({ items: [...t.items, { text: "", valueType: "check" }] })}>{tl("tasks.common.punkt")}</button>
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold">{tl("tasks.common.podzadachi")}</legend>
          {t.subtasks.map((st, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2 rounded-lg bg-surface-sunken p-2 text-sm">
              <input className="input h-9 min-w-[180px] flex-1" placeholder={tl("tasks.templatesEditor.podzadacha")} value={st.title} onChange={(e) => setSub(i, { title: e.target.value })} aria-label={tl("tasks.templatesEditor.nazvaniePodzadachi")} />
              <select className="input h-9 w-auto" value={st.assigneeJob ?? ""} onChange={(e) => setSub(i, { assigneeJob: e.target.value || undefined })} aria-label={tl("tasks.templatesEditor.dolzhnost")}>{JOBS().map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
              <input className="input h-9 w-20" placeholder={tl("tasks.templatesEditor.dn")} value={st.dueOffsetDays ?? ""} onChange={(e) => setSub(i, { dueOffsetDays: e.target.value ? Number(e.target.value) : undefined })} aria-label={tl("tasks.templatesEditor.srokCherezDney")} />
              <button type="button" className="text-muted hover:text-bad-text" aria-label={tl("tasks.templatesEditor.udalitPodzadachu")} onClick={() => set({ subtasks: t.subtasks.filter((_, j) => j !== i) })}>✕</button>
            </div>
          ))}
          <button type="button" className="text-sm text-primary" onClick={() => set({ subtasks: [...t.subtasks, { title: "" }] })}>{tl("tasks.templatesEditor.podzadacha2")}</button>
        </fieldset>
        <div className="flex gap-2"><button className="btn-primary min-h-[44px]">{tl("common.common.sohranit")}</button><button type="button" className="btn-quiet min-h-[44px]" onClick={() => setEdit(null)}>{tl("common.common.otmena")}</button></div>
      </form>
    );
  }
  return (
    <div className="space-y-3">
      {canEdit && <button type="button" className="btn-primary min-h-[44px]" onClick={() => setEdit({ tpl: { ...EMPTY }, isNew: true })}>{tl("tasks.templatesEditor.novyyShablon")}</button>}
      <ul className="card divide-y divide-line">
        {list.map((t) => (
          <li key={t.key} className={clsx("flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-sm", !t.active && "opacity-60")}>
            <span className="min-w-0 flex-1">
              <span className="font-semibold">{t.title}</span> <span className="font-mono text-xs text-muted">{t.key}</span>
              <span className="block text-caption text-muted">
                {t.business === "polar" ? "Polar" : t.business === "homestory" ? "HomeStory" : tl("tasks.templatesEditor.obschiy")}
                {t.items.length ? tl("tasks.templatesEditor.punktov", { length: t.items.length }) : ""}{t.items.some((i) => i.valueType === "photo" && i.required) ? tl("tasks.templatesEditor.obyazFoto") : ""}
                {t.subtasks.length ? tl("tasks.templatesEditor.podzadach", { length: t.subtasks.length }) : ""}{t.needsReview ? tl("tasks.templatesEditor.sProverkoy") : ""}
              </span>
            </span>
            {canEdit && <>
              <button type="button" className="btn-ghost min-h-[36px] text-sm" onClick={() => setEdit({ tpl: { ...t, items: [...t.items], subtasks: [...t.subtasks] }, isNew: false })}>{tl("tasks.templatesEditor.izmenit")}</button>
              <button type="button" className="btn-quiet min-h-[36px] text-sm" onClick={() => toggle(t)}>{t.active ? tl("tasks.templatesEditor.vyklyuchit") : tl("tasks.templatesEditor.vklyuchit")}</button>
            </>}
          </li>
        ))}
      </ul>
    </div>
  );
}
