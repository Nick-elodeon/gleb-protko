"use client";
import { Icon } from "@/components/ui";

export function PrintButton() {
  return <button type="button" className="btn-primary" onClick={() => window.print()}><Icon name="note" className="h-4 w-4" />Печать</button>;
}
