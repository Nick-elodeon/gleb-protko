"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import { postJson } from "./post";

/** «Запустить сейчас»: one round from the web process (works while the worker is down). */
export function RunNowButton() {
  const router = useRouter(); const toast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={async () => {
      setBusy(true);
      const r = await postJson("/api/ads/protect/run", {});
      setBusy(false);
      if (r.ok) { toast.ok("Проверка выполнена"); router.refresh(); } else toast.error(r.data.error ?? "Не удалось запустить");
    }}>{busy ? "Проверяем…" : "Запустить сейчас"}</button>
  );
}
