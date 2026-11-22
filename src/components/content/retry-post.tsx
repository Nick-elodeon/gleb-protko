"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, errorMessage } from "@/lib/api-client";
import { t } from "@/i18n";

/** Пост в «Ошибке»: причина и кнопка «Повторить». Без ИИ пост возвращается в черновик, чтобы текст можно было вписать самому. */
export function RetryPost({ postId, carousel, aiReady, reason }: { postId: string; carousel: boolean; aiReady: boolean; reason: string | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function retry() {
    setBusy(true); setErr(null);
    try {
      if (!aiReady) await api(`/api/posts/${postId}`, { method: "POST", body: { action: "to_draft" } });
      else if (carousel) await api(`/api/content/carousel/${postId}`, { method: "POST", body: { action: "regenerate" } });
      else await api(`/api/posts/${postId}`, { method: "POST", body: { action: "regenerate", instruction: "" } });
      router.refresh();
    } catch (e) { setErr(errorMessage(e)); setBusy(false); }
  }
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border border-bad/30 bg-bad/5 px-4 py-3 text-sm text-ink">
      <p className="min-w-0 flex-1"><b>{t("content.retryPost.chtoSluchilos")}</b> {reason?.trim() || t("content.retryPost.postNeUdalosSobrat")}{!aiReady && t("content.retryPost.iiNePodklyuchenPoetomu")}</p>
      <button type="button" className="btn-primary" disabled={busy} onClick={retry}>{busy ? t("content.retryPost.zapuskayu") : aiReady ? t("content.retryPost.povtorit") : t("content.retryPost.vernutVChernovik")}</button>
      {err && <p className="w-full font-semibold text-bad-text">{err}</p>}
    </div>
  );
}
