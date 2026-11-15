"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import { setConsentAction } from "@/lib/consent/actions";
import { PURPOSE_LABEL, SOURCE_LABEL } from "@/lib/consent/purposes";
import { CONSENT_PURPOSES, CONSENT_SOURCES, type ConsentPurpose, type ConsentSource } from "@/lib/db/schema/consent";

export function WithdrawButton({ contactId, purpose, channel }: { contactId: string; purpose: ConsentPurpose; channel: string | null }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  return (
    <button type="button" className="btn-quiet min-h-[44px] text-xs text-bad" disabled={pending} onClick={() => start(async () => {
      const r = await setConsentAction({ contactId, purpose, status: "withdrawn", source: "staff", channel: channel ?? undefined });
      if (r.ok) { toast.ok("Согласие отозвано"); router.refresh(); } else toast.show({ text: r.error, tone: "bad" });
    })}>Отозвать</button>
  );
}

/** Manual mark with its source (D-47): «клиент согласился в WhatsApp», «сказал по телефону». */
export function ConsentForm({ contactId }: { contactId: string }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [purpose, setPurpose] = useState<ConsentPurpose>("marketing_whatsapp");
  const [source, setSource] = useState<ConsentSource>("staff");
  const [note, setNote] = useState("");
  return (
    <form className="mt-3 grid gap-2 border-t border-line pt-3" onSubmit={(e) => {
      e.preventDefault();
      start(async () => {
        const r = await setConsentAction({ contactId, purpose, status: "granted", source, note: note || undefined, channel: purpose.startsWith("marketing_") ? purpose.slice(10) : undefined });
        if (r.ok) { toast.ok("Согласие записано"); setNote(""); router.refresh(); } else toast.show({ text: r.error, tone: "bad" });
      });
    }}>
      <div className="text-xs font-semibold text-muted">Отметить согласие вручную</div>
      <label className="block"><span className="sr-only">Цель</span>
        <select className="input w-full" value={purpose} onChange={(e) => setPurpose(e.target.value as ConsentPurpose)}>{CONSENT_PURPOSES.filter((p) => p !== "health_data").map((p) => <option key={p} value={p}>{PURPOSE_LABEL[p]}</option>)}</select></label>
      <label className="block"><span className="sr-only">Откуда известно</span>
        <select className="input w-full" value={source} onChange={(e) => setSource(e.target.value as ConsentSource)}>{CONSENT_SOURCES.filter((s) => s !== "link").map((s) => <option key={s} value={s}>Источник: {SOURCE_LABEL[s]}</option>)}</select></label>
      <label className="block"><span className="sr-only">Пояснение</span>
        <input className="input w-full" maxLength={300} placeholder="Например: согласилась в WhatsApp 14.11" value={note} onChange={(e) => setNote(e.target.value)} /></label>
      <button className="btn-ghost min-h-[44px]" disabled={pending}>Записать согласие</button>
    </form>
  );
}
