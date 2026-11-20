"use client";
import Link from "next/link";
import clsx from "clsx";
import { stopText, useStop, type StopLite } from "./stop-store";
import { t, intlLocale } from "@/i18n";

/** Что нужно шапке от состояния ИИ. Собирается на сервере (`load.ts`) из `aiStatus()`; когда П5 даст `getAiStatus()`, меняется только загрузчик. */
export type AiStatusModel = {
  connected: boolean; paused: boolean;
  monthlyCents: number; spentMonthCents: number;
  /** Доля лимита, % (0–100+). */
  usedPercent: number;
  /** С какой доли показывать предупреждение, %. */
  alertPercent: number;
};
export type AiTone = "ok" | "warn" | "bad" | "muted";
export type AiStatusView = { tone: AiTone; glyph: "●" | "■" | "○"; text: string; short: string; href: string; cta?: { label: string; href: string } };

const eur = (cents: number, whole = false) => {
  const v = cents / 100;
  return `${v.toLocaleString(intlLocale(), { minimumFractionDigits: whole && Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 })} €`;
};
export const AI_HREF = "/autopilot/ai";

/** Состояния §4.1. Порядок важен: стоп перекрывает всё, потом «нет ключа», пауза, лимит, предупреждение. */
export function aiStatusView(m: AiStatusModel, stop?: StopLite | null): AiStatusView {
  const stopped = stopText(stop ?? null);
  if (stopped) return { tone: "bad", glyph: "■", text: stopped, short: t("shell.common.stop"), href: AI_HREF };
  if (!m.connected) return { tone: "muted", glyph: "○", text: t("common.common.iiNePodklyuchen"), short: t("shell.aiStatus.iiVykl"), href: AI_HREF };
  if (m.paused) return { tone: "warn", glyph: "■", text: t("shell.aiStatus.iiNaPauze"), short: t("shell.aiStatus.iiPauza"), href: AI_HREF };
  if (m.monthlyCents > 0 && m.spentMonthCents >= m.monthlyCents)
    return { tone: "bad", glyph: "■", text: t("shell.aiStatus.limitIiIscherpanRabotayut"), short: t("shell.aiStatus.limitIi"), href: AI_HREF, cta: { label: t("shell.aiStatus.podnyatLimit"), href: AI_HREF } };
  if (m.monthlyCents > 0 && m.usedPercent >= Math.min(80, m.alertPercent || 80))
    return { tone: "warn", glyph: "●", text: t("shell.aiStatus.iiOstalos", { usedPercent: Math.max(0, Math.round(100 - m.usedPercent)) }), short: t("common.common.ii"), href: AI_HREF };
  return { tone: "ok", glyph: "●", text: t("shell.aiStatus.iiRabotaetIz", { spentMonthCents: eur(m.spentMonthCents), monthlyCents: eur(m.monthlyCents, true) }), short: t("common.common.ii"), href: AI_HREF };
}

const TONE: Record<AiTone, string> = { ok: "text-ok-text", warn: "text-warn-text", bad: "text-bad-text", muted: "text-muted" };

/** ИИ-статус в шапке: глиф + слова (цвет не единственный носитель). Тап открывает «Расход ИИ». */
export function AiStatus({ model }: { model: AiStatusModel }) {
  const v = aiStatusView(model, useStop());
  return (
    <Link href={v.href} aria-label={v.text} title={v.text} data-tone={v.tone}
      className="flex min-h-[44px] max-w-[260px] items-center gap-1.5 rounded-[10px] px-2 text-small font-medium text-ink-2 hover:bg-stone-2 focus-visible:ring-2 focus-visible:ring-ink">
      <span aria-hidden className={clsx("shrink-0", TONE[v.tone])}>{v.glyph}</span>
      <span className="hidden truncate xl:inline">{v.text}</span>
      <span className="xl:hidden">{v.short}</span>
    </Link>
  );
}
