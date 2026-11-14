import clsx from "clsx";
import { Icon } from "../ui";

/** Цифры для tel:/wa.me. Латвийский номер из 8 цифр без кода получает 371. null — номер непригоден. */
export function phoneDigits(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let d = raw.replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.length === 8) d = "371" + d;
  return d.length >= 9 && d.length <= 15 ? d : null;
}

export const telHref = (phone: string | null | undefined) => { const d = phoneDigits(phone); return d ? `tel:+${d}` : null; };
export const waHref = (phone: string | null | undefined, text?: string) => {
  const d = phoneDigits(phone);
  return d ? `https://wa.me/${d}${text ? `?text=${encodeURIComponent(text)}` : ""}` : null;
};
export const mapHref = (address: string | null | undefined) => address?.trim() ? `https://maps.google.com/?q=${encodeURIComponent(address.trim())}` : null;

/**
 * Кликабельный телефон/WhatsApp/карта/почта. Без пригодного номера показывает понятную подсказку, а не мёртвую ссылку.
 * kind: tel — «позвонить», whatsapp — «написать в WhatsApp» (text подставляется в сообщение), map, mail.
 */
export function ContactLink({ kind, value, text, label, className, icon = true }: {
  kind: "tel" | "whatsapp" | "map" | "mail"; value: string | null | undefined; text?: string; label?: string; className?: string; icon?: boolean;
}) {
  const href = kind === "tel" ? telHref(value) : kind === "whatsapp" ? waHref(value, text) : kind === "map" ? mapHref(value) : value?.includes("@") ? `mailto:${value.trim()}` : null;
  const ic = kind === "tel" ? "phone" : kind === "whatsapp" ? "whatsapp" : kind === "map" ? "pin" : "mail";
  const shown = label ?? (kind === "whatsapp" ? "WhatsApp" : kind === "tel" ? (value ?? "Позвонить") : kind === "map" ? (value ?? "На карте") : (value ?? "Написать"));
  if (!href) {
    const why = !value ? (kind === "map" ? "Адрес не указан" : kind === "mail" ? "Почта не указана" : "Телефон не указан")
      : kind === "map" ? "Адрес не распознан" : kind === "mail" ? "В адресе почты нет @" : "В номере меньше 9 цифр — проверьте его в карточке клиента";
    return <span className={clsx("inline-flex items-center gap-1.5 text-sm text-muted", className)} title={why}>{icon && <Icon name={ic} className="h-4 w-4" />}{why}</span>;
  }
  return (
    <a href={href} {...(kind === "whatsapp" || kind === "map" ? { target: "_blank", rel: "noopener noreferrer" } : {})}
      className={clsx("inline-flex min-h-[36px] items-center gap-1.5 rounded-md text-sm font-medium text-primary hover:underline", className)}>
      {icon && <Icon name={ic} className="h-4 w-4 shrink-0" />}<span className="num">{shown}</span>
    </a>
  );
}
