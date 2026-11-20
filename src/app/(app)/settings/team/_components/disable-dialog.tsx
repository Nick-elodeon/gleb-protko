"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { t } from "@/i18n";
import { Dialog } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import { raw, type Biz, type Person } from "./team-api";
import { bizLabel, jobLabel } from "./text";

type Summary = { work: { total: number }; line: string; candidates: { id: string; name: string; job: string; businesses: Biz[] }[] };
const LATER = "later";

/** Отключить: входы сбрасываются сразу, Telegram отвязывается; открытые дела можно передать здесь же или решить позже по карточке. */
export function DisableDialog({ person, onClose }: { person: Person; onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [sum, setSum] = useState<Summary | null>(null);
  const [failed, setFailed] = useState(false);
  const [to, setTo] = useState(LATER);

  useEffect(() => {
    let live = true;
    void raw<Summary>(`/api/team/${person.id}/handover`, "GET").then((r) => { if (!live) return; if (r.ok) setSum(r.data); else setFailed(true); });
    return () => { live = false; };
  }, [person.id]);

  const confirm = () => run(async () => {
    const r = await raw<{ moved: { total: number }; left: { total: number }; leftLine: string }>(`/api/team/${person.id}`, "PATCH", { active: false, handover: to === LATER ? null : { to } });
    if (!r.ok) { toast.error(new Error(r.data.error || t("team.err.network")), t("team.disable.failed")); return; }
    const { moved, left } = r.data;
    toast.ok(left.total ? t("team.disable.doneLeft", { line: r.data.leftLine }) : moved.total ? t("team.disable.doneMoved", { n: moved.total }) : t("team.disable.done"));
    router.refresh(); onClose();
  });

  const has = (sum?.work.total ?? 0) > 0;
  return (
    <Dialog open onClose={onClose} title={t("team.disable.title", { name: person.name })} persistent
      description={t("team.disable.lead")}
      footer={<>
        <button type="button" className="btn-ghost min-h-[44px]" onClick={onClose}>{t("team.cancel")}</button>
        <button type="button" className="btn-danger min-h-[44px]" disabled={busy || (!sum && !failed)} onClick={() => void confirm()}>{busy ? "…" : t("team.disable.confirm")}</button>
      </>}>
      <ul className="mb-3 list-disc space-y-1 pl-5 text-body">
        <li>{t("team.disable.effectSessions")}</li>
        <li>{person.telegramLinked ? t("team.disable.effectTelegram") : t("team.disable.effectNoTelegram")}</li>
        <li>{t("team.disable.effectBack")}</li>
      </ul>
      {failed && <p role="alert" className="text-body text-bad-text">{t("team.disable.loadFailed")}</p>}
      {sum && !has && <p className="text-body text-muted">{t("team.disable.noWork")}</p>}
      {sum && has && (
        <fieldset className="space-y-2">
          <legend className="text-body font-semibold">{t("team.disable.workTitle", { line: sum.line })}</legend>
          <label className="block"><span className="label">{t("team.disable.moveTo")}</span>
            <select className="input w-full" value={to} onChange={(e) => setTo(e.target.value)}>
              <option value={LATER}>{t("team.disable.later")}</option>
              {sum.candidates.map((c) => <option key={c.id} value={c.id}>{t("team.disable.candidate", { name: c.name, job: jobLabel(c.job), biz: bizLabel(c.businesses) })}</option>)}
            </select></label>
          <p className="text-small text-muted">{to === LATER ? t("team.disable.laterNote") : t("team.disable.moveNote")}</p>
        </fieldset>
      )}
    </Dialog>
  );
}
