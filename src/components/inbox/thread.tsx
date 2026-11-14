"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Icon } from "@/components/ui";
import { hm, dm } from "@/lib/time";

type Msg = { id: string; direction: "in" | "out" | "note"; text: string; at: string; delivery: string; error: string | null; author: string };

async function api(url: string, method: string, body?: unknown) {
  const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string }).error ?? "Не получилось");
  return j;
}

export function Thread({ conversationId, messages, templates, contactName, canSend, channelLabel, windowClosed }: {
  conversationId: string; messages: Msg[]; templates: { id: string; title: string; text: string }[];
  contactName: string; canSend: boolean; channelLabel: string; windowClosed: boolean;
}) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [note, setNote] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [tplOpen, setTplOpen] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [messages.length]);

  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true); setErr(null);
    try {
      const r = await api(`/api/inbox/${conversationId}/messages`, "POST", { text, note }) as { message: Msg };
      if (r.message.delivery === "failed") setErr(`Сообщение сохранено, но не доставлено: ${r.message.error}`);
      setText(""); setNote(false); router.refresh();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const first = contactName.split(" ")[0];

  let lastDay = "";
  return (
    <>
      <div className="flex-1 space-y-2 overflow-y-auto bg-stone px-4 py-5 md:px-6">
        {messages.length === 0 && <div className="py-10 text-center text-sm text-muted">Сообщений пока нет.</div>}
        {messages.map((m) => {
          const day = dm(m.at);
          const sep = day !== lastDay; lastDay = day;
          return (
            <div key={m.id}>
              {sep && <div className="my-3 text-center text-xs font-medium text-muted">{day}</div>}
              <div className={clsx("flex", m.direction === "in" ? "justify-start" : "justify-end")}>
                <div className={clsx("max-w-[78%] rounded-2xl px-3.5 py-2 text-[14px] leading-relaxed",
                  m.direction === "in" && "rounded-bl-md border border-line bg-white",
                  m.direction === "out" && "rounded-br-md bg-primary text-white",
                  m.direction === "note" && "rounded-br-md border border-warn/30 bg-[#FBF3E2] text-ink")}>
                  {m.direction === "note" && <div className="mb-0.5 text-[11px] font-semibold text-warn">Заметка для команды{m.author && `, ${m.author}`}</div>}
                  <div className="whitespace-pre-wrap break-words">{m.text}</div>
                  <div className={clsx("mt-1 flex items-center justify-end gap-1 text-[11px]", m.direction === "out" ? "text-white/70" : "text-muted")}>
                    {m.direction === "out" && m.author && <span>{m.author}</span>}
                    <span className="num">{hm(m.at)}</span>
                    {m.direction === "out" && m.delivery === "failed" && <span className="font-semibold text-[#FFD9D4]" title={m.error ?? ""}>не доставлено</span>}
                    {m.direction === "out" && m.delivery === "read" && <span>прочитано</span>}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
        <div ref={end} />
      </div>
      <div className="border-t border-line bg-white p-3">
        {!canSend && !note && <div className="mb-2 rounded-lg bg-stone px-3 py-2 text-xs text-muted">{channelLabel} не подключён для отправки. Ответ сохранится в истории; подключите канал в Настройках → Интеграции.</div>}
        {windowClosed && !note && <div className="mb-2 rounded-lg bg-warn/10 px-3 py-2 text-xs text-warn">Прошло больше 24 часов с последнего сообщения клиента. В WhatsApp можно отправить только утверждённый шаблон, в Instagram ответ не дойдёт.</div>}
        {err && <div className="mb-2 rounded-lg bg-bad/10 px-3 py-2 text-xs text-bad">{err}</div>}
        <div className={clsx("rounded-xl border transition-colors", note ? "border-warn/40 bg-[#FBF3E2]" : "border-line focus-within:border-primary")}>
          <textarea value={text} onChange={(e) => {
            const v = e.target.value; setText(v);
            if (v === "/") setTplOpen(true);
          }} rows={2} placeholder={note ? "Заметка видна только команде" : `Ответ для ${first}…  «/» — шаблоны`}
            onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") send(); if (e.key === "Escape") setTplOpen(false); }}
            className="block w-full resize-none bg-transparent px-3 pt-2.5 text-[14px] outline-none placeholder:text-muted/70" />
          <div className="flex items-center gap-1 px-2 pb-2">
            <div className="relative">
              <button type="button" className="btn-quiet px-2 py-1.5 text-[13px]" onClick={() => setTplOpen((v) => !v)}><Icon name="note" className="h-4 w-4" />Шаблоны</button>
              {tplOpen && (
                <div className="absolute bottom-full left-0 z-20 mb-2 max-h-72 w-80 overflow-y-auto rounded-xl border border-line bg-white py-1 shadow-pop">
                  {templates.length === 0 && <div className="px-3 py-3 text-sm text-muted">Шаблонов нет. Добавьте их в Рассылках → Шаблоны.</div>}
                  {templates.map((t) => (
                    <button key={t.id} type="button" onClick={() => { setText(t.text.replace(/\{имя\}/g, first)); setTplOpen(false); }}
                      className="block w-full px-3 py-2 text-left hover:bg-stone">
                      <div className="text-sm font-semibold">{t.title}</div><div className="line-clamp-2 text-xs text-muted">{t.text}</div>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <label className="btn-quiet cursor-pointer px-2 py-1.5 text-[13px]">
              <input type="checkbox" className="accent-[#B87C12]" checked={note} onChange={(e) => setNote(e.target.checked)} />Заметка
            </label>
            <span className="ml-auto hidden text-[11px] text-muted sm:inline">⌘ Enter</span>
            <button onClick={send} disabled={!text.trim() || busy} className={clsx("btn ml-2 text-white", note ? "bg-warn hover:bg-warn/90" : "bg-primary hover:bg-primary/90")}>
              <Icon name="send" className="h-4 w-4" />{note ? "Сохранить" : "Отправить"}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}

export function ConvActions({ id, status, assignedToMe }: { id: string; status: string; assignedToMe: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const patch = async (body: object) => { setBusy(true); try { await api(`/api/inbox/${id}`, "PATCH", body); router.refresh(); } finally { setBusy(false); } };
  return (
    <div className="flex items-center gap-1">
      {!assignedToMe && <button disabled={busy} onClick={() => patch({ assignToMe: true })} className="btn-ghost hidden px-3 py-1.5 text-[13px] sm:inline-flex">Взять себе</button>}
      {status !== "closed"
        ? <button disabled={busy} onClick={() => patch({ status: "closed" })} className="btn-ghost px-3 py-1.5 text-[13px]"><Icon name="check" className="h-4 w-4" />Закрыть</button>
        : <button disabled={busy} onClick={() => patch({ status: "open" })} className="btn-ghost px-3 py-1.5 text-[13px]">Открыть снова</button>}
    </div>
  );
}

export function ContextActions({ contactId, business, contactName }: { contactId: string; business: "polar" | "homestory"; contactName: string }) {
  const router = useRouter();
  const [mode, setMode] = useState<null | "deal" | "task">(null);
  const [title, setTitle] = useState("");
  const [due, setDue] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const pipelines = business === "homestory"
    ? [["hs_sewing:lead", "Пошив штор"], ["hs_cleaning:request", "Химчистка"]]
    : [["polar_sales:interest", "Визиты в клуб"], ["polar_tubs:request", "Домашняя купель"]];
  const [stage, setStage] = useState(pipelines[0][0]);
  const submit = async () => {
    try {
      if (mode === "deal") {
        const r = await api("/api/deals", "POST", { business, contactId, title: title || `${contactName}: ${pipelines.find((p) => p[0] === stage)?.[1]}`, stage }) as { deal: { id: string } };
        router.push(`/crm/deals/${r.deal.id}`);
      } else {
        await api("/api/tasks", "POST", { business, contactId, title, dueAt: due ? new Date(due).toISOString() : null });
        setMsg("Задача создана"); setMode(null); setTitle(""); router.refresh();
      }
    } catch (e) { setMsg((e as Error).message); }
  };
  return (
    <div>
      <div className="grid grid-cols-2 gap-1.5">
        <button onClick={() => setMode(mode === "deal" ? null : "deal")} className="btn-ghost px-2 py-1.5 text-[13px]"><Icon name="deal" className="h-4 w-4" />Сделка</button>
        <button onClick={() => setMode(mode === "task" ? null : "task")} className="btn-ghost px-2 py-1.5 text-[13px]"><Icon name="task" className="h-4 w-4" />Задача</button>
        {business === "homestory" && <a href={`/orders/new?contact=${contactId}`} className="btn-ghost col-span-2 px-2 py-1.5 text-[13px]"><Icon name="order" className="h-4 w-4" />Заказ: замер или химчистка</a>}
      </div>
      {mode && (
        <div className="mt-2 space-y-2 rounded-xl border border-line bg-stone p-2.5">
          {mode === "deal" && <select className="input py-1.5" value={stage} onChange={(e) => setStage(e.target.value)}>{pipelines.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>}
          <input className="input py-1.5" placeholder={mode === "deal" ? "Название (необязательно)" : "Что сделать"} value={title} onChange={(e) => setTitle(e.target.value)} />
          {mode === "task" && <input type="datetime-local" className="input py-1.5" value={due} onChange={(e) => setDue(e.target.value)} />}
          <button onClick={submit} disabled={mode === "task" && !title.trim()} className="btn-primary w-full py-1.5 text-[13px]">{mode === "deal" ? "Создать сделку" : "Создать задачу"}</button>
        </div>
      )}
      {msg && <div className="mt-2 text-xs text-muted">{msg}</div>}
    </div>
  );
}
