"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { t } from "@/i18n";

/** Same switch as the header's business picker: POST /api/scope sets the cookie, then the page re-renders. */
export function SwitchToPolar() {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  async function go() {
    if (busy) return;
    setBusy(true);
    try { await api("/api/scope", { method: "POST", body: { scope: "polar" } }); router.refresh(); } catch (e) { toast.error(e); setBusy(false); }
  }
  return <button type="button" className="btn-primary mt-5 min-h-[48px]" disabled={busy} onClick={go}>{t("bookings.new.switchPolar")}</button>;
}
