"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import { t } from "@/i18n";

type Props = { pinSet: boolean; setAt: string | null; limitEuros: number; isOwner: boolean };

/** «PIN для Telegram» (S13): подтверждает деньги в чате раз в 7 дней. Не вход в панель. Пароль нужен, чтобы PIN не поменял чужой открытый экран. */
export function TelegramPin({ pinSet, setAt, limitEuros, isOwner }: Props) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [pin, setPin] = useState("");
  const [password, setPassword] = useState("");
  const [limit, setLimit] = useState(String(limitEuros));
  const call = (body: Record<string, unknown>, ok: string) => run(async () => {
    try {
      await api("/api/me/telegram-pin", { method: "POST", body });
      toast.ok(ok); setPin(""); setPassword(""); router.refresh();
    } catch (e) { toast.error(e, t("bot.settings.pin.err.password")); }
  });
  const date = setAt ? new Date(setAt).toLocaleDateString(undefined, { day: "numeric", month: "long" }) : "";
  return (
    <div className="space-y-3">
      <h2 className="h2">{t("bot.settings.pin.title")}</h2>
      <div className="card space-y-3 p-4">
        <p className="text-sm text-ink-2">{t("bot.settings.pin.hint", { limit: `${limitEuros} €` })}</p>
        <p className="text-sm font-semibold">{pinSet ? t("bot.settings.pin.set", { date }) : t("bot.settings.pin.none")}</p>
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void call({ op: "set", pin, password }, t("bot.settings.pin.saved")); }}>
          <label className="block"><span className="label">{t("bot.settings.pin.new")}</span>
            <input required inputMode="numeric" autoComplete="off" pattern="\d{4,8}" minLength={4} maxLength={8} type="password" className="input w-40" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} /></label>
          <label className="block"><span className="label">{t("bot.settings.pin.password")}</span>
            <input required autoComplete="current-password" type="password" className="input w-56" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          <button className="btn-primary min-h-[48px]" disabled={busy}>{busy ? "…" : t("bot.settings.pin.save")}</button>
          {pinSet && <button type="button" className="btn-ghost min-h-[48px]" disabled={busy || !password} onClick={() => void call({ op: "remove", password }, t("bot.settings.pin.removed"))}>{t("bot.settings.pin.remove")}</button>}
        </form>
      </div>
      {isOwner && (
        <form className="card flex flex-wrap items-end gap-2 p-4" onSubmit={(e) => { e.preventDefault(); void call({ op: "limit", euros: Number(limit) }, t("bot.settings.limit.saved")); }}>
          <label className="block"><span className="label">{t("bot.settings.limit.title")}</span>
            <input required inputMode="numeric" type="number" min={0} max={100000} step={10} className="input w-32" value={limit} onChange={(e) => setLimit(e.target.value)} /></label>
          <button className="btn-ghost min-h-[48px]" disabled={busy}>{t("bot.settings.limit.save")}</button>
          <p className="w-full text-xs text-muted">{t("bot.settings.limit.hint")}</p>
        </form>
      )}
    </div>
  );
}
