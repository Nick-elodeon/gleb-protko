"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api-client";

export function ArchiveButton({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  return (
    <>
      <button type="button" className="btn-quiet min-h-[36px] !px-2 text-xs" disabled={busy} onClick={async () => {
        setBusy(true); setErr("");
        try { await api(`/api/video/projects/${id}`, { method: "PATCH", body: { archived: true } }); router.refresh(); } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
      }}>В архив</button>
      {err && <span role="alert" className="text-bad-text">{err}</span>}
    </>
  );
}
