"use client";
import Link from "next/link";
import { useEffect } from "react";
import { EmptyState } from "@/components/ui/empty-state";

/** Тексты экрана сбоя: что случилось, что делать. Без слов «exception», «500», имён переменных. */
export const ERROR_COPY = {
  title: "Что-то пошло не так",
  text: "Страница не открылась. Введённое на других страницах не потерялось. Попробуйте ещё раз, а если повторится — назовите исполнителю код ниже.",
  retry: "Попробовать снова",
  home: "На главную",
  code: "Код сбоя",
} as const;
export const NOT_FOUND_COPY = {
  title: "Такой страницы нет",
  text: "Ссылка устарела или адрес набран с ошибкой. Всё нужное можно найти в списке разделов.",
  home: "На главную",
  all: "Все разделы",
} as const;

/** Общий экран сбоя для `error.tsx` корня и раздела `(app)`. Кнопка повторяет загрузку, ссылка ведёт на «Сегодня». */
export function ErrorView({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error(error); }, [error]);
  return (
    <div className="mx-auto max-w-lg py-10">
      <EmptyState kind="error" title={ERROR_COPY.title}
        text={<>{ERROR_COPY.text}{error.digest && <span className="mt-2 block text-small">{ERROR_COPY.code}: <span className="num">{error.digest}</span></span>}</>}
        action={<button type="button" onClick={reset} className="btn-primary min-h-[44px] focus-visible:ring-2 focus-visible:ring-ink">{ERROR_COPY.retry}</button>}
        link={<Link href="/" className="link">{ERROR_COPY.home}</Link>} />
    </div>
  );
}
