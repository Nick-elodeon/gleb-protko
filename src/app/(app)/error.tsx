"use client";
import { ErrorView } from "@/components/shell/error-view";

/** Сбой внутри раздела: меню остаётся на месте, можно повторить или уйти на «Сегодня». */
export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorView error={error} reset={reset} />;
}
