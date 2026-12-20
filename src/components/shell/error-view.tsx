"use client";
import Link from "next/link";
import { useEffect } from "react";
import { EmptyState } from "@/components/ui/empty-state";
import { t } from "@/i18n";

/** Тексты экрана сбоя: что случилось, что делать. Без слов «exception», «500», имён переменных. */
export const ERROR_COPY = {
  get title() { return t("shell.errorView.chtoToPoshloNe"); },
  get text() { return t("shell.errorView.stranicaNeOtkrylasVvedennoe"); },
  get retry() { return t("shell.errorView.poprobovatSnova"); },
  get home() { return t("shell.errorView.naGlavnuyu"); },
  get code() { return t("shell.errorView.kodSboya"); },
} as const;
export const NOT_FOUND_COPY = {
  get title() { return t("shell.errorView.takoyStranicyNet"); },
  get text() { return t("shell.errorView.ssylkaUstarelaIliAdres"); },
  get home() { return t("shell.errorView.naGlavnuyu"); },
  get all() { return t("shell.errorView.vseRazdely"); },
} as const;

/** Общий экран сбоя для `error.tsx` корня и раздела `(app)`. Кнопка повторяет загрузку, ссылка ведёт на «Сегодня». */
export function ErrorView({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error(error); }, [error]);
  return (
    <div className="mx-auto max-w-lg py-10">
      <EmptyState kind="error" title={ERROR_COPY.title}
        text={<>{ERROR_COPY.text}{error.digest && <span className="mt-2 block text-small">{ERROR_COPY.code}: <span className="num">{error.digest}</span> · {t("shell.errorView.nazoviteKod")}</span>}</>}
        action={<button type="button" onClick={reset} className="btn-primary min-h-[44px] focus-visible:ring-2 focus-visible:ring-ink">{ERROR_COPY.retry}</button>}
        link={<Link href="/" className="link">{ERROR_COPY.home}</Link>} />
    </div>
  );
}
