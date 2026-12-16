"use client";
/**
 * «Настройки → Каналы» (Channels artboard, 16.12): a card per channel — status, account, business, default service, last message,
 * «Тест» (read calls only, nothing is sent to anybody) and «Подключить»:
 *  - WhatsApp: a form where the OWNER pastes the provider key himself (Meta Cloud API or 360dialog). Embedded Signup — later;
 *  - Instagram / Messenger: «Войти через Meta» (the existing Facebook login, with the messaging permissions), then pick the page /
 *    account found for the business;
 *  - Gmail: the mail panel (app password, as before).
 * Channels still served by Bitrix show «Пока в Битриксе».
 */
import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { ChannelIcon } from "@/components/ui";
import { StatusBadge, type BadgeTone } from "@/components/ui/status-badge";
import { Dialog } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { useStepUp } from "@/components/security/step-up";
import { t } from "@/i18n";

type Biz = "homestory" | "polar";
export type CardView = {
  key: string; channel: string; businesses: Biz[]; accountId: string | null; display: string;
  status: "connected" | "attention" | "off" | "bitrix"; inBitrix: boolean; defaultService: string | null; services: string[];
  lastAt: string | null; lastLabel: string | null; note: string | null; error: string | null; provider: "meta" | "360dialog" | null;
  connect: "whatsapp" | "meta" | "mail" | null; canTest: boolean; humanAgent?: boolean;
};
export type CandidateView = { connectionId: string; channel: "messenger" | "instagram"; business: Biz; name: string; canMessage: boolean; usedBy: string | null };
export type ChannelsPanelProps = { cards: CardView[]; candidates: CandidateView[]; metaReady: string | null; hooks: { meta: string; wa360: string }; error?: string | null };

const BIZ_NAME: Record<Biz, string> = { homestory: "HomeStory", polar: "Polar" };
const DOT: Record<Biz, string> = { homestory: "bg-[#3D6B52]", polar: "bg-[#1E6FD9]" };

const title = (c: CardView) => {
  const b = c.businesses.length === 1 ? ` ${BIZ_NAME[c.businesses[0]]}` : "";
  switch (c.channel) {
    case "whatsapp": return `WhatsApp${b}`;
    case "email": return `Gmail${b}`;
    case "instagram": return `Instagram${b}`;
    case "messenger": return c.display && c.accountId ? `Messenger${b}` : "Messenger";
    case "telegram": return t("channels.card.telegram");
    case "form": return t("channels.card.forms");
    default: return t("channels.card.leadAds");
  }
};
const STATUS: Record<CardView["status"], [BadgeTone, string]> = {
  get connected(): [BadgeTone, string] { return ["good", t("channels.status.connected")]; },
  get attention(): [BadgeTone, string] { return ["warn", t("channels.status.attention")]; },
  get bitrix(): [BadgeTone, string] { return ["warn", t("channels.status.attention")]; },
  get off(): [BadgeTone, string] { return ["muted", t("channels.status.off")]; },
};

async function call(url: string, method: string, body?: unknown) {
  const r = await fetch(url, { method, headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  return { ok: r.ok, status: r.status, j: (await r.json().catch(() => ({}))) as Record<string, unknown> & { error?: string; stepUp?: boolean; message?: string; ok?: boolean; test?: { ok: boolean; message: string } } };
}

export function ChannelsPanel(p: ChannelsPanelProps) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [waFor, setWaFor] = useState<CardView | null>(null);
  const counts = { connected: p.cards.filter((c) => c.status === "connected").length, attention: p.cards.filter((c) => c.status === "attention" || c.status === "bitrix").length, off: p.cards.filter((c) => c.status === "off").length };
  const act = (fn: () => Promise<{ ok: boolean; j: { error?: string; message?: string; ok?: boolean; test?: { ok: boolean; message: string } } }>, done?: string) => start(async () => {
    const r = await fn();
    if (!r.ok) toast.show({ text: r.j.error ?? t("channels.common.failed"), tone: "bad" });
    else if (r.j.test) toast.show({ text: r.j.test.message, tone: r.j.test.ok ? "ok" : "bad" });
    else if (typeof r.j.ok === "boolean" && r.j.message) toast.show({ text: r.j.message, tone: r.j.ok ? "ok" : "bad" });
    else if (done) toast.ok(done);
    router.refresh();
  });
  const unused = p.candidates.filter((c) => !c.usedBy);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2" aria-label={t("channels.page.summary")}>
        <StatusBadge tone="good" label={t("channels.count.connected", { n: counts.connected })} />
        <StatusBadge tone="warn" label={t("channels.count.attention", { n: counts.attention })} />
        <StatusBadge tone="muted" label={t("channels.count.off", { n: counts.off })} />
      </div>
      {p.error && <div role="alert" className="rounded-lg bg-bad/10 px-3 py-2 text-small text-bad-text">{p.error}</div>}
      {unused.length > 0 && (
        <section className="card space-y-2 p-4" aria-labelledby="found-h">
          <h2 id="found-h" className="font-semibold">{t("channels.found.title")}</h2>
          <p className="text-small text-muted">{t("channels.found.hint")}</p>
          <ul className="divide-y divide-line">
            {unused.map((c) => <Candidate key={`${c.connectionId}-${c.channel}`} c={c} busy={pending} onUse={(business) => act(() => call("/api/channels/meta", "POST", { connectionId: c.connectionId, channel: c.channel, business }))} />)}
          </ul>
        </section>
      )}
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {p.cards.map((c) => <Card key={c.key} c={c} busy={pending} metaReady={p.metaReady}
          onTest={() => act(() => call(`/api/channels/${c.accountId}/test`, "POST"))}
          onPatch={(body, done) => act(() => call(`/api/channels/${c.accountId}`, "PATCH", body), done)}
          onSync={() => act(() => call(`/api/channels/${c.accountId}/templates`, "POST").then((r) => ({ ...r, j: { ...r.j, message: r.ok ? t("channels.tpl.synced", { n: Number((r.j as { synced?: number }).synced ?? 0) }) : undefined, ok: r.ok } })))}
          onConnectWa={() => setWaFor(c)} />)}
      </ul>
      <details className="card px-4 py-3">
        <summary className="min-h-[44px] cursor-pointer py-2 font-semibold">{t("channels.tech.title")}</summary>
        <div className="space-y-2 pb-2 text-small">
          <p>{t("channels.tech.meta")}</p>
          <code className="block break-all rounded bg-stone px-2 py-1">{p.hooks.meta}</code>
          <p className="text-muted">{t("channels.tech.metaFields")}</p>
          <p>{t("channels.tech.wa360")}</p>
          <code className="block break-all rounded bg-stone px-2 py-1">{p.hooks.wa360}?key=WEBHOOK_KEY</code>
          <p className="text-muted">{t("channels.tech.embedded")}</p>
        </div>
      </details>
      {waFor && <WhatsAppConnect card={waFor} onClose={() => setWaFor(null)} onDone={() => { setWaFor(null); router.refresh(); }} />}
    </div>
  );
}

function Candidate({ c, busy, onUse }: { c: CandidateView; busy: boolean; onUse: (b: Biz) => void }) {
  const [biz, setBiz] = useState<Biz>(c.business);
  return (
    <li className="flex flex-wrap items-center gap-2 py-2.5">
      <ChannelIcon channel={c.channel} className="h-5 w-5 text-muted" />
      <span className="min-w-0 flex-1"><span className="block truncate font-medium">{c.name}</span><span className="text-micro text-muted">{c.channel === "messenger" ? t("channels.found.page") : "Instagram"}{!c.canMessage && ` · ${t("channels.found.noPermission")}`}</span></span>
      <select aria-label={t("channels.found.business")} className="input w-auto py-1.5" value={biz} onChange={(e) => setBiz(e.target.value as Biz)}>
        <option value="homestory">HomeStory</option><option value="polar">Polar</option>
      </select>
      <button type="button" disabled={busy || !c.canMessage} onClick={() => onUse(biz)} className="btn-primary min-h-[44px] px-3 text-small">{t("channels.found.use")}</button>
    </li>
  );
}

function Card({ c, busy, metaReady, onTest, onPatch, onSync, onConnectWa }: {
  c: CardView; busy: boolean; metaReady: string | null; onTest: () => void; onPatch: (b: object, done?: string) => void; onSync: () => void; onConnectWa: () => void;
}) {
  const [tone, label] = STATUS[c.status];
  const service = c.defaultService ? t(`channels.service.${c.defaultService}`) : c.businesses.length > 1 ? t("channels.card.byPage") : null;
  const metaHref = (b: Biz) => `/api/integrations/meta/start?kind=meta_inbox&business=${b}`;
  const note = c.status === "bitrix"
    ? (c.channel === "whatsapp" ? t("channels.note.bitrixWa") : c.channel === "email" ? null : t("channels.note.bitrixMeta"))
    : c.channel === "messenger" && !c.accountId ? t("channels.note.messengerNew") : c.channel === "form" ? t("channels.note.forms") : null;
  const footer = c.status === "bitrix" && !c.lastAt ? t("channels.card.inBitrix") : c.lastLabel ? t("channels.card.last", { at: c.lastLabel }) : "—";
  return (
    <li className="card flex flex-col p-3.5" data-channel={c.channel} data-status={c.status}>
      <div className="flex items-center gap-2">
        <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-stone"><ChannelIcon channel={c.channel === "form" ? "web" : c.channel === "lead_ads" ? "meta_lead" : c.channel} className="h-[18px] w-[18px]" /></span>
        <h3 className="min-w-0 flex-1 truncate text-body font-semibold">{title(c)}</h3>
        <StatusBadge tone={tone} label={label} />
      </div>
      <div className="mt-2 min-h-[20px] break-words text-small text-ink/80">{c.display || (c.channel === "email" && c.status === "off" ? t("channels.card.mailOwner") : "")}</div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {c.businesses.map((b) => <span key={b} className="inline-flex h-[22px] items-center gap-1 rounded-md bg-stone-2 px-2 text-micro font-medium"><span aria-hidden className={clsx("h-[7px] w-[7px] rounded-full", DOT[b])} />{BIZ_NAME[b]}</span>)}
        {c.accountId && c.services.length > 0 ? (
          <label className="inline-flex h-[22px] items-center rounded-md bg-stone-2 px-1 text-micro font-medium">
            <span className="sr-only">{t("channels.card.defaultService")}</span>→
            <select className="bg-transparent px-1 text-micro font-medium" value={c.defaultService ?? ""} disabled={busy} onChange={(e) => onPatch({ defaultService: e.target.value || null }, t("channels.card.serviceSaved"))}>
              <option value="">{t("channels.card.byAi")}</option>
              {c.services.map((s) => <option key={s} value={s}>{t(`channels.service.${s}`)}</option>)}
            </select>
          </label>
        ) : service ? <span className="inline-flex h-[22px] items-center rounded-md bg-stone-2 px-2 text-micro font-medium">→ {service}</span> : null}
      </div>
      {c.channel === "whatsapp" && (
        <div className="mt-2 rounded-lg bg-stone px-2.5 py-2 text-xs leading-[17px] text-ink/80"><b>{t("channels.wa.coexTitle")}</b> {t("channels.wa.coexText")}</div>
      )}
      {note && <div className={clsx("mt-2 text-xs leading-[17px]", c.status === "bitrix" ? "text-warn-text" : "text-muted")}>{note}</div>}
      {c.error && c.status !== "off" && <div className="mt-2 text-xs leading-[17px] text-warn-text">{c.error}</div>}
      {c.channel === "email" && c.status === "off" && <div className="mt-2 text-xs text-muted">{t("channels.card.mailHint")}</div>}
      <div className="flex-1" />
      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-2.5">
        <span className="min-w-0 flex-1 text-xs text-muted">{footer}</span>
        {c.connect === "whatsapp" && (c.status !== "connected" || !c.accountId) && <button type="button" onClick={onConnectWa} className="btn-primary min-h-[40px] px-3 text-small">{t("channels.card.connect")}</button>}
        {c.connect === "meta" && c.status !== "connected" && (metaReady
          ? <span className="text-micro text-muted" title={metaReady}>{t("channels.card.metaNotReady")}</span>
          : c.businesses.length === 1
            ? <a href={metaHref(c.businesses[0])} className="btn-primary min-h-[40px] px-3 text-small no-underline">{t("channels.card.metaLogin")}</a>
            : <span className="flex gap-1">{c.businesses.map((b) => <a key={b} href={metaHref(b)} className="btn-primary min-h-[40px] px-2.5 text-small no-underline">{t("channels.card.metaLoginBiz", { biz: BIZ_NAME[b] })}</a>)}</span>)}
        {c.connect === "mail" && <Link href="/settings/mail" className={clsx("min-h-[40px] px-3 text-small no-underline", c.status === "off" ? "btn-primary" : "btn-ghost")}>{c.status === "off" ? t("channels.card.connect") : t("channels.card.manage")}</Link>}
        {c.accountId && c.canTest && <button type="button" disabled={busy} onClick={onTest} className="btn-ghost min-h-[40px] px-3 text-small">{t("channels.card.test")}</button>}
      </div>
      {c.accountId && (
        <details className="mt-1 text-small">
          <summary className="min-h-[36px] cursor-pointer py-1.5 text-micro font-semibold text-muted">{t("channels.card.more")}</summary>
          <div className="space-y-2 pb-1">
            {(c.channel === "whatsapp" || c.channel === "instagram" || c.channel === "messenger") && (
              <label className="flex min-h-[36px] items-center gap-2"><input type="checkbox" checked={c.inBitrix} disabled={busy} onChange={(e) => onPatch({ inBitrix: e.target.checked }, t("channels.card.saved"))} />{t("channels.card.inBitrixToggle")}</label>
            )}
            {c.channel === "messenger" && (
              <label className="flex min-h-[36px] items-center gap-2"><input type="checkbox" checked={Boolean(c.humanAgent)} disabled={busy} onChange={(e) => onPatch({ humanAgent: e.target.checked }, t("channels.card.saved"))} />{t("channels.card.humanAgent")}</label>
            )}
            {c.channel === "whatsapp" && (
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={busy} onClick={onSync} className="btn-quiet min-h-[36px] px-2 text-small">{t("channels.tpl.syncButton")}</button>
                <a href={c.provider === "360dialog" ? "https://hub.360dialog.com/" : "https://business.facebook.com/wa/manage/message-templates/"} target="_blank" rel="noopener noreferrer" className="btn-quiet min-h-[36px] px-2 text-small">{t("channels.tpl.create")} ↗</a>
              </div>
            )}
            <button type="button" disabled={busy} onClick={() => onPatch({ off: c.status !== "off" }, c.status === "off" ? t("channels.card.onDone") : t("channels.card.offDone"))} className="btn-quiet min-h-[36px] px-2 text-small">{c.status === "off" ? t("channels.card.turnOn") : t("channels.card.turnOff")}</button>
          </div>
        </details>
      )}
    </li>
  );
}

/** The owner pastes the key himself: Meta (system user token, Phone number ID, WABA ID) or 360dialog (API key and the number). */
function WhatsAppConnect({ card, onClose, onDone }: { card: CardView; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const { guard, dialog } = useStepUp();
  const [provider, setProvider] = useState<"meta" | "360dialog">(card.provider ?? "meta");
  const [biz, setBiz] = useState<Biz>(card.businesses[0] ?? "homestory");
  const [display, setDisplay] = useState(card.display.startsWith("+") ? card.display : "");
  const [phoneId, setPhoneId] = useState("");
  const [wabaId, setWabaId] = useState("");
  const [key, setKey] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    const body = { business: biz, provider, phoneId, wabaId: provider === "meta" ? wabaId || null : null, display: display || null, key };
    const r = await guard(() => call("/api/channels/whatsapp", "POST", body), (x) => x.status === 403 && x.j.stepUp === true);
    setBusy(false);
    if (!r.ok) { setErr(r.j.error ?? t("channels.common.failed")); return; }
    setKey("");
    toast.show({ text: r.j.test?.message ?? t("channels.wa.saved"), tone: r.j.test?.ok ? "ok" : "bad" });
    onDone();
  };
  return (
    <Dialog open onClose={onClose} persistent title={t("channels.wa.title", { biz: BIZ_NAME[biz] })} description={t("channels.wa.description")} size="md">
      <form onSubmit={submit} className="space-y-3" autoComplete="off">
        <div role="group" aria-label={t("channels.wa.provider")} className="flex gap-1.5">
          {(["meta", "360dialog"] as const).map((x) => (
            <button key={x} type="button" aria-pressed={provider === x} onClick={() => setProvider(x)} className={clsx("min-h-[44px] flex-1 rounded-lg border px-2 text-small font-semibold", provider === x ? "border-ink bg-white" : "border-line text-muted")}>{x === "meta" ? "Meta Cloud API" : "360dialog"}</button>
          ))}
        </div>
        {card.businesses.length !== 1 && (
          <select aria-label={t("channels.found.business")} className="input" value={biz} onChange={(e) => setBiz(e.target.value as Biz)}><option value="homestory">HomeStory</option><option value="polar">Polar</option></select>
        )}
        <label className="block"><span className="label">{t("channels.wa.number")}</span><input className="input" inputMode="tel" placeholder="+371 2…" value={display} onChange={(e) => setDisplay(e.target.value)} maxLength={40} required={provider === "360dialog" && !phoneId} /></label>
        <label className="block"><span className="label">Phone number ID{provider === "360dialog" && ` · ${t("channels.wa.optional")}`}</span><input className="input" inputMode="numeric" value={phoneId} onChange={(e) => setPhoneId(e.target.value.trim())} maxLength={40} required={provider === "meta"} />
          <span className="mt-1 block text-micro text-muted">{provider === "meta" ? t("channels.wa.phoneIdMeta") : t("channels.wa.phoneId360")}</span></label>
        {provider === "meta" && (
          <label className="block"><span className="label">WhatsApp Business Account ID</span><input className="input" inputMode="numeric" value={wabaId} onChange={(e) => setWabaId(e.target.value.trim())} maxLength={40} />
            <span className="mt-1 block text-micro text-muted">{t("channels.wa.wabaHint")}</span></label>
        )}
        <label className="block"><span className="label">{provider === "meta" ? t("channels.wa.tokenMeta") : t("channels.wa.key360")}</span>
          <input className="input font-mono" type="password" autoComplete="new-password" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} maxLength={2000} required />
          <span className="mt-1 block text-micro text-muted">{provider === "meta" ? t("channels.wa.tokenMetaHint") : t("channels.wa.key360Hint")}</span></label>
        <p className="rounded-lg bg-stone px-2.5 py-2 text-xs text-ink/80">{t("channels.wa.secretNote")}</p>
        {err && <p role="alert" className="text-small font-semibold text-bad-text">{err}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn-ghost min-h-[44px]" onClick={onClose}>{t("channels.common.cancel")}</button>
          <button className="btn-primary min-h-[44px]" disabled={busy || !key}>{busy ? t("channels.wa.checking") : t("channels.wa.save")}</button>
        </div>
      </form>
      {dialog}
    </Dialog>
  );
}
