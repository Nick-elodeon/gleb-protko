"use client";
import { useState } from "react";
import { api as request, errorMessage } from "@/lib/api-client";
import { t } from "@/i18n";

/** Зашифрованное значение (персональный код, счёт): показывается только владельцу по кнопке, каждое открытие пишется в журнал. */
export function RevealSecret({ type, id, field }: { type: "deal" | "company" | "contact"; id: string; field: string }) {
  const [value, setValue] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (value !== null) return <span className="num select-all break-all">{value}</span>;
  const open = async () => {
    setBusy(true);
    try {
      const r = await request<{ value: string }>(`/api/import/bitrix/sensitive?type=${type}&id=${encodeURIComponent(id)}&field=${encodeURIComponent(field)}`);
      setValue(r?.value ?? ""); setErr(null);
    } catch (e) { setErr(errorMessage(e, t("orders.bitrix.card.revealFailed"))); }
    finally { setBusy(false); }
  };
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span className="text-muted">{t("orders.bitrix.card.encrypted")}</span>
      <button type="button" className="btn-ghost min-h-[36px] px-2.5 text-sm" disabled={busy} onClick={open}>{t("orders.bitrix.card.reveal")}</button>
      {err && <span role="alert" className="text-xs text-bad-text">{err}</span>}
    </span>
  );
}
