"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import { rigaLocalToIso, toRigaLocalInput } from "@/components/ui/datetime";
import type { ApprovalPolicy } from "@/lib/approvals/policy";
import { t } from "@/i18n";

const eurIn = (c: number) => String(c / 100);
const toCents = (v: string) => Math.round(Number(v.replace(",", ".")) * 100);

/** Thresholds, term and delegate (D-55). Everything the gates ask is stored in `settings.approvals`; nothing is hard-coded. */
export function PolicyForm({ policy, users }: { policy: ApprovalPolicy; users: { id: string; name: string }[] }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [q, setQ] = useState(eurIn(policy.thresholds.quote_cents));
  const [d, setD] = useState(String(policy.thresholds.discount_pct));
  const [x, setX] = useState(eurIn(policy.thresholds.expense_cents));
  const [r, setR] = useState(eurIn(policy.thresholds.refund_cents));
  const [days, setDays] = useState(String(policy.default_expiry_days));
  const [del, setDel] = useState(policy.delegate?.user_id ?? "");
  const [until, setUntil] = useState(toRigaLocalInput(policy.delegate?.until ?? null));
  const [max, setMax] = useState(policy.delegate?.max_cents != null ? eurIn(policy.delegate.max_cents) : "");
  const save = (e: React.FormEvent) => { e.preventDefault(); run(async () => {
    try {
      await api("/api/approvals/policy", { method: "PUT", body: {
        thresholds: { quote_cents: toCents(q), discount_pct: Number(d.replace(",", ".")), expense_cents: toCents(x), refund_cents: toCents(r) },
        default_expiry_days: Number(days),
        delegate: del ? { user_id: del, until: rigaLocalToIso(until), max_cents: max.trim() ? toCents(max) : null, kinds: [] } : null,
      } });
      toast.ok(t("common.common.sohraneno")); router.refresh();
    } catch (err) { toast.error(err, t("common.common.neUdalosSohranit")); }
  }); };
  const field = (id: string, label: string, v: string, set: (s: string) => void, hint?: string) => (
    <div><label className="label" htmlFor={id}>{label}</label><input id={id} inputMode="decimal" className="input" value={v} onChange={(e) => set(e.target.value)} />{hint && <p className="mt-1 text-xs text-muted">{hint}</p>}</div>
  );
  return (
    <details className="card">
      <summary className="cursor-pointer px-4 py-3 text-sm font-semibold">{t("decisions.policyForm.porogiUtverzhdeniyaIDelegat")}</summary>
      <form onSubmit={save} className="space-y-4 border-t border-line p-4">
        <p className="text-sm text-muted">{t("decisions.policyForm.chtoVyshePorogaUhodit")}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {field("p-q", t("decisions.policyForm.kpVyshe"), q, setQ)}
          {field("p-d", t("decisions.policyForm.skidkaVyshe"), d, setD)}
          {field("p-x", t("decisions.policyForm.rashodVyshe"), x, setX)}
          {field("p-r", t("decisions.policyForm.vozvratVyshe"), r, setR, t("decisions.policyForm.lyuboyVozvrat"))}
          {field("p-days", t("decisions.policyForm.reshenieZhivetDney"), days, setDays, t("decisions.policyForm.potomIstekloNichegoNe"))}
        </div>
        <fieldset className="space-y-3 rounded-xl border border-line p-3">
          <legend className="px-1 text-sm font-semibold">{t("decisions.policyForm.delegatNaVremyaOtpuska")}</legend>
          <div className="grid gap-3 sm:grid-cols-3">
            <div><label className="label" htmlFor="p-del">{t("decisions.policyForm.ktoReshaet")}</label>
              <select id="p-del" className="input" value={del} onChange={(e) => setDel(e.target.value)}><option value="">{t("decisions.policyForm.nikto")}</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></div>
            <div><label className="label" htmlFor="p-until">{t("decisions.policyForm.do")}</label><input id="p-until" type="datetime-local" className="input" value={until} onChange={(e) => setUntil(e.target.value)} /></div>
            {field("p-max", t("decisions.policyForm.neBolshe"), max, setMax, t("decisions.policyForm.pustoBezLimitaSummy"))}
          </div>
        </fieldset>
        <button className="btn-primary min-h-[44px]" disabled={busy}>{t("common.common.sohranit")}</button>
      </form>
    </details>
  );
}
