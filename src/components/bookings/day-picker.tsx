"use client";
import { useRouter } from "next/navigation";

/** Выбор даты в расписании: нативный календарь, переход на ?d=ГГГГ-ММ-ДД. */
export function DayPicker({ day }: { day: string }) {
  const router = useRouter();
  return (
    <label className="btn-ghost relative min-h-[44px] cursor-pointer gap-2 px-3 text-sm">
      <span aria-hidden>📅</span><span className="sr-only sm:not-sr-only">Календарь</span>
      <input type="date" value={day} aria-label="Выбрать дату" onChange={(e) => { if (e.target.value) router.push(`/bookings?d=${e.target.value}`); }}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0" />
    </label>
  );
}
