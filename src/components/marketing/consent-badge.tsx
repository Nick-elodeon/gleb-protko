import clsx from "clsx";
import { BLOCK_TEXT, type GateCode } from "@/lib/pool/gate-text";

type Code = GateCode | "ok";
/** Short Russian label for a gate result; the full text (`BLOCK_TEXT`) goes into the tooltip. */
const SHORT: Record<string, string> = {
  ok: "можно", people_unknown: "люди не проверены", people_no_consent: "нет согласия", people_no_personal_consent: "нужно личное согласие",
  people_missing_persons: "не все согласны", minors_ads: "возможно дети", minors_no_guardian: "нужен родитель", on_hold: "на паузе",
  sensitive: "особые данные", rights: "права не подтверждены", rights_paid: "права не для рекламы", source_deleted: "файл удалён",
};

export function ConsentBadge({ purpose, code, title }: { purpose: "organic" | "paid"; code: Code; title?: string }) {
  const ok = code === "ok";
  const label = `${purpose === "organic" ? "Пост" : "Реклама"}: ${SHORT[code] ?? "нельзя"}`;
  return (
    <span title={title ?? (ok ? undefined : BLOCK_TEXT[code as GateCode])} className={clsx("inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold",
      ok ? "bg-ok/10 text-ok-text" : code === "people_unknown" ? "bg-surface-sunken text-muted" : "bg-warn/10 text-warn-text")}>
      {label}
    </span>
  );
}
