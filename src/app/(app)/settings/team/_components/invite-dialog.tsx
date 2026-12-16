"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { t } from "@/i18n";
import { useStepUp } from "@/components/security/step-up";
import { Dialog } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import { InfoTip } from "@/components/ui/info-tip";
import { copyText } from "@/components/inbox/thread";
import { AccessBox } from "./access-box";
import { ALL_BIZ, JOB_ORDER, NO_SHIFT, needsCode, raw, type Biz, type Flags, type Job, type PresetInfo, type Sections, type ShiftCfg } from "./team-api";
import { PresetChips, SectionsFields, ShiftFields } from "./access-settings";
import { bizLabel, jobHint, jobLabel, langLabel } from "./text";

const NO_FLAGS: Flags = { finance: false, health: false, export: false, approve: false };
const BIZ_CHOICES: Biz[][] = [["polar"], ["homestory"], ["polar", "homestory"]];
const pick = (on: boolean) => clsx("min-h-[44px] rounded-xl border px-2 text-body font-semibold", on ? "border-primary bg-primary/10 text-ink" : "border-line bg-white text-muted hover:text-ink");

export type SendOutcome = { status: "sent"; channel: "email" | "whatsapp" } | { status: "fallback"; channel: "email" | "whatsapp"; reason: string; waLink?: string } | { status: "link_only" };

/** Ссылка на один раз: показывается сразу после создания, дальше в базе только отпечаток. После отправки системой — кому ушло, а при сбое — почему и что делать. */
export function LinkDialog({ open, onClose, title, url, expiresText, note, outcome, contact }: { open: boolean; onClose: () => void; title: string; url: string; expiresText: string; note?: string; outcome?: SendOutcome; contact?: string }) {
  const toast = useToast();
  const sent = outcome?.status === "sent";
  const failed = outcome?.status === "fallback" ? outcome : null;
  return (
    <Dialog open={open} onClose={onClose} title={sent ? t("team.send.sentTitle") : title} persistent
      description={sent ? t("team.send.sentLead", { contact: contact ?? "" }) : <>{t("team.link.lead")} {expiresText}</>}
      footer={<>
        {failed?.waLink && <a className="btn-ghost inline-flex min-h-[44px] items-center" href={failed.waLink} target="_blank" rel="noopener noreferrer">{t("team.send.openWhatsapp")}</a>}
        <button className="btn-ghost min-h-[44px]" onClick={async () => toast.show({ text: (await copyText(url)) ? t("team.link.copied") : t("team.link.copyFailed"), tone: "ok" })}>{t("team.link.copy")}</button>
        <button className="btn-primary min-h-[44px]" onClick={onClose}>{t("team.link.done")}</button>
      </>}>
      {failed && <p className="mb-3 rounded-xl bg-warn/10 p-3 text-body" role="status">{t("team.send.failed", { reason: failed.reason })}</p>}
      <label className="block"><span className="label">{t("team.link.field")}</span>
        <input readOnly className="input num w-full select-all" value={url} onFocus={(e) => e.currentTarget.select()} aria-label={t("team.link.field")} /></label>
      <p className="mt-3 text-small text-muted">{sent ? t("team.send.expires") : note ?? t("team.link.onceNote")}</p>
    </Dialog>
  );
}

/** «Пригласить»: имя, как отправить (e-mail / WhatsApp), роль-набор, бизнес, разделы, рабочие часы, «что увидит» → ссылка на 72 часа. */
export function InviteDialog({ open, onClose, presets }: { open: boolean; onClose: () => void; presets: PresetInfo[] }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const { guard, dialog: stepUpDialog } = useStepUp();
  const [name, setName] = useState("");
  const [channel, setChannel] = useState<"email" | "whatsapp">("email");
  const [contact, setContact] = useState("");
  const [preset, setPreset] = useState<string | null>(null);
  const [job, setJob] = useState<Job>("manager");
  const [biz, setBiz] = useState<Biz[]>(ALL_BIZ);
  const [locale, setLocale] = useState<"ru" | "lv">("ru");
  const [more, setMore] = useState(false);
  const [flags, setFlags] = useState<Flags>(NO_FLAGS);
  const [limit, setLimit] = useState("");
  const [sections, setSections] = useState<Sections>(null);
  const [shift, setShift] = useState<ShiftCfg>(NO_SHIFT);
  const [made, setMade] = useState<{ url: string; expiresAt: string; outcome: SendOutcome; contact: string } | null>(null);

  const reset = () => { setName(""); setContact(""); setPreset(null); setJob("manager"); setBiz(ALL_BIZ); setLocale("ru"); setMore(false); setFlags(NO_FLAGS); setLimit(""); setSections(null); setShift(NO_SHIFT); };
  const applyPreset = (p: PresetInfo) => { setPreset(p.id); setJob(p.job); setBiz(p.businesses); setFlags(p.flags); setSections(p.sections); };
  const phone = channel === "whatsapp";
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const lim = flags.approve && limit.trim() ? Number(limit.replace(",", ".")) : null;
      const r = await guard(() => raw<{ url: string; expiresAt: string; outcome: SendOutcome }>("/api/team/invites", "POST", {
        nameHint: name || undefined, job, businesses: biz, locale, flags, approveLimitEur: lim != null && Number.isFinite(lim) ? lim : null,
        channel: contact.trim() ? channel : "link", contact: contact.trim(), preset, sections, shift: shift.mode === "own" || shift.vacations.length ? shift : null,
      }), needsCode);
      if (!r.ok) { toast.error(new Error(r.data.error || t("team.err.network")), t("team.invite.failed")); return; }
      setMade({ url: r.data.url, expiresAt: r.data.expiresAt, outcome: r.data.outcome, contact: contact.trim() });
      reset(); router.refresh();
    });
  };

  if (made) {
    return <LinkDialog open onClose={() => { setMade(null); onClose(); }} title={t("team.invite.readyTitle")} url={made.url} expiresText={t("team.invite.expiresIn")} outcome={made.outcome} contact={made.contact} />;
  }
  return (
    <>
      <Dialog open={open} onClose={onClose} title={t("team.invite.title")} description={t("team.invite.lead")} persistent size="lg"
        footer={<>
          <button type="button" className="btn-ghost min-h-[44px]" onClick={onClose}>{t("team.cancel")}</button>
          <button type="submit" form="invite-form" className="btn-primary min-h-[44px]" disabled={busy || !biz.length}>{busy ? "…" : contact.trim() ? (phone ? t("team.invite.sendWhatsapp") : t("team.invite.sendEmail")) : t("team.invite.create")}</button>
        </>}>
        <form id="invite-form" onSubmit={submit} className="space-y-4">
          <label className="block"><span className="label">{t("team.invite.name")}</span>
            <input autoFocus maxLength={80} className="input w-full" placeholder={t("team.invite.namePh")} value={name} onChange={(e) => setName(e.target.value)} /></label>
          <fieldset>
            <legend className="label">{t("team.invite.how")}</legend>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" aria-pressed={!phone} onClick={() => setChannel("email")} className={pick(!phone)}>{t("team.invite.byEmail")}</button>
              <button type="button" aria-pressed={phone} onClick={() => setChannel("whatsapp")} className={pick(phone)}>{t("team.invite.byWhatsapp")}</button>
            </div>
            <input className="input mt-2 w-full" type={phone ? "tel" : "email"} inputMode={phone ? "tel" : "email"} autoComplete="off" maxLength={120}
              placeholder={phone ? t("team.invite.phonePh") : t("team.invite.emailPh")} aria-label={phone ? t("team.invite.byWhatsapp") : t("team.invite.byEmail")} value={contact} onChange={(e) => setContact(e.target.value)} />
            <p className="mt-1 text-small text-muted">{phone ? t("team.invite.whatsappHint", { biz: biz.length === 1 && biz[0] === "polar" ? "Polar" : "HomeStory" }) : t("team.invite.emailHint")} {t("team.invite.ttl")}</p>
          </fieldset>
          <PresetChips presets={presets.filter((p) => p.invitable)} value={preset} onPick={applyPreset} />
          <fieldset>
            <legend className="label">{t("team.field.job")}</legend>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {JOB_ORDER.filter((j) => j !== "owner").map((j) => <button key={j} type="button" aria-pressed={job === j} onClick={() => { setJob(j); setPreset(null); }} className={pick(job === j)}>{jobLabel(j)}</button>)}
            </div>
            <p className="mt-1 text-small text-muted">{jobHint(job)}</p>
          </fieldset>
          <fieldset>
            <legend className="label">{t("team.field.business")}</legend>
            <div className="grid grid-cols-3 gap-2">
              {BIZ_CHOICES.map((b) => {
                const on = b.length === biz.length && b.every((x) => biz.includes(x));
                return <button key={b.join()} type="button" aria-pressed={on} onClick={() => setBiz(b)} className={pick(on)}>{bizLabel(b)}</button>;
              })}
            </div>
          </fieldset>
          <SectionsFields value={sections} onChange={setSections} />
          <ShiftFields value={shift} onChange={setShift} businesses={biz} />
          <fieldset>
            <legend className="label">{t("team.field.language")}</legend>
            <div className="grid grid-cols-2 gap-2">
              {(["ru", "lv"] as const).map((l) => <button key={l} type="button" aria-pressed={locale === l} onClick={() => setLocale(l)} className={pick(locale === l)}>{langLabel(l)}</button>)}
            </div>
            <p className="mt-1 text-small text-muted">{t("team.invite.langHint")}</p>
          </fieldset>
          <button type="button" className="text-body font-semibold text-primary hover:underline" aria-expanded={more} onClick={() => setMore(!more)}>{more ? t("team.invite.lessRights") : t("team.invite.moreRights")}</button>
          {more && <FlagsFields flags={flags} setFlags={setFlags} limit={limit} setLimit={setLimit} />}
          <AccessBox job={job} businesses={biz.length ? biz : ALL_BIZ} flags={flags} limitEur={flags.approve ? limit : ""} sections={sections} name={name} />
        </form>
      </Dialog>
      {stepUpDialog}
    </>
  );
}

/** Права-флаги словами: деньги, анкеты здоровья, выгрузки, одобрение до суммы. */
export function FlagsFields({ flags, setFlags, limit, setLimit, disabled }: { flags: Flags; setFlags: (f: Flags) => void; limit: string; setLimit: (v: string) => void; disabled?: boolean }) {
  const row = (k: keyof Flags, label: string, tip: string) => (
    <label key={k} className="flex min-h-[44px] items-center gap-2 text-body">
      <input type="checkbox" className="h-5 w-5" disabled={disabled} checked={flags[k]} onChange={(e) => setFlags({ ...flags, [k]: e.target.checked })} />
      <span>{label}</span><InfoTip text={tip} label={label} />
    </label>
  );
  return (
    <div className="space-y-1 rounded-xl bg-stone p-3">
      {row("finance", t("team.flag.finance"), t("team.flag.financeTip"))}
      {row("health", t("team.flag.health"), t("team.flag.healthTip"))}
      {row("export", t("team.flag.export"), t("team.flag.exportTip"))}
      {row("approve", t("team.flag.approve"), t("team.flag.approveTip"))}
      {flags.approve && (
        <label className="block pl-7"><span className="label">{t("team.flag.limit")}</span>
          <input inputMode="decimal" disabled={disabled} className="input w-40" placeholder={t("team.flag.limitPh")} value={limit} onChange={(e) => setLimit(e.target.value)} /></label>
      )}
    </div>
  );
}
