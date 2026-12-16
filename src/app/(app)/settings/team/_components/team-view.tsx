"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { t } from "@/i18n";
import { Avatar, Pill } from "@/components/ui";
import { ConfirmDialog } from "@/components/ui/confirm";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import { InfoTip } from "@/components/ui/info-tip";
import { DisableDialog } from "./disable-dialog";
import { InviteDialog, LinkDialog, type SendOutcome } from "./invite-dialog";
import { PersonDialog } from "./person-dialog";
import { BizWeeksContext, type BizWeeks } from "./access-settings";
import { raw, SECTION_NAMES, type InviteItem, type NowState, type Person, type PresetInfo } from "./team-api";
import { bizLabel, jobLabel, lastSeen, langLabel, leftText, whenText } from "./text";

/** «Настройки → Команда»: люди, приглашения по ссылке, отключение. Только владелец. */
/** `bizWeeks`: the live hours of the businesses («Настройки → Распределение»), shown under «Как у бизнеса». */
export function TeamView({ people, invites, meId, presets, bizWeeks }: { people: Person[]; invites: InviteItem[]; meId: string; presets: PresetInfo[]; bizWeeks?: BizWeeks }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [inviting, setInviting] = useState(people.length <= 1);
  const [edit, setEdit] = useState<Person | null>(null);
  const [disable, setDisable] = useState<Person | null>(null);
  const [reset, setReset] = useState<Person | null>(null);
  const [link, setLink] = useState<{ title: string; url: string; outcome?: SendOutcome; contact?: string } | null>(null);
  const [revoke, setRevoke] = useState<InviteItem | null>(null);

  const reopen = (p: Person) => run(async () => {
    const r = await raw(`/api/team/${p.id}`, "PATCH", { active: true });
    if (!r.ok) { toast.error(new Error(r.data.error || t("team.err.network")), t("team.person.saveFailed")); return; }
    toast.ok(t("team.person.reopened")); router.refresh();
  });
  const makeReset = (p: Person) => run(async () => {
    const r = await raw<{ url: string }>(`/api/team/${p.id}/invite-link`, "POST");
    setReset(null);
    if (!r.ok) { toast.error(new Error(r.data.error || t("team.err.network")), t("team.invite.failed")); return; }
    setLink({ title: t("team.reset.linkTitle", { name: p.name }), url: r.data.url }); router.refresh();
  });
  const resend = (i: InviteItem) => run(async () => {
    const r = await raw<{ url: string; outcome: SendOutcome }>(`/api/team/invites/${i.id}/resend`, "POST", {});
    if (!r.ok) { toast.error(new Error(r.data.error || t("team.err.network")), t("team.invite.failed")); return; }
    setLink({ title: t("team.invite.readyTitle"), url: r.data.url, outcome: r.data.outcome, contact: i.contact }); router.refresh();
  });
  const doRevoke = (i: InviteItem) => run(async () => {
    const r = await raw(`/api/team/invites/${i.id}`, "DELETE");
    setRevoke(null);
    if (!r.ok) { toast.error(new Error(r.data.error || t("team.err.network")), t("team.invites.revokeFailed")); return; }
    toast.ok(t("team.invites.revoked")); router.refresh();
  });

  const pending = invites.filter((i) => i.status === "pending").length;
  const active = people.filter((p) => p.active);
  const onShift = active.filter((p) => p.now.state === "on").length;
  return (
    <BizWeeksContext.Provider value={bizWeeks ?? null}>
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-primary min-h-[44px] w-full sm:w-auto" onClick={() => setInviting(true)}>{t("team.invite.button")}</button>
        <InfoTip text={t("team.invite.tip")} label={t("team.invite.button")} />
      </div>

      <section aria-label={t("team.people.title")}>
        <h2 className="h2 mb-1">{t("team.people.title")}</h2>
        <p className="mb-2 text-small text-muted" data-testid="team-summary">{t("team.people.summary", { n: active.length, on: onShift })} {t("team.people.rule")}</p>
        <ul className="card divide-y divide-line">
          {people.map((p) => (
            <li key={p.id} className={clsx("flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-3", !p.active && "bg-stone/60")} data-testid="person-row">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <Avatar name={p.name || p.email} size={36} />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-body font-semibold">
                    <span>{p.name}</span>
                    {p.id === meId && <span className="text-small font-normal text-muted">{t("team.person.you")}</span>}
                    {p.active ? <Pill tone="ok">{t("team.person.active")}</Pill> : <Pill tone="bad">{t("team.person.disabled")}</Pill>}
                  </div>
                  <div className="text-small text-muted">{[jobLabel(p.job), bizLabel(p.businesses), langLabel(p.locale)].join(" · ")}</div>
                  <div className="text-small"><NowText now={p.now} /> <span className="text-muted">· {sectionsText(p)}</span></div>
                  <div className="text-small text-muted">{[p.telegramLinked ? t("team.person.tgOn") : t("team.person.tgOff"), p.active ? lastSeen(p.lastLoginAt) : t("team.person.disabledAt", { when: p.disabledAt ? whenText(p.disabledAt) : "—" })].join(" · ")}</div>
                  {!p.active && p.workTotal > 0 && <a className="link text-small font-semibold" href={`?handover=${p.id}`}>{t("team.person.workLeft", { n: p.workTotal })}</a>}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={() => setEdit(p)}>{t("team.person.edit")}</button>
                {p.active && <button type="button" className="btn-quiet min-h-[44px] text-small font-semibold text-primary" disabled={busy} onClick={() => setReset(p)}>{t("team.person.resetLink")}</button>}
                {p.id !== meId && (p.active
                  ? <button type="button" className="btn-quiet min-h-[44px] text-small font-semibold text-bad-text" disabled={busy} onClick={() => setDisable(p)}>{t("team.person.disable")}</button>
                  : <button type="button" className="btn-quiet min-h-[44px] text-small font-semibold text-primary" disabled={busy} onClick={() => void reopen(p)}>{t("team.person.reopen")}</button>)}
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section aria-label={t("team.invites.title")}>
        <div className="mb-2 flex items-center gap-1.5">
          <h2 className="h2">{t("team.invites.title")}</h2>
          {pending > 0 && <Pill tone="warn">{t("team.invites.pendingCount", { n: pending })}</Pill>}
        </div>
        {invites.length === 0 ? <div className="card px-5 py-6 text-body text-muted">{t("team.invites.empty")}</div> : (
          <ul className="card divide-y divide-line" data-testid="invite-journal">
            {invites.map((i) => (
              <li key={i.id} className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-center sm:gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-body font-semibold">
                    <span>{i.kind === "reset" ? t("team.invites.resetFor", { name: i.nameHint || "—" }) : i.nameHint || t("team.invites.noName")}</span>
                    <InviteStatus i={i} />
                  </div>
                  <div className="text-small text-muted">{i.kind === "join" ? [jobLabel(i.job), bizLabel(i.businesses), langLabel(i.locale), channelText(i)].join(" · ") : t("team.invites.resetNote")}</div>
                  {i.sendError && i.status === "pending" && <div className="text-small text-bad-text">{t("team.send.failedShort", { reason: i.sendError })}</div>}
                  <div className="text-small text-muted">{t("team.invites.byWhen", { who: i.createdByName ?? "—", when: whenText(i.createdAt) })}{i.status === "accepted" && i.acceptedAt ? ` · ${t("team.invites.acceptedBy", { who: i.acceptedUserName ?? "—", when: whenText(i.acceptedAt) })}` : ""}{i.status === "revoked" && i.revokedAt ? ` · ${t("team.invites.revokedBy", { who: i.revokedByName ?? "—", when: whenText(i.revokedAt) })}` : ""}</div>
                </div>
                {(i.status === "pending" || i.status === "expired") && i.kind === "join" && <button type="button" className="btn-quiet min-h-[44px] text-small font-semibold text-primary" disabled={busy} onClick={() => void resend(i)}>{t("team.invites.resend")}</button>}
                {i.status === "pending" && <button type="button" className="btn-quiet min-h-[44px] text-small font-semibold text-bad-text" disabled={busy} onClick={() => setRevoke(i)}>{t("team.invites.revoke")}</button>}
              </li>
            ))}
          </ul>
        )}
      </section>

      <InviteDialog open={inviting} onClose={() => setInviting(false)} presets={presets} />
      {edit && <PersonDialog key={edit.id} person={edit} isMe={edit.id === meId} onClose={() => setEdit(null)} presets={presets} />}
      {disable && <DisableDialog person={disable} onClose={() => setDisable(null)} />}
      <ConfirmDialog open={!!reset} onClose={() => setReset(null)} busy={busy} title={t("team.reset.title", { name: reset?.name ?? "" })} description={t("team.reset.text")}
        confirmLabel={t("team.reset.confirm")} cancelLabel={t("team.cancel")} onConfirm={async () => { if (reset) await makeReset(reset); }} />
      <ConfirmDialog open={!!revoke} onClose={() => setRevoke(null)} busy={busy} danger title={t("team.invites.revokeTitle")} description={t("team.invites.revokeText")}
        confirmLabel={t("team.invites.revoke")} cancelLabel={t("team.cancel")} onConfirm={async () => { if (revoke) await doRevoke(revoke); }} />
      {link && <LinkDialog open onClose={() => setLink(null)} title={link.title} url={link.url} expiresText={t("team.invite.expiresIn")} note={link.outcome ? undefined : t("team.reset.note")} outcome={link.outcome} contact={link.contact} />}
    </div>
    </BizWeeksContext.Provider>
  );
}

function InviteStatus({ i }: { i: InviteItem }) {
  if (i.status === "pending") return <Pill tone="warn">{t("team.invites.pending", { left: leftText(i.expiresAt) })}</Pill>;
  if (i.status === "accepted") return <Pill tone="ok">{t("team.invites.accepted")}</Pill>;
  if (i.status === "revoked") return <Pill>{t("team.invites.revokedPill")}</Pill>;
  return <Pill tone="bad">{t("team.invites.expired")}</Pill>;
}

/** «Сейчас»: на смене до 18:00 / не на смене / отпуск до 05.01 — заявки не назначаются / отключён. */
function NowText({ now }: { now: NowState }) {
  switch (now.state) {
    case "on": return <span className="font-semibold text-ok-text">{t("team.now.on", { until: now.until ?? "" })}</span>;
    case "vacation": return <span className="font-semibold text-warn-text">{t("team.now.vacation", { until: dmText(now.until ?? "") })}</span>;
    case "disabled": return <span className="text-muted">{t("team.now.disabled")}</span>;
    default: return <span className="text-muted">{t("team.now.off")}</span>;
  }
}
const dmText = (iso: string) => (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}` : iso);
const sectionsText = (p: Person) => (!p.sections ? t("team.sections.all") : p.sections.allow.map((k) => t(SECTION_NAMES[k] ?? k)).join(", ") || t("team.sections.none"));
const channelText = (i: InviteItem) => (i.channel === "email" ? t("team.invites.viaEmail") : i.channel === "whatsapp" ? t("team.invites.viaWhatsapp") : t("team.invites.viaLink"));
