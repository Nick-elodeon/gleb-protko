"use client";
import { Icon } from "@/components/ui";
import { t } from "@/i18n";

export function PrintButton({ label = t("common.common.pechat") }: { label?: string }) {
  return <button type="button" className="btn-primary" onClick={() => window.print()}><Icon name="note" className="h-4 w-4" />{label}</button>;
}

/** Печать без боковой панели, верхней строки и нижней навигации (они в общем layout). */
export function PrintChrome() {
  return <style>{`@media print{[data-biz]>aside,[data-biz]>nav,[data-biz]>a,[data-biz]>div>:not(main){display:none!important}[data-biz] main{padding:0!important}@page{size:A4;margin:12mm}}`}</style>;
}
