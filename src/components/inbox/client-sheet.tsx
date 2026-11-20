"use client";
import { useState, type ReactNode } from "react";
import { Icon } from "@/components/ui";
import { Sheet } from "@/components/ui/dialog";
import { t } from "@/i18n";

/** Client card of a dialog as a bottom sheet on phones and tablets (on wide screens it is a fixed right column). */
export function ClientSheet({ name, children }: { name: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="btn-ghost min-h-[40px] px-3 py-1.5 text-small xl:hidden" aria-haspopup="dialog"><Icon name="users" className="h-4 w-4" />{t("common.common.klient")}</button>
      <Sheet open={open} onClose={() => setOpen(false)} title={name || t("common.common.klient")}>{children}</Sheet>
    </>
  );
}
