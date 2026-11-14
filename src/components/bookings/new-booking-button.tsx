"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/components/ui";
import { Sheet } from "@/components/ui/dialog";
import { BookingForm, type BookingFormProps } from "./booking-form";

/** Desktop: drawer on the right with the form; phone: full-screen page /bookings/new. */
export function NewBookingButton({ formProps, day, className, label = "Запись", floating }: { formProps: Omit<BookingFormProps, "onDone" | "onCancel" | "sticky">; day: string; className?: string; label?: string; floating?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const go = () => {
    if (typeof window !== "undefined" && window.matchMedia("(min-width: 1024px)").matches) setOpen(true);
    else router.push(`/bookings/new?d=${day}`);
  };
  return (
    <>
      {floating
        ? <button type="button" onClick={go} aria-label="Новая запись" className="fixed bottom-[84px] right-4 z-30 flex h-14 w-14 items-center justify-center rounded-full bg-primary text-white shadow-pop lg:hidden"><Icon name="plus" className="h-6 w-6" /></button>
        : <button type="button" onClick={go} className={className ?? "btn-primary"}><Icon name="plus" className="h-4 w-4" />{label}</button>}
      <Sheet open={open} onClose={() => setOpen(false)} side="right" title="Новая запись" className="lg:max-w-xl">
        <BookingForm {...formProps} sticky onCancel={() => setOpen(false)} onDone={(_id, d) => { setOpen(false); router.push(`/bookings?d=${d}`); }} />
      </Sheet>
    </>
  );
}
