"use client";
import { MicButton, insertAt } from "@/components/ui/mic-button";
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
import { parseMoney } from "@/lib/money";
import { AiPanel } from "./ai-panel";
import { AiReplyCard } from "./ai-reply-card";
import type { AiReplyView } from "@/lib/messaging/first-reply";
import type { TriageView } from "@/lib/messaging/triage";
import type { SummaryView } from "@/lib/messaging/summary";
import { t as tl } from "@/i18n";
import { MessageMedia, AttachButton, FileChips, DropOverlay, TemplateSender, useComposerFiles, postFiles, type MediaView } from "./media";

type Msg = { id: string; direction: "in" | "out" | "note"; text: string; at: string; delivery: string; error: string | null; author: string; /** 0056: photos, voice, files */ media?: MediaView[]; /** sent from the WhatsApp Business app */ fromPhone?: boolean };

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

export function Thread({ conversationId, messages, templates, contactName, contactPhone, vars, canSend, channel, channelLabel, windowClosed, manualDialog, triage, summary, business, aiReply }: {
  conversationId: string; messages: Msg[]; templates: { id: string; title: string; text: string }[];
  contactName: string; contactPhone: string | null; vars: Record<string, string | undefined>;
  canSend: boolean; channel: string; channelLabel: string; windowClosed: boolean; manualDialog: boolean;
  /** 5A: the AI triage of the last client message and the latest summary of the dialog. */
  triage?: TriageView; summary?: SummaryView;
  /** The dialog's business: the mic recognises under its rules (Polar audio switch). */
  business?: "polar" | "homestory";
  /** 16.12: первый ответ новой заявке, который написал ИИ и который ждёт человека. */
  aiReply?: AiReplyView;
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
  const att = useComposerFiles();
  const withFiles = canSend && !note && !manualDialog && !windowClosed; // a closed 24 h window takes only a template
  const sendFiles = () => run(async () => {
    setErr(null);
    try {
      const r = await postFiles(conversationId, att.files, text);
      if (r.message.delivery === "failed") setErr(tl("clients.thread.soobschenieSohranenoNoNe", { error: r.message.error }));
      else toast.ok(tl("common.common.otpravleno2"));
      setText(""); att.clear(); router.refresh();
    } catch (e) { setErr(errorMessage(e)); }
  });

  const post = (body: { text: string; note?: boolean; manual?: boolean; draftRunId?: string }) => run(async () => {
    setErr(null);
    try {
      const r = await request<{ message: Msg }>(`/api/inbox/${conversationId}/messages`, { method: "POST", body });
      if (r.message.delivery === "failed") setErr(tl("clients.thread.soobschenieSohranenoNoNe", { error: r.message.error }));
      else toast.ok(body.manual ? tl("clients.thread.otmechenoKakOtpravlennoeVruchnuyu") : body.note ? tl("clients.thread.zametkaSohranena") : tl("common.common.otpravleno2"));
      setText(""); setNote(false); setDraftRunId(null); router.refresh();
    } catch (e) { setErr(errorMessage(e)); }
  });
  const send = () => { if (withFiles && att.files.length) { void sendFiles(); return; } if (text.trim()) void post({ text, note, manual: manual ? true : undefined, draftRunId: !note && draftRunId ? draftRunId : undefined }); };
  const messageAction = (mid: string, action: "retry" | "manual") => run(async () => {
    try {
      const r = await request<{ message: Msg }>(`/api/inbox/${conversationId}/messages/${mid}`, { method: "POST", body: { action } });
      if (r.message.delivery === "failed") toast.show({ text: tl("clients.thread.snovaNeDostavleno", { error: r.message.error }), tone: "bad" });
      else toast.ok(action === "retry" ? tl("clients.thread.dostavleno") : tl("clients.thread.otmechenoKakOtpravlennoeVruchnuyu"));
      router.refresh();
    } catch (e) { toast.error(e); }
  });
  const first = contactName.split(" ")[0];
  const waText = text.trim();

  let lastDay = "";
  return (
    <>
      <div className="relative min-h-0 flex-1 space-y-2 overflow-y-auto bg-stone px-4 py-5 md:px-6" {...(withFiles ? att.drop : {})}>
        <DropOverlay show={withFiles && att.over} />
        {messages.length === 0 && <div className="py-10 text-center text-sm text-muted">{tl("clients.thread.soobscheniyPokaNet")}</div>}
        {messages.map((m) => {
          const day = dm(m.at);
          const sep = day !== lastDay; lastDay = day;
          const failed = m.direction === "out" && m.delivery === "failed";
          return (
            <div key={m.id}>
              {sep && <div className="my-3 text-center text-xs font-medium text-muted">{day}</div>}
              <div className={clsx("flex", m.direction === "in" ? "justify-start" : "justify-end")}>
                <div className={clsx("max-w-[85%] rounded-2xl px-3.5 py-2 text-body leading-relaxed md:max-w-[78%]",
                  m.direction === "in" && "rounded-bl-md border border-line bg-white",
                  m.direction === "out" && "rounded-br-md bg-primary text-white",
                  m.direction === "note" && "rounded-br-md border border-warn/30 bg-[#FBF3E2] text-ink")}>
                  {m.direction === "note" && <div className="mb-0.5 text-micro font-semibold text-warn-text">{tl("clients.thread.zametkaDlyaKomandy", { author: m.author ? `, ${m.author}` : "" })}</div>}
                  {m.media?.length ? <MessageMedia media={m.media} out={m.direction === "out"} /> : null}
                  {m.text && <div className="whitespace-pre-wrap break-words">{m.text}</div>}
                  <div className={clsx("mt-1 flex flex-wrap items-center justify-end gap-x-1.5 text-micro", m.direction === "out" ? "text-white/80" : "text-muted")}>
                    {m.direction === "out" && m.fromPhone && <span className="font-semibold">{tl("channels.thread.fromPhone")}</span>}
                    {m.direction === "out" && m.author && <span>{m.author}</span>}
                    <span className="num">{hm(m.at)}</span>
                    {m.direction === "out" && m.delivery === "manual_sent" && <span className="font-semibold">{tl("clients.thread.otpravlenoVruchnuyu")}</span>}
                    {failed && <span className="font-semibold text-[#FFD9D4]">{tl("clients.thread.neDostavleno")}</span>}
                    {m.direction === "out" && m.delivery === "read" && <span>{tl("clients.thread.prochitano")}</span>}
                  </div>
                  {failed && (
                    <div className="mt-1.5 space-y-1.5 border-t border-white/25 pt-1.5 text-micro">
                      {m.error && <div className="text-[#FFD9D4]">{m.error}</div>}
                      <div className="flex flex-wrap gap-1.5">
                        {canSend && <button disabled={busy} onClick={() => void messageAction(m.id, "retry")} className="min-h-[36px] rounded-lg bg-white/20 px-3 font-semibold hover:bg-white/30 disabled:opacity-50">{tl("clients.thread.povtoritOtpravku")}</button>}
                        <button disabled={busy} onClick={() => void messageAction(m.id, "manual")} className="min-h-[36px] rounded-lg bg-white/20 px-3 font-semibold hover:bg-white/30 disabled:opacity-50">{tl("clients.thread.otpravlenoVruchnuyu2")}</button>
                        <button onClick={async () => toast.ok((await copyText(m.text)) ? tl("common.common.tekstSkopirovan") : tl("clients.thread.neUdalosSkopirovatVydelite"))} className="min-h-[36px] rounded-lg bg-white/20 px-3 font-semibold hover:bg-white/30">{tl("common.common.kopirovat")}</button>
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
            {tl("clients.thread.soobscheniyaUhodyatVruchnuyuSkopiruy")}
          </div>
        )}
        {windowClosed && !note && !manual && (channel === "whatsapp"
          ? <TemplateSender conversationId={conversationId} vars={vars} onSent={(r) => { if (r.delivery === "failed") setErr(tl("clients.thread.soobschenieSohranenoNoNe", { error: r.error })); else toast.ok(tl("common.common.otpravleno2")); router.refresh(); }} />
          : <div className="mb-2 rounded-lg bg-warn/10 px-3 py-2 text-xs text-warn-text">{tl("clients.thread.proshloBolsheChasovS")}</div>)}
        {att.problem && <div role="alert" className="mb-2 rounded-lg bg-bad/10 px-3 py-2 text-xs text-bad-text">{att.problem}</div>}
        {err && <div role="alert" className="mb-2 rounded-lg bg-bad/10 px-3 py-2 text-xs text-bad-text">{err}</div>}
        {aiReply && !note && <AiReplyCard key={aiReply.draftId} conversationId={conversationId} draft={aiReply} canSend={canSend} windowClosed={windowClosed} />}
        {triage !== undefined && !note && (
          <AiPanel conversationId={conversationId} triage={triage} summary={summary ?? null} onUse={(t, id) => { setText(t); setDraftRunId(id); }} />
        )}
        <div className={clsx("rounded-xl border transition-colors", note ? "border-warn/40 bg-[#FBF3E2]" : "border-line focus-within:border-primary")} {...(withFiles ? att.drop : {})}>
          {withFiles && <FileChips files={att.files} onRemove={att.remove} />}
          <textarea value={text} maxLength={4000} onChange={(e) => { const v = e.target.value; setText(v); if (v === "/") setTplOpen(true); }} rows={manual ? 3 : 2}
            placeholder={note ? tl("clients.thread.zametkaVidnaTolkoKomande") : withFiles && att.files.length ? tl("channels.composer.caption") : tl("clients.thread.otvetDlyaShablony", { first })} aria-label={tl("clients.thread.tekstOtveta")}
            onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") send(); if (e.key === "Escape") setTplOpen(false); }}
            className="block w-full resize-none bg-transparent px-3 pt-2.5 text-body outline-none focus-visible:ring-2 focus-visible:ring-ink placeholder:text-muted/70" />
          <div className="flex flex-wrap items-center gap-1 px-2 pb-2">
            <div className="relative">
              <button type="button" className="btn-quiet min-h-[40px] px-2 py-1.5 text-small" onClick={() => setTplOpen((v) => !v)}><Icon name="note" className="h-4 w-4" />{tl("clients.thread.shablony")}</button>
              {tplOpen && (
                <div className="absolute bottom-full left-0 z-20 mb-2 max-h-72 w-[min(20rem,calc(100vw-2rem))] overflow-y-auto rounded-xl border border-line bg-white py-1 shadow-pop">
                  {templates.length === 0 && <div className="px-3 py-3 text-sm text-muted">{tl("clients.thread.shablonovNetDobavteIh")}</div>}
                  {templates.map((t) => (
                    <button key={t.id} type="button" onClick={() => { setText(fillVars(t.text, vars)); setTplOpen(false); }} className="block w-full px-3 py-2 text-left hover:bg-stone">
                      <div className="text-sm font-semibold">{t.title}</div><div className="line-clamp-2 text-xs text-muted">{t.text}</div>
                    </button>
                  ))}
                </div>
              )}
            </div>
            {withFiles && <AttachButton onFiles={att.add} disabled={busy} />}
            {/* dictation goes into the box for the person to read and send; never sent by itself */}
            <MicButton business={business} disabled={busy} onText={(said) => setText((v) => insertAt(v, said, v.length, v.length).value.slice(0, 4000))} />
            <label className="btn-quiet min-h-[40px] cursor-pointer px-2 py-1.5 text-small">
              <input type="checkbox" className="accent-[#B87C12]" checked={note} onChange={(e) => setNote(e.target.checked)} />{tl("common.common.zametka")}
            </label>
            {manual ? (
              <div className="ml-auto flex flex-wrap items-center gap-1.5">
                <button type="button" disabled={!waText} className="btn-quiet min-h-[44px] px-3 py-1.5 text-small" onClick={async () => toast.ok((await copyText(waText)) ? tl("common.common.tekstSkopirovan") : tl("clients.thread.neUdalosSkopirovatVydelite"))}>{tl("common.common.tolkoSkopirovat")}</button>
                {channel === "whatsapp" || channel === "phone" || channel === "sms"
                  ? (phoneDigits(contactPhone)
                    ? <ContactLink kind="whatsapp" value={contactPhone} text={waText || undefined} label="WhatsApp" className="btn-ghost min-h-[44px] px-3 py-1.5 text-small no-underline hover:no-underline" />
                    : <span className="text-xs text-muted">{contactPhone ? tl("clients.thread.vNomereMensheCifr") : tl("clients.thread.uKlientaNetTelefona")}</span>)
                  : null}
                <button onClick={async () => { if (waText) await copyText(waText); send(); }} disabled={!text.trim() || busy} className="btn min-h-[44px] bg-primary text-white hover:bg-primary/90"><Icon name="check" className="h-4 w-4" />{tl("clients.thread.skopirovatIOtmetitOtpravlennym")}</button>
              </div>
            ) : (
              <>
                <span className="ml-auto hidden text-micro text-muted sm:inline">⌘ Enter</span>
                <button onClick={send} disabled={(!text.trim() && !(withFiles && att.files.length)) || busy} className={clsx("btn ml-2 min-h-[40px] text-white", note ? "bg-warn hover:bg-warn/90" : "bg-primary hover:bg-primary/90")}>
                  <Icon name="send" className="h-4 w-4" />{note ? tl("common.common.sohranit") : tl("clients.thread.otpravit")}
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
    catch (e) { toast.error(e, tl("clients.thread.neUdalosIzmenitDialog")); }
  });
  return (
    <div className="flex items-center gap-1">
      {!assignedToMe && <button disabled={busy} onClick={() => void patch({ assignToMe: true }, tl("clients.thread.dialogVzyatVami"))} className="btn-ghost hidden min-h-[40px] px-3 py-1.5 text-small sm:inline-flex">{tl("clients.thread.vzyatSebe")}</button>}
      {status !== "closed"
        ? <button disabled={busy} onClick={() => void patch({ status: "closed" }, tl("clients.thread.dialogZakryt"))} className="btn-ghost min-h-[44px] px-3 py-1.5 text-small"><Icon name="check" className="h-4 w-4" /><span className="max-sm:sr-only">{tl("clients.thread.zakryt")}</span></button>
        : <button disabled={busy} onClick={() => void patch({ status: "open" }, tl("clients.thread.dialogOtkrytSnova"))} className="btn-ghost min-h-[40px] px-3 py-1.5 text-small">{tl("clients.thread.otkrytSnova")}</button>}
    </div>
  );
}

type Biz = "polar" | "homestory";
const PIPES = (): Record<Biz, [string, string][]> => ({
  homestory: [["hs_sewing:lead", tl("clients.thread.poshivShtor")], ["hs_cleaning:request", tl("clients.thread.himchistka")]],
  polar: [["polar_sales:interest", tl("clients.thread.vizityVKlub")], ["polar_tubs:request", tl("clients.thread.domashnyayaKupel")]],
});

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
  const pipelines = PIPES()[biz];
  const [stage, setStage] = useState(pipelines[0][0]);
  const pickBiz = (b: Biz) => { setBiz(b); setStage(PIPES()[b][0][0]); };
  const past = due !== null && new Date(due).getTime() < Date.now() - 60_000;
  const submit = () => run(async () => {
    setErr(null);
    try {
      if (mode === "deal") {
        const c = value.trim() ? parseMoney(value) : undefined;
        if (c === null || (c !== undefined && c < 0)) { setErr(tl("clients.thread.summaSdelkiVvediteChislo")); return; }
        const v = c === undefined ? undefined : c / 100;
        const r = await request<{ deal: { id: string } }>("/api/deals", { method: "POST", body: { business: biz, contactId, title: title.trim() || `${contactName}: ${pipelines.find((p) => p[0] === stage)?.[1]}`, stage, value: v, clientKey: key.get() } });
        key.renew(); toast.ok(tl("clients.common.sdelkaSozdana")); router.push(`/crm/deals/${r.deal.id}`);
      } else {
        await request("/api/tasks", { method: "POST", body: { business: biz, contactId, dealId: dealId ?? null, title, dueAt: due, clientKey: key.get() } });
        key.renew(); toast.ok(tl("common.common.zadachaSozdana")); setMode(null); setTitle(""); setDue(null); router.refresh();
      }
    } catch (e) { setErr(errorMessage(e)); }
  });
  return (
    <div>
      {/* На карточке сделки «Сделка» создала бы вторую сделку, а заказ создаётся из «Что дальше»: здесь их нет. */}
      <div className="grid grid-cols-2 gap-1.5">
        {!dealId && <button onClick={() => setMode(mode === "deal" ? null : "deal")} className="btn-ghost min-h-[44px] px-2 py-1.5 text-small"><Icon name="deal" className="h-4 w-4" />{tl("clients.thread.sdelka")}</button>}
        <button onClick={() => setMode(mode === "task" ? null : "task")} className={clsx("btn-ghost min-h-[44px] px-2 py-1.5 text-small", dealId && "col-span-2")}><Icon name="task" className="h-4 w-4" />{tl("common.common.zadacha")}</button>
        <a href={`/inbox/new?contact=${contactId}`} className="btn-ghost col-span-2 min-h-[44px] px-2 py-1.5 text-small"><Icon name="chat" className="h-4 w-4" />{tl("clients.common.zapisatZvonokIliSoobschenie")}</a>
        {biz === "homestory" && !dealId && <a href={`/orders/new?contact=${contactId}`} className="btn-ghost col-span-2 min-h-[44px] px-2 py-1.5 text-small"><Icon name="order" className="h-4 w-4" />{tl("clients.thread.zakazZamerIliHimchistka")}</a>}
      </div>
      {mode && (
        <form className="mt-2 space-y-2 rounded-xl border border-line bg-stone p-2.5" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          {businesses && businesses.length > 1 && (
            <div className="flex gap-1.5" role="group" aria-label={tl("common.more.biznes")}>
              {businesses.map((b) => <button key={b} type="button" aria-pressed={biz === b} onClick={() => pickBiz(b)} className={clsx("min-h-[36px] flex-1 rounded-lg border px-2 text-small font-semibold", biz === b ? "border-primary bg-white" : "border-line text-muted")}>{b === "polar" ? "Polar" : "HomeStory"}</button>)}
            </div>
          )}
          {mode === "deal" && <select aria-label={tl("clients.common.voronka")} className="input py-1.5" value={stage} onChange={(e) => setStage(e.target.value)}>{pipelines.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>}
          <input aria-label={mode === "deal" ? tl("clients.thread.nazvanieSdelki") : tl("common.common.chtoSdelat")} className="input py-1.5" maxLength={mode === "deal" ? 200 : 300} required={mode === "task"} placeholder={mode === "deal" ? tl("clients.thread.nazvanieNeobyazatelno") : tl("common.common.chtoSdelat")} value={title} onChange={(e) => setTitle(e.target.value)} />
          {mode === "deal" && <input aria-label={tl("clients.thread.summaSdelkiEvro")} className="input py-1.5" inputMode="decimal" maxLength={12} placeholder={tl("clients.thread.summaNeobyazatelno")} value={value} onChange={(e) => setValue(e.target.value)} />}
          {mode === "task" && <DateTimeField label={tl("common.common.srok")} value={due} onChange={setDue} />}
          {mode === "task" && past && <p className="text-xs text-warn-text">{tl("clients.thread.srokVProshlomZadacha")}</p>}
          {err && <p role="alert" className="text-xs text-bad-text">{err}</p>}
          <button disabled={busy || (mode === "task" && !title.trim())} className="btn-primary min-h-[44px] w-full py-1.5 text-small">{busy ? tl("common.common.sohranyayu") : mode === "deal" ? tl("clients.common.sozdatSdelku") : tl("common.common.sozdatZadachu")}</button>
        </form>
      )}
    </div>
  );
}
