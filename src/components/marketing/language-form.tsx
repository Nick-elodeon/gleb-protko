"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, errorMessage } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";

/** «Режим языка» (M3-14): Консервативный (по умолчанию) / Стандартный, причина обязательна для стандартного. */
export function LanguageForm({ business, mode }: { business: "polar" | "homestory"; mode: "conservative" | "standard" }) {
  const router = useRouter(); const toast = useToast();
  const [m, setM] = useState(mode); const [reason, setReason] = useState("");
  return (
    <form className="card space-y-2 p-4" onSubmit={async (e) => { e.preventDefault(); try { await api("/api/marketing/language", { method: "POST", body: { business, mode: m, reason } }); toast.ok("Сохранено"); router.refresh(); } catch (er) { toast.error(errorMessage(er)); } }}>
      <fieldset className="space-y-1"><legend className="font-semibold">{business === "polar" ? "Polar" : "HomeStory"}</legend>
        <label className="flex min-h-[44px] items-center gap-2"><input type="radio" name={`m-${business}`} checked={m === "conservative"} onChange={() => setM("conservative")} />Консервативный: офферы только с LV-версией</label>
        <label className="flex min-h-[44px] items-center gap-2"><input type="radio" name={`m-${business}`} checked={m === "standard"} onChange={() => setM("standard")} />Стандартный: RU/EN без LV — только имиджевые</label>
      </fieldset>
      {m === "standard" && <><label htmlFor={`r-${business}`} className="text-sm">Причина (например, ответ VVC)</label><input id={`r-${business}`} className="input w-full min-h-[44px]" value={reason} onChange={(e) => setReason(e.target.value)} /></>}
      <button className="btn-primary min-h-[44px]" type="submit">Сохранить</button>
    </form>
  );
}
