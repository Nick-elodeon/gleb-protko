"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import { errorMessage } from "@/lib/api-client";

/** «Загрузить чек»: a photo or PDF becomes a draft expense (nothing leaves for AI here), then the form opens. */
export function ReceiptUpload({ business }: { business: "polar" | "homestory" | null }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const lock = useRef(false);
  const onFile = async (file: File | undefined) => {
    if (!file || lock.current) return;
    lock.current = true; setBusy(true); setErr(null);
    try {
      const fd = new FormData();
      fd.set("file", file); fd.set("clientKey", crypto.randomUUID()); if (business) fd.set("business", business);
      const res = await fetch("/api/money/expenses/receipt", { method: "POST", body: fd, credentials: "same-origin" });
      const j = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
      if (!res.ok || !j.id) throw new Error(j.error || "Не удалось загрузить файл. Повторите.");
      toast.ok("Чек загружен"); router.push(`/finance/expenses/${j.id}`);
    } catch (x) { setErr(errorMessage(x)); } finally { lock.current = false; setBusy(false); if (input.current) input.current.value = ""; }
  };
  return (
    <div>
      <input ref={input} type="file" accept="image/*,application/pdf" capture="environment" className="sr-only" id="receipt-file" onChange={(e) => onFile(e.target.files?.[0])} />
      <label htmlFor="receipt-file" className={"btn-primary cursor-pointer " + (busy ? "opacity-60" : "")}>{busy ? "Загружаю…" : "Загрузить чек"}</label>
      {err && <p role="alert" className="mt-2 text-sm text-bad-text">{err}</p>}
    </div>
  );
}
