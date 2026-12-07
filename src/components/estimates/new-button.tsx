"use client";
/** «Смета» on the order card: a new estimate linked to the order (client, address, order no. prefilled), then the editor. */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api-client";
import { t } from "@/i18n";

export function NewEstimateButton({ orderId, className }: { orderId: string; className?: string }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <button type="button" className={className ?? "btn-ghost min-h-[44px]"} disabled={busy} onClick={async () => {
      setBusy(true);
      try { const r = await api<{ estimate: { id: string } }>("/api/estimates", { method: "POST", body: { orderId } }); router.push(`/orders/estimates/${r.estimate.id}`); }
      catch (e) { toast.error(e); setBusy(false); }
    }}>{busy ? t("estimates.ui.creating") : t("estimates.ui.orderEstimate")}</button>
  );
}
