"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";

export function CreateQuoteButton({ orderId, label = "Составить КП", className = "btn-primary" }: { orderId: string; label?: string; className?: string }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const ref = useRef(false);
  return (
    <button className={className} disabled={busy} onClick={async () => {
      if (ref.current) return;
      ref.current = true; setBusy(true);
      try { await api("/api/quotes", { method: "POST", body: { orderId } }); router.push(`/orders/${orderId}/quote`); router.refresh(); }
      catch (e) { toast.error(e); ref.current = false; setBusy(false); }
    }}>{busy ? "Создаю…" : label}</button>
  );
}
