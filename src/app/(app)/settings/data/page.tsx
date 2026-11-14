import { PageHeader } from "@/components/ui";

// Заглушка пакета 0: страницу заменит владелец раздела.
export default function Page() {
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Данные: импорт и экспорт" back={{ href: "/settings", label: "Настройки" }} />
      <div className="card px-5 py-8 text-center text-sm text-muted">Раздел в разработке</div>
    </div>
  );
}
