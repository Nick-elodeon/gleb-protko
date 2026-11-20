"use client";
import { useState } from "react";
import clsx from "clsx";
import { Icon } from "@/components/ui";
import { useToast } from "@/components/ui/toast";
import { EntityFiles } from "@/components/activity";
import { errorMessage } from "@/lib/api-client";
import { taskApi } from "./api";
import type { Person } from "./types";
import { t } from "@/i18n";

export type ChecklistItemV = {
  id: string; text: string; valueType: "check" | "number" | "text" | "photo"; required: boolean; min: string | null; max: string | null;
  value: unknown; done: boolean; outOfRange: boolean; photoCount: number; assigneeId: string | null; dueAt: string | null; metricKey: string | null;
};

const TYPE_LABEL = { get check() { return t("tasks.checklist.galochka"); }, get number() { return t("tasks.checklist.chislo"); }, get text() { return t("tasks.checklist.aaTekst"); }, get photo() { return t("tasks.checklist.foto"); } } as const;

/** Чек-лист 2/4: check · number (min…max, out of range highlighted) · text · photo (done by an attachment). */
export function Checklist({ taskId, items, people, canWrite, onChanged, focusId }: {
  taskId: string; items: ChecklistItemV[]; people: Person[]; canWrite: boolean; onChanged: () => void; focusId?: string | null;
}) {
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState("");
  const [type, setType] = useState<ChecklistItemV["valueType"]>("check");
  const [required, setRequired] = useState(false);
  const [photoFor, setPhotoFor] = useState<string | null>(null);
  const done = items.filter((i) => i.done).length;
  const call = async (method: string, body?: unknown, q = "") => {
    try { await taskApi(`/api/tasks/${taskId}/checklist${q}`, method, body); onChanged(); }
    catch (e) { toast.show({ text: errorMessage(e, t("tasks.checklist.neUdalosSohranitPunkt")), tone: "bad" }); }
  };
  return (
    <section aria-label={t("tasks.checklist.chekList")}>
      <h3 className="mb-1 flex items-center gap-2 text-sm font-semibold">
        {t("tasks.checklist.chekList2")}<span className="num font-normal text-muted">{done}/{items.length}</span>
        {items.length > 0 && <span className="h-1.5 w-20 overflow-hidden rounded-full bg-surface-sunken"><span className="block h-full bg-ok" style={{ width: `${(done / items.length) * 100}%` }} /></span>}
      </h3>
      <ul className="space-y-0.5">
        {items.map((i) => (
          <li key={i.id} id={`ci-${i.id}`} className={clsx("group rounded-lg px-1 py-1 transition-colors", focusId === i.id && "bg-warn/15 ring-2 ring-warn")}>
            <div className="flex min-h-[32px] items-center gap-2 text-sm">
              {i.valueType === "check" && (
                <input type="checkbox" className="h-4 w-4" checked={i.done} disabled={!canWrite} aria-label={i.text}
                  onChange={(e) => call("PATCH", { itemId: i.id, done: e.target.checked })} />
              )}
              {i.valueType === "photo" && (
                <button type="button" disabled={!canWrite} onClick={() => setPhotoFor(photoFor === i.id ? null : i.id)}
                  className={clsx("flex h-6 w-6 items-center justify-center rounded border", i.done ? "border-ok bg-ok/10 text-ok-text" : "border-line text-muted")} aria-label={t("tasks.checklist.foto2", { text: i.text })}>
                  <Icon name="camera" className="h-3.5 w-3.5" />
                </button>
              )}
              {(i.valueType === "number" || i.valueType === "text") && <span className={clsx("w-4 text-center text-xs", i.done ? "text-ok-text" : "text-muted")}>{i.done ? "✓" : i.valueType === "number" ? "#" : "Aa"}</span>}
              <span className={clsx("min-w-0 flex-1", i.done && i.valueType === "check" && "text-muted line-through")}>
                {i.text}
                {i.required && !i.done && <span className="ml-1 text-xs font-semibold text-bad-text" title={t("tasks.checklist.obyazatelnyyPunkt")}>{t("tasks.checklist.obyazatelno")}</span>}
                {i.valueType === "photo" && <span className="ml-1 text-xs text-muted">{i.photoCount ? `📎 ${i.photoCount}` : t("tasks.checklist.prikrepiteFoto")}</span>}
                {i.assigneeId && <span className="ml-1 text-xs text-muted">· {people.find((p) => p.id === i.assigneeId)?.name ?? ""}</span>}
              </span>
              {i.valueType === "number" && (
                <span className="flex items-center gap-1">
                  <input inputMode="decimal" disabled={!canWrite} defaultValue={i.value == null ? "" : String(i.value).replace(".", ",")} aria-label={t("tasks.checklist.znachenie", { text: i.text })}
                    aria-invalid={i.outOfRange} key={`${i.id}-${String(i.value)}`}
                    className={clsx("input h-8 w-20 px-2 text-right text-sm", i.outOfRange && "border-bad bg-bad/10 text-bad-text")}
                    onBlur={(e) => { const v = e.target.value.trim(); if (v !== (i.value == null ? "" : String(i.value).replace(".", ","))) void call("PATCH", { itemId: i.id, value: v || null }); }}
                    onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
                  {(i.min != null || i.max != null) && <span className={clsx("text-xs", i.outOfRange ? "font-semibold text-bad-text" : "text-muted")}>({i.min ?? "…"}…{i.max ?? "…"})</span>}
                </span>
              )}
              {i.valueType === "text" && (
                <input disabled={!canWrite} defaultValue={i.value == null ? "" : String(i.value)} key={`${i.id}-${String(i.value)}`} aria-label={t("tasks.checklist.tekst", { text: i.text })}
                  className="input h-8 w-40 px-2 text-sm" onBlur={(e) => { if (e.target.value !== (i.value ?? "")) void call("PATCH", { itemId: i.id, value: e.target.value || null }); }} />
              )}
              {canWrite && (
                <button type="button" className="invisible rounded px-1 text-muted hover:text-bad-text group-hover:visible max-sm:visible" aria-label={t("tasks.checklist.udalitPunkt", { text: i.text })}
                  onClick={() => call("DELETE", undefined, `?item=${i.id}`)}>✕</button>
              )}
            </div>
            {photoFor === i.id && (
              <div className="ml-8 mt-1">
                <EntityFiles type="task" id={taskId} tags={[t("common.common.foto")]} preset="task" checklistItemId={i.id} />
                <button type="button" className="mt-1 text-xs text-primary" onClick={() => { setPhotoFor(null); onChanged(); }}>{t("tasks.checklist.gotovoObnovit")}</button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {canWrite && (adding ? (
        <form className="mt-1 flex flex-wrap items-center gap-2" onSubmit={async (e) => {
          e.preventDefault(); if (!text.trim()) return;
          await call("POST", { text, valueType: type, required }); setText(""); setRequired(false);
        }}>
          <input autoFocus className="input h-9 min-w-[180px] flex-1 text-sm" placeholder={t("tasks.checklist.novyyPunkt")} value={text} onChange={(e) => setText(e.target.value)} aria-label={t("tasks.common.tekstPunkta")} />
          <select className="input h-9 w-auto text-sm" value={type} onChange={(e) => setType(e.target.value as ChecklistItemV["valueType"])} aria-label={t("tasks.checklist.tipPunkta")}>
            {Object.entries(TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={required} onChange={(e) => setRequired(e.target.checked)} />{t("tasks.checklist.obyazatelnyy")}</label>
          <button className="btn-primary h-9 text-sm" disabled={!text.trim()}>{t("tasks.common.dobavit")}</button>
          <button type="button" className="btn-quiet h-9 text-sm" onClick={() => setAdding(false)}>{t("common.common.otmena")}</button>
        </form>
      ) : (
        <button type="button" className="mt-1 min-h-[32px] text-sm text-primary" onClick={() => setAdding(true)}>{t("tasks.common.punkt")}</button>
      ))}
    </section>
  );
}
