"use client";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import { t } from "@/i18n";

/** S14: над перепиской с клиентом, который попросил не писать. Ручные сообщения не блокируются, но сотрудник видит предупреждение. */
export function UnsubscribedBanner({ contactId }: { contactId: string }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 border-b border-line bg-warn/10 px-4 py-2 text-sm text-warn-text">
      <span className="min-w-0 flex-1">{t("bot.unsub.warn")}</span>
      <button type="button" className="btn-ghost min-h-[44px] px-3" disabled={busy} onClick={() => void run(async () => {
        try { await api("/api/consent/unsubscribe", { method: "POST", body: { contactId, on: false } }); toast.ok(t("bot.unsub.resumed")); router.refresh(); } catch (e) { toast.error(e, t("bot.unsub.resume")); }
      })}>{t("bot.unsub.resume")}</button>
    </div>
  );
}
