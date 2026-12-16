"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { t } from "@/i18n";
import { useStepUp } from "@/components/security/step-up";
import { Dialog } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import { AccessBox } from "./access-box";
import { FlagsFields } from "./invite-dialog";
import { ALL_BIZ, JOB_ORDER, needsCode, raw, roleForJob, type Biz, type Flags, type Job, type Person, type PresetInfo, type Role, type Sections, type ShiftCfg } from "./team-api";
import { PresetChips, SectionsFields, ShiftFields } from "./access-settings";
import { bizLabel, jobHint, jobLabel, langLabel } from "./text";

const BIZ_CHOICES: Biz[][] = [["polar"], ["homestory"], ["polar", "homestory"]];
const pick = (on: boolean) => clsx("min-h-[44px] rounded-xl border px-2 text-body font-semibold", on ? "border-primary bg-primary/10 text-ink" : "border-line bg-white text-muted hover:text-ink");
const limitText = (c: number | null) => (c == null ? "" : String(c / 100).replace(".", ","));

/** Карточка человека: должность, бизнесы, язык, права словами и предпросмотр «что увидит и сможет». */
export function PersonDialog({ person, isMe, onClose, presets }: { person: Person; isMe: boolean; onClose: () => void; presets: PresetInfo[] }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const { guard, dialog: stepUpDialog } = useStepUp();
  const owner = person.role === "owner";
  const [name, setName] = useState(person.name);
  const [job, setJob] = useState<Job>(person.job);
  const [biz, setBiz] = useState<Biz[]>(person.businesses.length ? person.businesses : ALL_BIZ);
  const [locale, setLocale] = useState<"ru" | "lv">(person.locale);
  const [flags, setFlags] = useState<Flags>(person.flags);
  const [limit, setLimit] = useState(limitText(person.approveLimitCents));
  const [sections, setSections] = useState<Sections>(person.sections);
  const [shift, setShift] = useState<ShiftCfg>(person.shift);
  const [preset, setPreset] = useState<string | null>(null);
  const applyPreset = (p: PresetInfo) => { setPreset(p.id); setJob(p.job); setBiz(p.businesses); setFlags(p.flags); setSections(p.sections); };
  const [viewOnly, setViewOnly] = useState(person.role === "viewer");
  const role: Role = viewOnly ? "viewer" : roleForJob(job);

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const body: Record<string, unknown> = {};
      if (name.trim() && name.trim() !== person.name) body.name = name.trim();
      if (job !== person.job) body.job = job;
      if (role !== person.role) body.role = role;
      if (biz.join() !== person.businesses.join()) body.businesses = biz;
      if (locale !== person.locale) body.locale = locale;
      if (!owner) {
        const f: Partial<Flags> = {};
        (Object.keys(flags) as (keyof Flags)[]).forEach((k) => { if (flags[k] !== person.flags[k]) f[k] = flags[k]; });
        if (Object.keys(f).length) body.flags = f;
        const lim = flags.approve && limit.trim() ? Number(limit.replace(",", ".")) : null;
        const cur = person.approveLimitCents == null ? null : person.approveLimitCents / 100;
        if (lim !== cur && Number.isFinite(lim ?? 0)) body.approveLimitEur = lim;
      }
      if (!owner && JSON.stringify(sections) !== JSON.stringify(person.sections)) body.sections = sections;
      if (JSON.stringify(shift) !== JSON.stringify(person.shift)) body.shift = shift;
      if (!Object.keys(body).length) { onClose(); return; }
      const r = await guard(() => raw(`/api/team/${person.id}`, "PATCH", body), needsCode);
      if (!r.ok) { toast.error(new Error(r.data.error || t("team.err.network")), t("team.person.saveFailed")); return; }
      toast.ok(t("team.person.saved"));
      router.refresh(); onClose();
    });
  };

  return (
    <>
      <Dialog open onClose={onClose} size="lg" title={person.name || person.email} persistent
        description={<span className="break-all">{t("team.person.login", { login: person.email })}</span>}
        footer={<>
          <button type="button" className="btn-ghost min-h-[44px]" onClick={onClose}>{t("team.cancel")}</button>
          <button type="submit" form="person-form" className="btn-primary min-h-[44px]" disabled={busy || !biz.length}>{busy ? "…" : t("team.person.save")}</button>
        </>}>
        <form id="person-form" onSubmit={save} className="space-y-4">
          <label className="block"><span className="label">{t("team.field.name")}</span>
            <input required maxLength={80} className="input w-full" value={name} onChange={(e) => setName(e.target.value)} /></label>
          {!owner && !isMe && <PresetChips presets={presets} value={preset} onPick={applyPreset} />}
          <fieldset>
            <legend className="label">{t("team.field.job")}</legend>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              {JOB_ORDER.map((j) => <button key={j} type="button" aria-pressed={job === j} disabled={isMe && j !== "owner"} onClick={() => setJob(j)} className={pick(job === j)}>{jobLabel(j)}</button>)}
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
          <fieldset>
            <legend className="label">{t("team.field.language")}</legend>
            <div className="grid grid-cols-2 gap-2">
              {(["ru", "lv"] as const).map((l) => <button key={l} type="button" aria-pressed={locale === l} onClick={() => setLocale(l)} className={pick(locale === l)}>{langLabel(l)}</button>)}
            </div>
          </fieldset>
          {owner ? <p className="rounded-xl bg-stone p-3 text-body text-muted">{t("team.person.ownerAll")}</p> : (
            <>
              <FlagsFields flags={flags} setFlags={setFlags} limit={limit} setLimit={setLimit} />
              <label className="flex min-h-[44px] items-center gap-2 text-body">
                <input type="checkbox" className="h-5 w-5" checked={viewOnly} onChange={(e) => setViewOnly(e.target.checked)} />
                <span>{t("team.person.viewOnly")}</span>
              </label>
            </>
          )}
          {!owner && <SectionsFields value={sections} onChange={setSections} />}
          <ShiftFields value={shift} onChange={setShift} businesses={biz} />
          <AccessBox job={job} role={role} businesses={biz.length ? biz : ALL_BIZ} flags={flags} limitEur={flags.approve ? limit : ""} sections={owner ? null : sections} name={name} />
        </form>
      </Dialog>
      {stepUpDialog}
    </>
  );
}
