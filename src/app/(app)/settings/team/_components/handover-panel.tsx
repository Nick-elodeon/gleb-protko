"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { t } from "@/i18n";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import { raw, type Biz } from "./team-api";
import { bizLabel, jobLabel } from "./text";

type Summary = { person: { id: string; name: string; active: boolean }; work: { total: number }; line: string; candidates: { id: string; name: string; job: string; businesses: Biz[] }[] };

/** Карточка «Передайте дела»: открывается из «Решения» (?handover=<id>) или после отключения без передачи. */
export function HandoverPanel({ personId }: { personId: string }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [sum, setSum] = useState<Summary | null>(null);
  const [failed, setFailed] = useState(false);
  const [to, setTo] = useState("");
  const [done, setDone] = useState(false);

  useEffect(() => {
    let live = true;
    void raw<Summary>(`/api/team/${personId}/handover`, "GET").then((r) => { if (!live) return; if (r.ok) setSum(r.data); else setFailed(true); });
    return () => { live = false; };
  }, [personId, done]);

  const move = () => run(async () => {
    const r = await raw<{ moved: { total: number }; left: { total: number }; line: string }>(`/api/team/${personId}/handover`, "POST", { to });
    if (!r.ok) { toast.error(new Error(r.data.error || t("team.err.network")), t("team.handover.failed")); return; }
    toast.ok(r.data.left.total ? t("team.handover.partial", { moved: r.data.moved.total, left: r.data.left.total }) : t("team.handover.done", { n: r.data.moved.total }));
    setDone(!done); setTo(""); router.refresh();
  });

  if (failed) return <section className="card mb-4 p-4 text-body text-bad-text" role="alert">{t("team.handover.loadFailed")}</section>;
  if (!sum) return null;
  if (!sum.work.total) return <section className="card mb-4 p-4 text-body text-muted" role="status">{t("team.handover.nothing", { name: sum.person.name })}</section>;
  return (
    <section aria-label={t("team.handover.title")} className="card mb-4 space-y-3 border-warn/40 p-4">
      <h2 className="h2">{t("team.handover.title2", { name: sum.person.name })}</h2>
      <p className="text-body">{t("team.handover.have", { line: sum.line })}</p>
      <label className="block"><span className="label">{t("team.disable.moveTo")}</span>
        <select className="input max-w-sm" value={to} onChange={(e) => setTo(e.target.value)}>
          <option value="">{t("team.handover.choose")}</option>
          {sum.candidates.map((c) => <option key={c.id} value={c.id}>{t("team.disable.candidate", { name: c.name, job: jobLabel(c.job), biz: bizLabel(c.businesses) })}</option>)}
        </select></label>
      <button className="btn-primary min-h-[44px]" disabled={busy || !to} onClick={() => void move()}>{busy ? "…" : t("team.handover.move")}</button>
    </section>
  );
}
