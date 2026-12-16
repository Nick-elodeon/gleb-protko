"use client";
import { MicButton, insertAt } from "@/components/ui/mic-button";
import { useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { BizDot } from "@/components/ui";
import { DateTimeField } from "@/components/ui/date-time-field";
import { rigaLocalToIso } from "@/components/ui/datetime";
import { useToast } from "@/components/ui/toast";
import { api as request, errorMessage } from "@/lib/api-client";
import { ContactPicker, type PickedContact } from "@/components/crm/contact-picker";
import { DuplicateWarning, useDuplicateCheck } from "@/components/crm/forms";
import { useClientKey, useSubmit } from "@/components/crm/use-submit";
import { t, intlLocale } from "@/i18n";

type Biz = "polar" | "homestory";
type Dir = "in" | "out" | "note";
const CHANNELS = (): [string, string][] => [["whatsapp", "WhatsApp"], ["phone", t("clients.common.zvonok")], ["instagram", "Instagram"], ["telegram", "Telegram"], ["email", t("clients.common.pochta")], ["sms", "SMS"], ["web", t("clients.common.sayt")]];

const rigaYmd = (d: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Riga" }).format(d);
const presets = [
  { key: "h1", get label() { return t("clients.newInteraction.cherezChas"); }, at: () => new Date(Date.now() + 3600_000).toISOString() },
  { key: "tomorrow", get label() { return t("clients.newInteraction.zavtra"); }, at: () => rigaLocalToIso(`${rigaYmd(new Date(Date.now() + 86_400_000))}T10:00`) },
  { key: "d3", get label() { return t("clients.newInteraction.cherezDnya"); }, at: () => rigaLocalToIso(`${rigaYmd(new Date(Date.now() + 3 * 86_400_000))}T10:00`) },
] as const;

/**
 * «Записать обращение»: client (search or new) + channel + «клиент написал / я написал» + text + optional task.
 * Works without any connected channel: this is the manual replacement of the webhook.
 */
export function NewInteraction({ defaultBiz, contact: preset, channel: ch0, dir: dir0 }: { defaultBiz: Biz | null; contact: PickedContact | null; channel?: string; dir?: Dir }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const key = useClientKey();
  const [contact, setContact] = useState<PickedContact | null>(preset);
  const [isNew, setIsNew] = useState(false);
  const [nc, setNc] = useState({ name: "", phone: "", email: "", language: "lv" });
  const [allowDup, setAllowDup] = useState(false);
  const [biz, setBiz] = useState<Biz | "">(preset?.businesses.length === 1 ? preset.businesses[0] : defaultBiz ?? "");
  const [dir, setDir] = useState<Dir>(dir0 ?? "in");
  const [channel, setChannel] = useState(ch0 && CHANNELS().some(([v]) => v === ch0) ? ch0 : "whatsapp");
  const [text, setText] = useState("");
  const [at, setAt] = useState<string | null>(null);
  const [custom, setCustom] = useState(false);
  const [noReply, setNoReply] = useState(false);
  const [withTask, setWithTask] = useState(false);
  const [taskTitle, setTaskTitle] = useState("");
  const [due, setDue] = useState<string | null>(null);
  const [preset_, setPreset] = useState<string>("");
  const [err, setErr] = useState<string | null>(null);
  const dups = useDuplicateCheck(isNew ? nc.phone : "", isNew ? nc.email : "");
  const name = contact?.name ?? nc.name;
  const defaultTitle = dir === "in" ? t("clients.newInteraction.otvetit", { name: name || t("clients.newInteraction.klientu") }) : t("clients.newInteraction.vernutsyaKKlientu", { name: name || "" }).trim();
  const dirs: [Dir, string, string][] = [["in", t("clients.newInteraction.klientNapisalIliPozvonil"), t("clients.newInteraction.vhodyaschee")], ["out", t("clients.newInteraction.yaNapisalIliPozvonil"), t("clients.newInteraction.ishodyaschee")], ["note", t("common.common.zametka"), t("common.common.zametka")]];
  const who = contact ? true : isNew && nc.name.trim().length > 0;
  const blocked = isNew && dups.length > 0 && !allowDup;
  const canSave = who && !!biz && text.trim().length > 0 && !blocked && (!withTask || (due !== null));

  const submit = () => run(async () => {
    setErr(null);
    try {
      const r = await request<{ conversationId: string }>("/api/inbox", { method: "POST", body: {
        business: biz, channel, direction: dir, text, at, needsReply: dir === "in" ? !noReply : undefined, clientKey: key.get(),
        ...(contact ? { contactId: contact.id } : { newContact: { name: nc.name, phone: nc.phone || undefined, email: nc.email || undefined, language: nc.language, source: channel, allowDuplicate: allowDup } }),
        ...(withTask && due ? { task: { title: taskTitle.trim() || defaultTitle, dueAt: due } } : {}),
      } });
      key.renew();
      toast.ok(withTask ? t("clients.newInteraction.zvonokZapisanZadachaSozdana") : t("clients.newInteraction.zapisano"));
      router.push(`/inbox/${r.conversationId}`);
    } catch (e) { setErr(errorMessage(e)); }
  });

  return (
    <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); if (canSave) void submit(); }}>
      <section className="card space-y-4 p-4 md:p-5">
        <h2 className="h2">{t("clients.newInteraction.kto")}</h2>
        {!isNew && <ContactPicker value={contact} onChange={(c) => { setContact(c); if (c && c.businesses.length === 1) setBiz(c.businesses[0]); }} autoFocus={!preset} onNew={(n) => { setIsNew(true); setNc({ ...nc, name: n }); }} />}
        {!contact && !isNew && <button type="button" className="btn-ghost min-h-[44px] w-full sm:w-auto" onClick={() => setIsNew(true)}>{t("clients.newInteraction.novyyKlient")}</button>}
        {isNew && (
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="sm:col-span-2"><span className="label">{t("common.common.imya")}</span><input autoFocus required maxLength={120} className="input" value={nc.name} onChange={(e) => setNc({ ...nc, name: e.target.value })} /></label>
            <label><span className="label">{t("common.common.telefon")}</span><input className="input" inputMode="tel" maxLength={30} autoComplete="off" placeholder="+371 2000 0000" value={nc.phone} onChange={(e) => setNc({ ...nc, phone: e.target.value })} /></label>
            <label><span className="label">{t("common.common.pochta")}</span><input className="input" type="email" maxLength={120} value={nc.email} onChange={(e) => setNc({ ...nc, email: e.target.value })} /></label>
            <div className="sm:col-span-2"><DuplicateWarning dups={dups} confirmed={allowDup} onConfirm={setAllowDup} /></div>
            <div className="sm:col-span-2"><button type="button" className="btn-quiet" onClick={() => { setIsNew(false); setNc({ name: "", phone: "", email: "", language: "lv" }); }}>{t("clients.newInteraction.vybratSuschestvuyuschegoKlienta")}</button></div>
          </div>
        )}
        <fieldset>
          <legend className="label">{t("common.more.biznes")}</legend>
          <div className="flex flex-wrap gap-2">
            {(["polar", "homestory"] as const).map((b) => (
              <button key={b} type="button" aria-pressed={biz === b} onClick={() => setBiz(b)} className={clsx("flex min-h-[44px] items-center gap-2 rounded-xl border px-4 text-sm font-semibold", biz === b ? "border-primary bg-primary/[0.06]" : "border-line hover:bg-stone")}>
                <BizDot biz={b} />{b === "polar" ? "Polar" : "HomeStory"}
              </button>
            ))}
          </div>
        </fieldset>
      </section>

      <section className="card space-y-4 p-4 md:p-5">
        <h2 className="h2">{t("clients.newInteraction.chtoProizoshlo")}</h2>
        <div role="radiogroup" aria-label={t("clients.newInteraction.chtoProizoshlo2")} className="grid gap-2 sm:grid-cols-3">
          {dirs.map(([v, l]) => (
            <button key={v} type="button" role="radio" aria-checked={dir === v} onClick={() => setDir(v)} className={clsx("min-h-[48px] rounded-xl border px-3 py-2 text-left text-sm font-semibold", dir === v ? "border-primary bg-primary/[0.06] text-ink" : "border-line text-muted hover:bg-stone")}>{l}</button>
          ))}
        </div>
        <label className="block"><span className="label">{t("clients.common.kanal")}</span>
          <select className="input" value={channel} onChange={(e) => setChannel(e.target.value)}>{CHANNELS().map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label className="block"><span className="label">{dir === "in" ? t("clients.newInteraction.chtoNapisalIliSkazal") : dir === "out" ? t("clients.newInteraction.chtoVyOtvetiliIli") : t("common.common.zametka")}</span>
          <textarea required rows={4} maxLength={4000} className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder={dir === "in" ? t("clients.newInteraction.naprimerHochetShtoryV") : t("clients.newInteraction.korotkoChtoVazhnoPomnit")} /></label>
        <MicButton business={biz || undefined} onText={(said) => setText((v) => insertAt(v, said, v.length, v.length).value.slice(0, 4000))} />
        {dir === "in" && <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-[rgb(var(--accent))]" checked={noReply} onChange={(e) => setNoReply(e.target.checked)} />{t("clients.newInteraction.etoZvonokIliVopros")}</label>}
        <div>
          {!custom ? <p className="text-sm text-muted">{t("clients.newInteraction.vremyaSeychas")}<button type="button" className="inline-flex min-h-[44px] items-center font-semibold text-primary underline" onClick={() => setCustom(true)}>{t("clients.newInteraction.ukazatDrugoe")}</button></p>
            : <DateTimeField label={t("clients.newInteraction.kogdaEtoBylo")} value={at} onChange={setAt} />}
        </div>
      </section>

      <section className="card space-y-3 p-4 md:p-5">
        <label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" className="h-4 w-4 accent-[rgb(var(--accent))]" checked={withTask} onChange={(e) => { setWithTask(e.target.checked); if (e.target.checked && !due) { setDue(presets[0].at()); setPreset("h1"); } }} />{t("clients.newInteraction.postavitZadachuSoSrokom")}</label>
        {withTask && (
          <div className="space-y-3">
            <label className="block"><span className="label">{t("common.common.chtoSdelat")}</span><input className="input" maxLength={300} placeholder={defaultTitle} value={taskTitle} onChange={(e) => setTaskTitle(e.target.value)} /></label>
            <div className="flex flex-wrap gap-2" role="group" aria-label={t("clients.newInteraction.srokZadachi")}>
              {presets.map((p) => <button key={p.key} type="button" aria-pressed={preset_ === p.key} className={clsx("min-h-[40px] rounded-full border px-3.5 text-sm font-semibold", preset_ === p.key ? "border-primary bg-primary/[0.06]" : "border-line text-muted hover:bg-stone")} onClick={() => { setPreset(p.key); setDue(p.at()); }}>{p.label}</button>)}
              <button type="button" aria-pressed={preset_ === "custom"} className={clsx("min-h-[40px] rounded-full border px-3.5 text-sm font-semibold", preset_ === "custom" ? "border-primary bg-primary/[0.06]" : "border-line text-muted hover:bg-stone")} onClick={() => { setPreset("custom"); setDue(null); }}>{t("clients.newInteraction.svoeVremya")}</button>
            </div>
            {preset_ === "custom" && <DateTimeField label={t("common.common.srok")} value={due} onChange={setDue} />}
            {due && preset_ !== "custom" && <p className="text-xs text-muted">{t("clients.newInteraction.srokPoRige", { Date: new Intl.DateTimeFormat(intlLocale(), { timeZone: "Europe/Riga", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(due)) })}</p>}
          </div>
        )}
      </section>

      {err && <p role="alert" className="rounded-lg bg-bad/10 px-3 py-2 text-sm text-bad-text">{err}</p>}
      <div className="sticky bottom-[72px] z-10 -mx-4 border-t border-line bg-white/95 px-4 py-3 backdrop-blur md:static md:mx-0 md:border-0 md:bg-transparent md:p-0 lg:bottom-0">
        <button disabled={!canSave || busy} className="btn-primary min-h-[48px] w-full md:w-auto md:px-8">{busy ? t("common.common.zapisyvayu") : t("common.common.zapisat")}</button>
        {!canSave && !busy && <p className="mt-1.5 text-xs text-muted">{!who ? t("clients.newInteraction.vyberiteKlientaIliDobavte") : !biz ? t("clients.newInteraction.vyberiteBiznes") : blocked ? t("clients.common.takoyKlientUzheEst") : !text.trim() ? t("clients.newInteraction.napishiteChtoProizoshlo") : t("clients.newInteraction.ukazhiteSrokZadachi")}</p>}
      </div>
    </form>
  );
}
