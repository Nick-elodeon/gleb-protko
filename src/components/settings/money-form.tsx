"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import { InfoTip } from "@/components/ui/info-tip";

/** «Деньги»: возвращается ли НДС с рекламы (от этого зависит «Прибыль ≈»). По умолчанию нет; решает бухгалтер. Меняет только владелец. */
export function MoneyForm({ vatRefundable, canEdit }: { vatRefundable: boolean; canEdit: boolean }) {
  const toast = useToast();
  const router = useRouter();
  const { busy, run } = useSubmit();
  const [on, setOn] = useState(vatRefundable);
  const save = (next: boolean) => run(async () => {
    try {
      await api("/api/settings", { method: "POST", body: { section: "money", adsVatRefundable: next } });
      setOn(next); toast.ok("Сохранено"); router.refresh();
    } catch (e) { toast.error(e, "Не удалось сохранить"); }
  });
  return (
    <section id="money" className="card space-y-2 p-4" aria-label="Деньги">
      <div className="flex items-center gap-1.5">
        <h2 className="h2">Деньги</h2>
        <InfoTip text="Если НДС с рекламы не возвращается, прибыль считается с НДС и подписана «≈». Если возвращается, реклама идёт без НДС. Уточните у бухгалтера." label="Что это значит" />
      </div>
      <label className="flex min-h-[44px] items-start gap-3">
        <input type="checkbox" className="mt-1 h-5 w-5 accent-[rgb(var(--accent))]" checked={on} disabled={!canEdit || busy} onChange={(e) => void save(e.target.checked)} />
        <span><span className="block text-body font-medium">НДС с рекламы нам возвращается</span><span className="block text-small text-muted">{on ? "Прибыль считаем с рекламой без НДС." : "Сейчас считаем, что не возвращается: прибыль с НДС и пометкой «≈»."}</span></span>
      </label>
      {!canEdit && <p className="text-small text-muted">Менять может только владелец.</p>}
    </section>
  );
}
