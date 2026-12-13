"use client";
/**
 * Redesign 13.12: a post that is still being made (a Reels montage started by «Сделать пост», a post being written) says so —
 * «Готовлю пост: <шаг>» with the share done — and the page refreshes itself until it is ready, instead of an empty «Черновик» with
 * «Сначала добавьте фото».
 */
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { t } from "@/i18n";

export function PreparingPost({ step, percent, everyMs = 4000 }: { step: string; percent: number | null; everyMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    const h = setInterval(() => router.refresh(), everyMs);
    return () => clearInterval(h);
  }, [router, everyMs]);
  const pct = percent === null ? null : Math.max(3, Math.min(99, Math.round(percent)));
  return (
    <section className="card space-y-3 p-5" role="status" aria-live="polite" data-testid="post-preparing">
      <div className="flex items-center gap-3">
        <span className="inline-block h-5 w-5 shrink-0 animate-spin rounded-full border-2 border-primary border-t-transparent" aria-hidden />
        <p className="text-base font-bold">{t("content.postPage.preparing", { step })}</p>
      </div>
      {pct !== null && (
        <span className="block h-1.5 w-full max-w-md overflow-hidden rounded-full bg-stone-2" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={step}>
          <span className="block h-full rounded-full bg-primary transition-all" style={{ width: `${pct}%` }} />
        </span>
      )}
      <p className="text-sm text-muted">{t("content.postPage.preparingHint")}</p>
    </section>
  );
}
