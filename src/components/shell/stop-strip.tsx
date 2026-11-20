"use client";
import Link from "next/link";
import { RELEASE_HREF } from "./stop-all-button";
import { stopText, useStop } from "./stop-store";
import { t } from "@/i18n";

/** Красная полоса на всех экранах, пока стоп включён (§4.1). «Снять стоп» ведёт туда, где владелец вводит код. */
export function StopStrip() {
  const text = stopText(useStop());
  if (!text) return null;
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 bg-bad px-4 py-2 text-small font-semibold text-white md:px-6">
      <span aria-hidden>■</span><span className="min-w-0 flex-1">{text}</span>
      <Link href={RELEASE_HREF} className="rounded px-1 underline underline-offset-2 focus-visible:ring-2 focus-visible:ring-white">{t("common.common.snyatStop")}</Link>
    </div>
  );
}
