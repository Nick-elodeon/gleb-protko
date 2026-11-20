import { EmptyState } from "@/components/ui/empty-state";

/** Пока раздел грузится: скелет вместо пустого экрана. Читалка экрана слышит «Загрузка». */
export default function Loading() {
  return (
    <div className="mx-auto max-w-5xl space-y-4" aria-live="polite">
      <div aria-hidden className="h-8 w-48 animate-pulse rounded-lg bg-stone-2" />
      <EmptyState kind="loading" rows={4} />
    </div>
  );
}
