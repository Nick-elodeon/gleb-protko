"use client";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import { api as request } from "@/lib/api-client";
import { useSubmit } from "@/components/crm/use-submit";
import { t as tl } from "@/i18n";

/** «В HomeStory» / «В Polar» / «Убрать» у сообщения из очереди «Не распределено». */
export function UnroutedActions({ id }: { id: string }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const post = (body: object, ok: string) => run(async () => {
    try {
      const r = await request<{ conversationId?: string | null }>(`/api/inbox/unrouted/${id}`, { method: "POST", body });
      toast.ok(ok);
      if (r.conversationId) router.push(`/inbox/${r.conversationId}`); else router.refresh();
    } catch (e) { toast.error(e, tl("inbox.unrouted.failed")); }
  });
  return (
    <div className="flex shrink-0 flex-wrap gap-1.5">
      <button disabled={busy} onClick={() => void post({ action: "route", business: "homestory" }, tl("inbox.unrouted.routed", { biz: "HomeStory" }))} className="btn-primary min-h-[40px] px-3 text-small">{tl("inbox.unrouted.toHomestory")}</button>
      <button disabled={busy} onClick={() => void post({ action: "route", business: "polar" }, tl("inbox.unrouted.routed", { biz: "Polar" }))} className="btn-primary min-h-[40px] px-3 text-small">{tl("inbox.unrouted.toPolar")}</button>
      <button disabled={busy} onClick={() => void post({ action: "dismiss" }, tl("inbox.unrouted.dismissed"))} className="btn-ghost min-h-[40px] px-3 text-small">{tl("inbox.unrouted.dismiss")}</button>
    </div>
  );
}
