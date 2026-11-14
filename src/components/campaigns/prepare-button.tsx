"use client";
import { useRouter } from "next/navigation";
import { api as request } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";

export function PrepareButton({ id }: { id: string }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  return (
    <button type="button" className="btn-primary min-h-[44px]" disabled={busy} onClick={() => run(async () => {
      try { await request(`/api/campaigns/${id}`, { method: "POST", body: { action: "prepare" } }); toast.ok("Рассылка подготовлена"); router.refresh(); }
      catch (x) { toast.error(x, "Не удалось подготовить рассылку"); }
    })}>{busy ? "Готовлю…" : "Подготовить вручную"}</button>
  );
}
