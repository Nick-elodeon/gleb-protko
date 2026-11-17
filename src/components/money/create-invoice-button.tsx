"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api-client";

/** «Выставить счёт» from a quote or an order: one click makes a draft (or opens the one that exists) and goes to its card. */
export function CreateInvoiceButton({ from, id, label = "Выставить счёт", className = "btn-ghost" }: { from: "quote" | "order"; id: string; label?: string; className?: string }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const go = async () => {
    if (lock.current) return;
    lock.current = true; setBusy(true);
    try {
      const r = await api<{ id: string; created: boolean }>("/api/money/invoices", { method: "POST", body: from === "quote" ? { from, quoteId: id } : { from, orderId: id } });
      if (!r.created) toast.ok("Счёт уже есть: открываю");
      router.push(`/finance/invoices/${r.id}`);
    } catch (e) { toast.error(e); lock.current = false; setBusy(false); }
  };
  return <button type="button" className={className} onClick={go} disabled={busy}>{busy ? "Готовлю счёт…" : label}</button>;
}
