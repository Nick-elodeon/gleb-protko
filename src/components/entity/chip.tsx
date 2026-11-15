"use client";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { Icon } from "../ui";
import { Sheet } from "../ui/sheet";
import { EntityActivity, type EntityType } from "../activity";

export type EntityChipProps = { type: string; id: string; label: string };

/** Ссылки и подписи типов на клиенте (зеркало реестра src/lib/entities.ts, который тянет БД и в браузер не попадает). */
const TYPES: Record<string, { label: string; icon: string; href: (id: string) => string }> = {
  task: { label: "Задача", icon: "task", href: (id) => `/tasks?task=${id}` },
  contact: { label: "Клиент", icon: "users", href: (id) => `/crm/contacts/${id}` },
  deal: { label: "Сделка", icon: "deal", href: (id) => `/crm/deals/${id}` },
  order: { label: "Заказ", icon: "order", href: (id) => `/orders/${id}` },
  quote: { label: "КП", icon: "note", href: (id) => `/orders?quote=${id}` },
  booking: { label: "Запись", icon: "calendar", href: (id) => `/bookings?booking=${encodeURIComponent(id)}` },
  pass: { label: "Абонемент", icon: "drop", href: (id) => `/bookings/passes?pass=${id}` },
  payment: { label: "Платёж", icon: "euro", href: (id) => `/finance?pay=${id}` },
  conversation: { label: "Диалог", icon: "chat", href: (id) => `/inbox/${id}` },
  post: { label: "Пост", icon: "post", href: (id) => `/content/posts/${id}` },
  campaign: { label: "Рассылка", icon: "megaphone", href: (id) => `/campaigns/${id}` },
};
const ACTIVITY_TYPES = new Set<string>(["task", "order", "deal", "contact", "booking", "conversation", "post", "campaign", "payment", "quote"]);

export const entityTypeLabel = (type: string) => TYPES[type]?.label ?? type;
export const entityClientHref = (type: string, id: string) => TYPES[type]?.href(id) ?? "#";

/**
 * Чип связанного объекта. Обычный клик открывает Sheet поверх текущей карточки (кратко + активность + «Открыть»),
 * клик с Ctrl/⌘/средней кнопкой — обычная ссылка в новой вкладке.
 */
export function EntityChip({ type, id, label }: EntityChipProps): ReactNode {
  const [open, setOpen] = useState(false);
  const t = TYPES[type];
  const href = entityClientHref(type, id);
  return (
    <>
      <a href={href} data-entity-chip={type}
        onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); setOpen(true); }}
        className="chip max-w-full gap-1.5 border border-line bg-white text-ink-2 hover:border-ink/20 hover:text-ink">
        <Icon name={t?.icon ?? "note"} className="h-3.5 w-3.5 shrink-0 text-muted" />
        <span className="sr-only">{t?.label ?? type}: </span><span className="truncate">{label}</span>
      </a>
      <Sheet open={open} onClose={() => setOpen(false)} size="md" title={label} meta={<span>{t?.label ?? type}</span>} expandHref={href}
        footer={<Link href={href} className="btn-primary min-h-[44px]">Открыть карточку</Link>}>
        {ACTIVITY_TYPES.has(type) ? <EntityActivity type={type as EntityType} id={id} compact /> : <p className="text-sm text-muted">Откройте карточку, чтобы увидеть подробности.</p>}
      </Sheet>
    </>
  );
}
