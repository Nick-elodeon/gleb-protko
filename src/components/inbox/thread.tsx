"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Icon } from "@/components/ui";
import { ContactLink, phoneDigits } from "@/components/ui/contact-link";
import { DateTimeField } from "@/components/ui/date-time-field";
import { useToast } from "@/components/ui/toast";
import { api as request, errorMessage } from "@/lib/api-client";
import { useClientKey, useSubmit } from "@/components/crm/use-submit";
import { hm, dm } from "@/lib/time";
import { AiPanel } from "./ai-panel";
import type { TriageView } from "@/lib/messaging/triage";
import type { SummaryView } from "@/lib/messaging/summary";

type Msg = { id: string; direction: "in" | "out" | "note"; text: string; at: string; delivery: string; error: string | null; author: string };

/** Copy text; falls back to a hidden textarea when the Clipboard API is not available (plain http on a LAN address). */
export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall through */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch { return false; }
}

/** Fill only the variables we know; an unknown `{переменная}` stays visible instead of turning into an empty string. */
export function fillVars(text: string, vars: Record<string, string | undefined>) {
  return text.replace(/\{(имя|дата|сумма|адрес|номер|ссылка)\}/g, (m, k: string) => (vars[k] ? vars[k]! : m));
}

export function Thread({ conversationId, messages, templates, contactName, contactPhone, vars, canSend, channel, channelLabel, windowClosed, manualDialog, triage, summary }: {
  conversationId: string; messages: Msg[]; templates: { id: string; title: string; text: string }[];
  contactName: string; contactPhone: string | null; vars: Record<string, string | undefined>;
  canSend: boolean; channel: string; channelLabel: string; windowClosed: boolean; manualDialog: boolean;
  /** 5A: the AI triage of the last client message and the latest summary of the dialog. */
  triage?: TriageView; summary?: SummaryView;
}) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [text, setText] = useState("");
  const [note, setNote] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [tplOpen, setTplOpen] = useState(false);
  const [draftRunId, setDraftRunId] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [messages.length]);
  const manual = !canSend && !note; // no way to send through the channel: the person sends it themselves and marks it

  const post = (body: { text: string; note?: boolean; manual?: boolean; draftRunId?: string }) => run(async () => {
    setErr(null);
    try {
      const r = await request<{ message: Msg }>(`/api/inbox/${conversationId}/messages`, { method: "POST", body });
      if (r.message.delivery === "failed") setErr(`Сообщение сохранено, но не доставлено: ${r.message.error}. Повторите отправку или отправьте сами и отметьте «Отправлено вручную».`);
      else toast.ok(body.manual ? "Отмечено как отправленное вручную" : body.note ? "Заметка сохранена" : "Отправлено");
      setText(""); setNote(false); setDraftRunId(null); router.refresh();
    } catch (e) { setErr(errorMessage(e)); }
  });
  const send = () => { if (text.trim()) void post({ text, note, manual: manual ? true : undefined, draftRunId: !note && draftRunId ? draftRunId : undefined }); };
  const messageAction = (mid: string, action: "retry" | "manual") => run(async () => {
    try {
      const r = await request<{ message: Msg }>(`/api/inbox/${conversationId}/messages/${mid}`, { method: "POST", body: { action } });
      if (r.message.delivery === "failed") toast.show({ text: `Снова не доставлено: ${r.message.error}`, tone: "bad" });
      else toast.ok(action === "retry" ? "Доставлено" : "Отмечено как отправленное вручную");
      router.refresh();
    } catch (e) { toast.error(e); }
  });
  const first = contactName.split(" ")[0];
  const waText = text.trim();

  let lastDay = "";
  return (
    <>
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto bg-stone px-4 py-5 md:px-6">
        {messages.length === 0 && <div className="py-10 text-center text-sm text-muted">Сообщений пока нет.</div>}
        {messages.map((m) => {
          const day = dm(m.at);
          const sep = day !== lastDay; lastDay = day;
          const failed = m.direction === "out" && m.delivery === "failed";
          return (
            <div key={m.id}>
              {sep && <div className="my-3 text-center text-xs font-medium text-muted">{day}</div>}
              <div className={clsx("flex", m.direction === "in" ? "justify-start" : "justify-end")}>
                <div className={clsx("max-w-[85%] rounded-2xl px-3.5 py-2 text-[14px] leading-relaxed md:max-w-[78%]",
                  m.direction === "in" && "rounded-bl-md border border-line bg-white",
                  m.direction === "out" && "rounded-br-md bg-primary text-white",
                  m.direction === "note" && "rounded-br-md border border-warn/30 bg-[#FBF3E2] text-ink")}>
                  {m.direction === "note" && <div className="mb-0.5 text-micro font-semibold text-warn-text">Заметка для команды{m.author && `, ${m.author}`}</div>}
                  <div className="whitespace-pre-wrap break-words">{m.text}</div>
                  <div className={clsx("mt-1 flex flex-wrap items-center justify-end gap-x-1.5 text-micro", m.direction === "out" ? "text-white/80" : "text-muted")}>
                    {m.direction === "out" && m.author && <span>{m.author}</span>}
                    <span className="num">{hm(m.at)}</span>
                    {m.direction === "out" && m.delivery === "manual_sent" && <span className="font-semibold">отправлено вручную</span>}
                    {failed && <span className="font-semibold text-[#FFD9D4]">не доставлено</span>}
                    {m.direction === "out" && m.delivery === "read" && <span>прочитано</span>}
                  </div>
                  {failed && (
                    <div className="mt-1.5 space-y-1.5 border-t border-white/25 pt-1.5 text-[12px]">
                      {m.error && <div className="text-[#FFD9D4]">{m.error}</div>}
                      <div className="flex flex-wrap gap-1.5">
                        {canSend && <button disabled={busy} onClick={() => void messageAction(m.id, "retry")} className="min-h-[36px] rounded-lg bg-white/20 px-3 font-semibold hover:bg-white/30 disabled:opacity-50">Повторить отправку</button>}
                        <button disabled={busy} onClick={() => void messageAction(m.id, "manual")} className="min-h-[36px] rounded-lg bg-white/20 px-3 font-semibold hover:bg-white/30 disabled:opacity-50">Отправлено вручную</button>
                        <button onClick={async () => toast.ok((await copyText(m.text)) ? "Текст скопирован" : "Не удалось скопировать: выделите текст вручную")} className="min-h-[36px] rounded-lg bg-white/20 px-3 font-semibold hover:bg-white/30">Копировать</button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })}
        <div ref={end} />
      </div>
      <div className="sticky bottom-0 border-t border-line bg-white p-3">
        {manual && (
          <div className="mb-2 rounded-lg bg-stone px-3 py-2 text-xs text-muted">
            Сообщения уходят вручную: скопируйте или откройте WhatsApp, потом нажмите «Отметить отправленным».
          </div>
        )}
        {windowClosed && !note && !manual && <div className="mb-2 rounded-lg bg-warn/10 px-3 py-2 text-xs text-warn-text">Прошло больше 24 часов с последнего сообщения клиента. В WhatsApp можно отправить только утверждённый шаблон, в Instagram ответ не дойдёт.</div>}
        {err && <div role="alert" className="mb-2 rounded-lg bg-bad/10 px-3 py-2 text-xs text-bad-text">{err}</div>}
        {triage !== undefined && !note && (
          <AiPanel conversationId={conversationId} triage={triage} summary={summary ?? null} onUse={(t, id) => { setText(t); setDraftRunId(id); }} />
        )}
        <div className={clsx("rounded-xl border transition-colors", note ? "border-warn/40 bg-[#FBF3E2]" : "border-line focus-within:border-primary")}>
          <textarea value={text} maxLength={4000} onChange={(e) => { const v = e.target.value; setText(v); if (v === "/") setTplOpen(true); }} rows={manual ? 3 : 2}
            placeholder={note ? "Заметка видна только команде" : `Ответ для ${first}…  «/» — шаблоны`} aria-label="Текст ответа"
            onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") send(); if (e.key === "Escape") setTplOpen(false); }}
            className="block w-full resize-none bg-transparent px-3 pt-2.5 text-[14px] outline-none focus-visible:ring-2 focus-visible:ring-ink placeholder:text-muted/70" />
          <div className="flex flex-wrap items-center gap-1 px-2 pb-2">
            <div className="relative">
              <button type="button" className="btn-quiet min-h-[40px] px-2 py-1.5 text-[13px]" onClick={() => setTplOpen((v) => !v)}><Icon name="note" className="h-4 w-4" />Шаблоны</button>
              {tplOpen && (
                <div className="absolute bottom-full left-0 z-20 mb-2 max-h-72 w-[min(20rem,calc(100vw-2rem))] overflow-y-auto rounded-xl border border-line bg-white py-1 shadow-pop">
                  {templates.length === 0 && <div className="px-3 py-3 text-sm text-muted">Шаблонов нет. Добавьте их в Рассылки → Шаблоны ответов.</div>}
                  {templates.map((t) => (
                    <button key={t.id} type="button" onClick={() => { setText(fillVars(t.text, vars)); setTplOpen(false); }} className="block w-full px-3 py-2 text-left hover:bg-stone">
                      <div className="text-sm font-semibold">{t.title}</div><div className="line-clamp-2 text-xs text-muted">{t.text}</div>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <label className="btn-quiet min-h-[40px] cursor-pointer px-2 py-1.5 text-[13px]">
              <input type="checkbox" className="accent-[#B87C12]" checked={note} onChange={(e) => setNote(e.target.checked)} />Заметка
            </label>
            {manual ? (
              <div className="ml-auto flex flex-wrap items-center gap-1.5">
                <button type="button" disabled={!waText} className="btn-quiet min-h-[44px] px-3 py-1.5 text-[13px]" onClick={async () => toast.ok((await copyText(waText)) ? "Текст скопирован" : "Не удалось скопировать: выделите текст вручную")}>Только скопировать</button>
                {channel === "whatsapp" || channel === "phone" || channel === "sms"
                  ? (phoneDigits(contactPhone)
                    ? <ContactLink kind="whatsapp" value={contactPhone} text={waText || undefined} label="WhatsApp" className="btn-ghost min-h-[44px] px-3 py-1.5 text-[13px] no-underline hover:no-underline" />
                    : <span className="text-xs text-muted">{contactPhone ? "В номере меньше 9 цифр: исправьте его в карточке клиента" : "У клиента нет телефона"}</span>)
                  : null}
                <button onClick={async () => { if (waText) await copyText(waText); send(); }} disabled={!text.trim() || busy} className="btn min-h-[44px] bg-primary text-white hover:bg-primary/90"><Icon name="check" className="h-4 w-4" />Скопировать и отметить отправленным</button>
              </div>
            ) : (
              <>
                <span className="ml-auto hidden text-micro text-muted sm:inline">⌘ Enter</span>
                <button onClick={send} disabled={!text.trim() || busy} className={clsx("btn ml-2 min-h-[40px] text-white", note ? "bg-warn hover:bg-warn/90" : "bg-primary hover:bg-primary/90")}>
                  <Icon name="send" className="h-4 w-4" />{note ? "Сохранить" : "Отправить"}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

export function ConvActions({ id, status, assignedToMe }: { id: string; status: string; assignedToMe: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const patch = (body: object, ok: string) => run(async () => {
    try { await request(`/api/inbox/${id}`, { method: "PATCH", body }); toast.ok(ok); router.refresh(); }
    catch (e) { toast.error(e, "Не удалось изменить диалог"); }
  });
  return (
    <div className="flex items-center gap-1">
      {!assignedToMe && <button disabled={busy} onClick={() => void patch({ assignToMe: true }, "Диалог взят вами")} className="btn-ghost hidden min-h-[40px] px-3 py-1.5 text-[13px] sm:inline-flex">Взять себе</button>}
      {status !== "closed"
        ? <button disabled={busy} onClick={() => void patch({ status: "closed" }, "Диалог закрыт")} className="btn-ghost min-h-[44px] px-3 py-1.5 text-[13px]"><Icon name="check" className="h-4 w-4" /><span className="max-sm:sr-only">Закрыть</span></button>
        : <button disabled={busy} onClick={() => void patch({ status: "open" }, "Диалог открыт снова")} className="btn-ghost min-h-[40px] px-3 py-1.5 text-[13px]">Открыть снова</button>}
    </div>
  );
}

type Biz = "polar" | "homestory";
const PIPES: Record<Biz, [string, string][]> = {
  homestory: [["hs_sewing:lead", "Пошив штор"], ["hs_cleaning:request", "Химчистка"]],
  polar: [["polar_sales:interest", "Визиты в клуб"], ["polar_tubs:request", "Домашняя купель"]],
};

/** Quick actions on a client: deal (with amount), task (linked to the deal when opened from one), order. */
export function ContextActions({ contactId, business, businesses, contactName, dealId }: {
  contactId: string; business: Biz; businesses?: Biz[]; contactName: string; dealId?: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const key = useClientKey();
  const [biz, setBiz] = useState<Biz>(business);
  const [mode, setMode] = useState<null | "deal" | "task">(null);
  const [title, setTitle] = useState("");
  const [value, setValue] = useState("");
  const [due, setDue] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const pipelines = PIPES[biz];
  const [stage, setStage] = useState(pipelines[0][0]);
  const pickBiz = (b: Biz) => { setBiz(b); setStage(PIPES[b][0][0]); };
  const past = due !== null && new Date(due).getTime() < Date.now() - 60_000;
  const submit = () => run(async () => {
    setErr(null);
    try {
      if (mode === "deal") {
        const v = value.trim() ? Number(value.replace(",", ".").replace(/\s/g, "")) : undefined;
        if (v !== undefined && (!Number.isFinite(v) || v < 0)) { setErr("Сумма сделки: введите число, например 1200 или 1200,50"); return; }
        const r = await request<{ deal: { id: string } }>("/api/deals", { method: "POST", body: { business: biz, contactId, title: title.trim() || `${contactName}: ${pipelines.find((p) => p[0] === stage)?.[1]}`, stage, value: v, clientKey: key.get() } });
        key.renew(); toast.ok("Сделка создана"); router.push(`/crm/deals/${r.deal.id}`);
      } else {
        await request("/api/tasks", { method: "POST", body: { business: biz, contactId, dealId: dealId ?? null, title, dueAt: due, clientKey: key.get() } });
        key.renew(); toast.ok("Задача создана"); setMode(null); setTitle(""); setDue(null); router.refresh();
      }
    } catch (e) { setErr(errorMessage(e)); }
  });
  return (
    <div>
      <div className="grid grid-cols-2 gap-1.5">
        <button onClick={() => setMode(mode === "deal" ? null : "deal")} className="btn-ghost min-h-[44px] px-2 py-1.5 text-[13px]"><Icon name="deal" className="h-4 w-4" />Сделка</button>
        <button onClick={() => setMode(mode === "task" ? null : "task")} className="btn-ghost min-h-[44px] px-2 py-1.5 text-[13px]"><Icon name="task" className="h-4 w-4" />Задача</button>
        <a href={`/inbox/new?contact=${contactId}`} className="btn-ghost col-span-2 min-h-[44px] px-2 py-1.5 text-[13px]"><Icon name="chat" className="h-4 w-4" />Записать звонок или сообщение</a>
        {biz === "homestory" && <a href={`/orders/new?contact=${contactId}`} className="btn-ghost col-span-2 min-h-[44px] px-2 py-1.5 text-[13px]"><Icon name="order" className="h-4 w-4" />Заказ: замер или химчистка</a>}
      </div>
      {mode && (
        <form className="mt-2 space-y-2 rounded-xl border border-line bg-stone p-2.5" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          {businesses && businesses.length > 1 && (
            <div className="flex gap-1.5" role="group" aria-label="Бизнес">
              {businesses.map((b) => <button key={b} type="button" aria-pressed={biz === b} onClick={() => pickBiz(b)} className={clsx("min-h-[36px] flex-1 rounded-lg border px-2 text-[13px] font-semibold", biz === b ? "border-primary bg-white" : "border-line text-muted")}>{b === "polar" ? "Polar" : "HomeStory"}</button>)}
            </div>
          )}
          {mode === "deal" && <select aria-label="Воронка" className="input py-1.5" value={stage} onChange={(e) => setStage(e.target.value)}>{pipelines.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>}
          <input aria-label={mode === "deal" ? "Название сделки" : "Что сделать"} className="input py-1.5" maxLength={mode === "deal" ? 200 : 300} required={mode === "task"} placeholder={mode === "deal" ? "Название (необязательно)" : "Что сделать"} value={title} onChange={(e) => setTitle(e.target.value)} />
          {mode === "deal" && <input aria-label="Сумма сделки, евро" className="input py-1.5" inputMode="decimal" maxLength={12} placeholder="Сумма, € (необязательно)" value={value} onChange={(e) => setValue(e.target.value)} />}
          {mode === "task" && <DateTimeField label="Срок" value={due} onChange={setDue} />}
          {mode === "task" && past && <p className="text-xs text-warn-text">Срок в прошлом: задача сразу окажется просроченной.</p>}
          {err && <p role="alert" className="text-xs text-bad-text">{err}</p>}
          <button disabled={busy || (mode === "task" && !title.trim())} className="btn-primary min-h-[44px] w-full py-1.5 text-[13px]">{busy ? "Сохраняю…" : mode === "deal" ? "Создать сделку" : "Создать задачу"}</button>
        </form>
      )}
    </div>
  );
}
