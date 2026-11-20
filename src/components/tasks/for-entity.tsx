"use client";
/**
 * For entity cards (1D): «Задача по этому объекту» and «Создать из шаблона» on an order / deal / contact / booking.
 *   <TaskForEntity entity={{ type: "order", id }} business="homestory" />
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import { errorMessage } from "@/lib/api-client";
import { taskApi } from "./api";
import { t as tl } from "@/i18n";

export function TaskForEntity({ entity, business, label = tl("tasks.forEntity.zadachaPoEtomuObektu") }: { entity: { type: string; id: string }; business?: "polar" | "homestory" | null; label?: string }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [tpls, setTpls] = useState<{ key: string; title: string; business: string | null }[] | null>(null);
  const create = async (body: Record<string, unknown>) => {
    try {
      const r = await taskApi<{ task: { number: number } }>("/api/tasks", "POST", { entity, business: business ?? undefined, ...body });
      setOpen(false); setTitle("");
      toast.show({ text: tl("tasks.common.tSozdana", { number: r.task.number }), tone: "ok", action: { label: tl("tasks.common.otkryt"), onClick: () => router.push(`/tasks?open=${r.task.number}`) } });
      router.refresh();
    } catch (e) { toast.show({ text: errorMessage(e, tl("tasks.common.neUdalosSozdatZadachu")), tone: "bad" }); }
  };
  if (!open) return <button type="button" className="btn-ghost min-h-[40px] text-sm" onClick={async () => {
    setOpen(true);
    if (!tpls) try { setTpls((await taskApi<{ templates: { key: string; title: string; business: string | null; active: boolean }[] }>("/api/task-templates", "GET")).templates.filter((t) => t.active && (!business || !t.business || t.business === business))); } catch { setTpls([]); }
  }}>+ {label}</button>;
  return (
    <div className="card space-y-2 p-3">
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (title.trim()) void create({ quick: title }); }}>
        <input autoFocus className="input min-w-0 flex-1 text-sm" placeholder={tl("tasks.forEntity.chtoSdelatPozvonitZavtra")} value={title} onChange={(e) => setTitle(e.target.value)} aria-label={tl("common.common.zadacha")} />
        <button className="btn-primary text-sm" disabled={!title.trim()}>{tl("common.common.sozdat")}</button>
        <button type="button" className="btn-quiet text-sm" onClick={() => setOpen(false)}>✕</button>
      </form>
      {tpls && tpls.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-sm">
          <span className="text-caption text-muted">{tl("tasks.forEntity.izShablona")}</span>
          {tpls.map((t) => <button key={t.key} type="button" className="chip bg-surface-sunken text-ink-2 hover:text-primary" onClick={() => create({ templateKey: t.key })}>{t.title}</button>)}
        </div>
      )}
    </div>
  );
}
