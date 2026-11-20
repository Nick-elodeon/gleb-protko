"use client";
import { Icon } from "@/components/ui";
import { t } from "@/i18n";

export function PrintButton() {
  return <button type="button" className="btn-primary" onClick={() => window.print()}><Icon name="note" className="h-4 w-4" />{t("common.common.pechat")}</button>;
}
