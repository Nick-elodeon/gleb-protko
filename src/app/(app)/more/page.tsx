import Link from "next/link";
import { Icon } from "@/components/ui";

const ITEMS = [
  { href: "/crm/contacts", label: "Контакты", icon: "users" },
  { href: "/crm/deals", label: "Сделки", icon: "deal" },
  { href: "/orders", label: "Заказы HomeStory", icon: "order" },
  { href: "/bookings", label: "Записи Polar", icon: "drop" },
  { href: "/campaigns", label: "Рассылки", icon: "megaphone" },
  { href: "/content", label: "Контент", icon: "image" },
  { href: "/ads", label: "Реклама", icon: "ads" },
  { href: "/analytics", label: "Аналитика", icon: "chart" },
  { href: "/lab", label: "Лаборатория", icon: "flask" },
  { href: "/settings", label: "Настройки", icon: "gear" },
];

export default function More() {
  return (
    <div className="mx-auto max-w-lg">
      <h1 className="h1 mb-4">Разделы</h1>
      <div className="card divide-y divide-line">
        {ITEMS.map((i) => (
          <Link key={i.href} href={i.href} className="row-link min-h-[52px]">
            <Icon name={i.icon} className="h-5 w-5 text-muted" /><span className="flex-1 font-medium">{i.label}</span><Icon name="chevron" className="h-4 w-4 text-muted" />
          </Link>
        ))}
      </div>
    </div>
  );
}
